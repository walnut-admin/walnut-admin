---
name: 生成 CRUD 模块
description: 在 Walnut Admin NestJS Server 中生成新的 CRUD 模块（TypeORM Entity + Migration + DTO + Repository + Service + Controller + Module）。适用场景：新建数据表对应的 API 模块。
when_to_use: 新建模块、创建 API、生成 CRUD、添加数据表对应的接口、新建一张表
paths:
  - apps/server/**
---

# 生成 CRUD 模块

当前后端是 **NestJS 12 + TypeORM + PostgreSQL**，数据面在 `libs/<domain>`、HTTP 组合根在
`apps/server/apps/api/src/modules/`。旧 Mongo 时代的 `schema/*.schema.ts`、`@Prop`、
`WalnutDBInjectModel`、`MongoId`、`ClientSession`、`ISysXxxDocument` / `ISysXxxModel` / `ISysXxxMethods`
已全部退役，不要照抄旧文档或旧模块。

## 先读这几份

- 常驻规则：`apps/server/AGENTS.md`（Repository / SharedService 判据、DTO、Guard 顺序）
- 架构与模块骨架：`apps/docs/src/zh-CN/content/backend/architecture.md`（Entity 注册与仓库注入）
- DTO / 装饰器顺序：`apps/docs/src/zh-CN/content/backend/dto.md`
- 事务：`apps/docs/src/zh-CN/content/backend/transactions.md`
- 当前实现模板：`apps/server/libs/system/src/dept/`（完整 CRUD）、
  `apps/server/apps/api/src/modules/system/dept/dept.controller.ts`、
  `apps/server/libs/app-domain/src/demo/`（全字段形态 + controller 在 lib 的特例）

## 核心约束

1. **分层落点**：数据面（entity / dto / service / repository / module）进
   `apps/server/libs/<domain>/src/<module>/`；HTTP controller 进
   `apps/server/apps/api/src/modules/<group>/<module>/`，从 `@walnut-server/<domain>` 导入。
   controller 依赖 app 侧 guard / param decorator，**不要**搬进 lib（`app-domain` 组内既有
   controller 放 lib 的，跟随该组现状）。
2. **数据访问必须经 Repository**：controller 级 `*.service.ts` 不能直接注入 `DataSource` /
   用 `getRepository`；走 `*.basic.repository.ts`，跨模块走 `repo/*.repo.service.ts` 或
   `shared/*.shared.service.ts`（`apps/server/AGENTS.md`）。
3. **Repository 用 PG 基类**：`extends WalnutAdminCommonPgBaseRepository<XxxEntity>`；构造函数注入
   `@InjectDataSource(WalnutPGConnectionName) dataSource: DataSource`，再
   `super(XxxEntity, WalnutModelName.XXX, dataSource)`。连接名必须显式给；`WalnutModelName` 键加到
   `apps/server/libs/db/src/db.const.ts`（新模型必加）。
4. **模块注册**：`TypeOrmModule.forFeature([XxxEntity], WalnutPGConnectionName)` 放在拥有实体的
   module / repo.module（不另建 `*.pg.module.ts`）。`@Global` 只给被 **≥ 2 个消费方模块**
   使用的 Repository（= 1 时拥有者显式 import）；SharedService 默认不 `@Global`。
   `apps/server/apps/api/test/architecture/repo-global.drift.spec.ts` 守。
5. **DTO 全走项目装饰器**：基座 `XxxDTOBase extends WalnutAdminCommonBasicModel`；Create 用
   `RealPickType`，Update 用 `RealPartialType(..., { preserveAbsent: true })`，List 用
   `CreateWalnutAdminRequestListDTO()` / `CreateWalnutAdminResponseListDTO()`；字段装饰器来自
   `@walnut-server/decorators/field`，uuid 字段用 `@walnut-server/decorators/validator` 的
   `WalnutAdminDecoratorValidatorUuid`；禁止 `?` / `!`（可选性写 `validateOptions.optional`）。
6. **权限 / 路由进 contract**：权限码登记在 `@walnut/contract` 的 `SystemPermissions` /
   `AppPermissions`；Controller 类级前缀登记对应 `*Routes`（`SystemRoutes` / `AppRoutes` 等）；
   `contract:permissions` / `contract:routes` 双向锚定。不要新建 controller 局部 `const Permissions`
   （`demo` / `error` 演练端点是历史例外）。
7. **模块接线**：新模块的 `index.ts` 导出补进 `libs/<domain>/src/index.ts`；域聚合模块的
   `imports` / `exports` 补登记；HTTP controller 注册进对应 `*-http.module.ts`（如
   `apps/server/apps/api/src/modules/system/system-http.module.ts`）并挂到域 module。顺序跟随
   相邻模块 —— Swagger 路径顺序会进 openapi diff。**新 `*DTOBase` 模型必登记 recoverable**：
   模块挂 `createWalnutAdminRecoverableRegistrar` provider（参考 `dept.recoverer.ts` /
   `dept.module.ts`），并把 `registerXxxRecoverable` 加进域 `recoverable.ts` 聚合（如
   `libs/system/src/recoverable.ts`）；`DTO_ENTITY_CASES` 会断言注册表与实体匹配（`SYS_DELETED` 除外）。
8. **迁移独立成文件**：新表 / 列 / 索引 / 约束落 `apps/server/apps/api/migrations/` 下的日期命名
   文件（`YYYYMMDD-<Name>.ts` 或 `YYYYMMDDHHmmss-<Name>.ts`）；类名末尾 13 位 = 日期前缀补零 /
   截取（8 位补 5 个 0：`20261218-Foo` → `Foo2026121800000`；14 位截前 13 位：
   `20261219142000-MonitorVisitorIndex` → `MonitorVisitorIndex2026121914200`）。历史 migration
   冻结，**只做结构、不做数据回填**；
   `pnpm walnut lint:db-migrations` 守。
9. **跨模块 import 用别名**：`@/*`（apps/api）或 `@walnut-server/*`（libs），**禁止**跨模块 `../../`；
   顶层 `import type`。

## 模块骨架

```
apps/server/libs/<domain>/src/<module>/
├── <module>.module.ts
├── <module>.service.ts
├── <module>.basic.repository.ts
├── <module>.repo.module.ts        # 可选：需要独立装配 repository / 跨模块消费
├── <module>.repo.service.ts       # 可选：跨模块纯 CRUD
├── dto/<module>.dto.ts + index.ts
├── entity/<module>.entity.ts + index.ts
└── index.ts
apps/server/apps/api/src/modules/<group>/<module>/
└── <module>.controller.ts
apps/server/apps/api/migrations/YYYYMMDD-<Name>.ts
```

## 关键约定

- **Entity**：`@Entity({ name: 'sys_xxx' })` 的 POJO（不继承 `WalnutAdminCommonBasicModel`），类名
  `XxxEntity`；`@PrimaryColumn({ type: 'uuid', name: 'id', default: () => 'gen_random_uuid()' })`；
  每列显式 `type` + `name`（camelCase 属性 ↔ snake_case 列）；时间列 `timestamptz`；枚举列按
  `apps/docs/src/zh-CN/content/backend/schema.md` §3.9：**禁止 PG 原生 enum**，统一用 `smallint` / `varchar` +
  migration `CHECK`；带属性 / 可维护的值走字典表。CHECK 写法抄 `dept.entity.ts` / `demo.entity.ts`。
- **Repository**：类名 `XxxBasicRepository`；方法最后一个可选参数 `em?: EntityManager`，内部用
  `this.getManager(em)`；新模型必须登记 `WalnutModelName` 与 recoverable（参考 dept）。
- **Service**：与 controller 1:1；不写显式返回类型；不写无意义的 try-catch（除翻译外部错误）；不直接
  触达数据层；错误用 i18n key；事务把 `em?: EntityManager` 透传下去，提交后副作用走
  `runAfterCommit`（见 `backend/transactions.md`）。
- **Controller**：`@Controller(SystemRoutes.XXX)` / `@ApiTags('system/xxx')` / `@RequireRealm(Realm.ADMIN)`
  等按同域现有 controller 照抄；CRUD 用 `WalnutCrudDecorators({ title, DTO, listResponseDTO })`；
  响应 `plainToInstance(XxxResponseDTO, result)`；装饰器顺序见 `backend/dto.md`。
- **DTO**：`XxxDTOBase` + `Safe` / Response / Create / Update / List；`@Expose` 字段 ⊆ Entity 属性；
  新 `*DTOBase` 必须登记进
  `apps/server/apps/api/src/common/dto/__tests__/dto-entity.drift.spec.ts` 的 `DTO_ENTITY_CASES`；
  Update 必须 `{ preserveAbsent: true }`；service 侧 `omitUndefined`。
- **数据权限**：需要行级权限的实体登记到 `apps/server/apps/api/src/common/repository/data-scope.ts`；
  `created_by` / `dept_id` 等冗余列由基类回填，不接受入参（ADR 0027）。
- **测试**：service 单测同目录 `__tests__/`；API 测在 `apps/server/apps/api/test/api/` 下按模块；
  需要真实 PG / Redis 的按 `apps/server/AGENTS.md` 的隔离约定（独立库、`SCAN` / `UNLINK`、禁止 `FLUSHDB`）。
- **lib barrel**：`libs/<domain>/src/index.ts` 是宽 barrel，模块内也有 index.ts；新增导出补进对应
  index（lib 内部文件改导出名视同公共 API 变更）。`apps/api/src/modules` 的 controller 目录不要
  自建 barrel（跟随现状）。

## 常见错误

- 把 entity / service / repository 全塞进 `apps/api/src/modules/...` → 违背数据面 / HTTP 组合根分层
- 让 controller 级 service 直接注入 `DataSource` / `getRepository` → 绕过 Repository 层
- 忘 `TypeOrmModule.forFeature([Entity], WalnutPGConnectionName)` 或漏连接名 → repo 不可用 / 落默认连接
- 忘加 migration、改历史 migration、或把 DML 写进 migration → 结构漂移 / 门禁红
- DTO 忘登记 / 白名单不同步 → `dto-entity.drift.spec.ts` 红或 200 缺字段
- 新权限 / 路由没进 contract → `contract:permissions` / `contract:routes` / `openapi:check` 红
- 继续用 `@Prop` / `WalnutDBInjectModel` / `MongoId` / `ClientSession` / `ISysXxxDocument` → Mongo 残留

## 验证

```bash
pnpm lint:fix && pnpm types:check
pnpm test
pnpm walnut lint:db-migrations
pnpm walnut auth:manifest
pnpm walnut contract:routes && pnpm walnut contract:permissions
pnpm walnut openapi:check:export && pnpm walnut openapi:check:schema   # 重导生成物
pnpm walnut openapi:check                                             # 门禁：需 env-local + PG/Redis
# 收尾：pnpm prepush
```
