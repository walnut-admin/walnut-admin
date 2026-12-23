---
name: 添加 API 端点
description: 在已有 NestJS Controller 中添加新的 API 端点（权限 + DTO + Service 方法 + 事务 + 装饰器顺序）。适用场景：给现有模块新增接口。
when_to_use: 添加端点、新增接口、新增 API、添加路由、给模块加方法
paths:
  - apps/server/**
---

# 添加 API 端点

当前后端是 **NestJS 12 + TypeORM + PostgreSQL**。装饰器顺序、DTO 与事务的真源分别是
`apps/docs/src/zh-CN/content/backend/dto.md`、`transactions.md`；旧 Mongo 写法
（`ParamMongoId`、`dbSession?: ClientSession`、`Model`）已退役。

## 核心约束

### 1. 装饰器顺序（严格，ESLint 强制）

完整表以 `backend/dto.md` 为准（`local/sort-nestjs-decorators`）；摘要：

方法装饰器（自上而下）：

1. HTTP 方法（`@Get` / `@Post` / `@Put` / `@Patch` / `@Delete`）
2. `@HttpCode(HttpStatus.OK)`
3. 权限 / 角色（`@WalnutAdminDecoratorHasPermission(...)`、`@WalnutAdminDecoratorHasRole(...)`）
4. 功能性 Guard（`@WalnutAdminDecoratorFunctionalGuard`）
5. CRUD 装饰器（`@WalnutAdminDecoratorCreate` / `Read` / `Update` / `Delete` / `DeleteMany` / `List`）
6. Guard Free（`@WalnutAdminGuardJwtFree` / `SignFree` / `MFAFree` 等）
7. `@WalnutTx()`（涉及事务时）
8. Swagger（`@ApiParam` / `@ApiQuery` / `@ApiWalnutOkResponse` 等）
9. 功能性装饰器（`@WalnutAdminDecoratorOperateLog` / `Cache` / `Throttle` 等）
10. `@UseGuards(...)`（**在最后**，不是紧跟权限装饰器）

参数装饰器（从左到右）：

1. `@WalnutAdminDecoratorJti` / `@WalnutAdminDecoratorUser()`
2. `@WalnutAdminDecoratorDeviceId()`
3. `@WalnutTxSession()`
4. `@WalnutAdminDecoratorCookie(...)`
5. `@WalnutAdminDecoratorParamUuid()` / `@WalnutAdminDecoratorParamUuids()`
6. `@Req` / `@Param` / `@Query` / `@Body` / `@Headers`
7. `@Ip` / `@I18n`

不要手排：`pnpm lint:fix` 会自动按表排序；顺序不对会被 ESLint 报错。路径参数不再用
`@WalnutAdminDecoratorParamMongoId`，用 `WalnutAdminDecoratorParamUuid` / `ParamUuids`
（来自 `@walnut-server/decorators/params`）。

### 2. Controller 职责边界

Controller **只做三件事**：接收参数 → 调用 service → 包装响应。

```typescript
return plainToInstance(AppDemoDTOCreateResponse, await this.demoService.create(payload))
```

Entity 是 POJO，字段可空性比 DTO 宽，响应统一用 `plainToInstance(XxxResponseDTO, result)`；
不要 `.toObject()`、不要裸返回 entity。原始类型返回用 `@ApiWalnutOkResponse({ primitive: 'boolean' })`
配合 `return true`。

### 3. 权限与路由常量（`@walnut/contract`）

- 权限码统一登记在 `@walnut/contract` 的 `SystemPermissions` / `AppPermissions`，controller 用
  `@WalnutAdminDecoratorHasPermission(SystemPermissions.XXX)`；`pnpm walnut contract:permissions`
  双向锚定（装饰器值 ⊆ contract、每个 contract 值有执行点），不能自造未登记字符串。
- 新增 Controller 的类级前缀要在 `@walnut/contract` 的 `*Routes` 登记（`SystemRoutes` / `AppRoutes`
  等）；方法级路径保留相对字面量。`pnpm walnut contract:routes` 守。
- 不要再在 controller 顶部新建 `const Permissions = { ... }`；`demo` / `error` 两个演练端点是历史例外。
- 权限字符串忘了登记、或 contract 里新增了值却没有执行点 → `contract:permissions` 红。

### 4. Delete / 多写操作按需加 `@WalnutTx()`

删除 / 多写 / 需要原子性的端点加 `@WalnutTx()`（方法装饰器第 7 位）；多数 delete 端点都这么做。
已有自管事务的例外（如 `deleted.deleteMany`）在注释里说明理由。

### 5. Service 方法规则

- **不写**显式返回类型（让 TypeScript 推断）
- **禁止**无意义的 try-catch（异常冒泡到全局 filter；仅翻译第三方 / 协议边界错误时例外，见
  `backend/code-style.md`）
- **禁止**在 controller 级 `*.service.ts` 里直接注入 `DataSource` / 用 `getRepository` 写库：
  所有数据访问走 BasicRepository / RepoService / SharedService（`apps/server/AGENTS.md`）
- **事务**：controller 用 `@WalnutTxSession() ctx: WalnutTxContext` 取 `ctx.em`，作为最后一个可选参数
  `em?: EntityManager` 传给 service → repository；**所有写库调用都带 `em`**（漏传会跑在事务外，
  回滚 / 锁都失效）；提交后副作用放 `runAfterCommit`。不再使用 `dbSession?: ClientSession`
- 错误信息用 i18n key，**禁止**硬编码字符串

## 常见错误

- 装饰器顺序不对 → `pnpm lint:fix`
- 忘包响应 DTO 或没走 `plainToInstance` → 响应空 / 缺字段
- service 里写 try-catch 吞异常 → 全局异常 filter 被绕过
- service 写显式返回类型（如 `: Promise<XxxEntity>`）→ 违反约定
- 新增权限 / 路由没进 `@walnut/contract` → `contract:permissions` / `contract:routes` 红
- 事务内写库漏传 `em` → 跑在事务外、回滚不回滚
- 仍用 `ParamMongoId` / `dbSession` → 旧时代残留，改成 `ParamUuid` / `em`

## 验证

```bash
pnpm lint:fix && pnpm types:check
pnpm walnut auth:manifest          # 改 apps/api/src / libs / contract 源码后必须
pnpm walnut contract:routes && pnpm walnut contract:permissions
pnpm walnut openapi:check:export   # 重导 openapi.json（契约 / 装饰器反射变了）
pnpm walnut openapi:check:schema   # 重导 schema.d.ts
pnpm walnut openapi:check          # 门禁：导出 + 生成后 git diff；需 env-local + PG/Redis
```

另补 / 跑对应 API 测试（`apps/server/apps/api/test/api/` 下按模块）；收尾跑 `pnpm prepush`。
