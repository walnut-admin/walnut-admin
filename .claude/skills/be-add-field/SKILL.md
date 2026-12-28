---
name: 添加数据字段
description: 在已有 NestJS 模块的 TypeORM Entity + migration + DTO 中同步添加新字段。适用场景：给数据表加字段、扩展实体属性。
when_to_use: 添加字段、新增列、扩展 Entity、加属性、DTO 加字段、加 migration
paths:
  - apps/server/**
---

# 添加数据字段

当前后端是 **NestJS 12 + TypeORM + PostgreSQL**。旧 Mongo 时代的 `schema/*.schema.ts`、`@Prop()`、
`@InjectModel` / `WalnutDBInjectModel`、`MongoId`、`ClientSession` 均已退役，不要照抄旧文档或旧模块。

## 核心约束

### 1. 一次改齐（缺一不可）

1. `entity/<module>.entity.ts`：补 `@Column`（显式 PG `type` + `name`；可空列类型写 `T | null`；
   默认值 / 索引 / 约束与 migration 同形）
2. `apps/server/apps/api/migrations/YYYYMMDD-<Name>.ts`：**只新增**日期命名的结构 migration；
   历史 migration 冻结、只做结构（不写回填 / DML）；从 `apps/server/` 跑 `pnpm migration:run` 验证
3. `dto/<module>.dto.ts`：补字段装饰器，并同步 `Safe` / Response / Create / Update / List 的
   `RealPickType` 白名单
4. 相关单测（`dto-entity.drift.spec.ts` / 字段形状 / service）；需要真实库的补隔离集成测试
5. `pnpm walnut lint:db-migrations` + `pnpm lint:fix && pnpm types:check`；收尾 `pnpm prepush`

`apps/docs/src/zh-CN/content/backend/schema.md` 只是结构摘要；逐列真源永远是 migration + entity。
若该页列了这个字段 / 口径，再同步改写。

### 2. 字段声明禁止 `?` 和 `!`

```typescript
// 错：可选性出现第二个真源
value!: string
isActive?: boolean

// 对：默认值交给 default；可选性交给 validateOptions.optional
@WalnutAdminDecoratorFieldBoolean({ default: false, swaggerOptions: { description: '是否启用' } })
isActive: boolean

@WalnutAdminDecoratorFieldString({
  validateOptions: { optional: true },
  default: null,
  swaggerOptions: { description: '可选字段' },
})
code: string
```

`default` 只表达「缺省时变换成什么」，**不要**拿它声明可选性；可选但没有默认值时留 `undefined`。

### 3. 字段装饰器映射（来自 `@walnut-server/decorators/field`）

| 类型      | 装饰器                             |
| --------- | ---------------------------------- |
| `string`  | `WalnutAdminDecoratorFieldString`  |
| `number`  | `WalnutAdminDecoratorFieldNumber`  |
| `boolean` | `WalnutAdminDecoratorFieldBoolean` |
| `Date`    | `WalnutAdminDecoratorFieldDate`    |
| `enum`    | `WalnutAdminDecoratorFieldEnum`    |
| `object`  | `WalnutAdminDecoratorFieldObject`  |

- **禁止**裸写 class-validator；**没有** `MongoId` 字段装饰器。
- uuid 引用字段：用上表合适的字段装饰器 + `@walnut-server/decorators/validator` 的
  `WalnutAdminDecoratorValidatorUuid`（不锁 uuid 版本，v4 / v5 / v7 都放行）；写法见
  `apps/server/libs/app-domain/src/demo/dto/demo.dto.ts` 的 `demoMongoId` → uuid 迁移模板。
- Entity 的 TypeORM `@Column` 与 DTO 装饰器是两套东西：Entity 管落库映射，DTO 管校验 + 转换 + Swagger。

### 4. Enum 字段

- 值用 `as const` 对象（或模块 `*.const.ts`）定义；DTO 写
  `@WalnutAdminDecoratorFieldEnum(() => StatusEnum, { default: StatusEnum.ACTIVE })`。
- **禁止 PG 原生 enum（`CREATE TYPE ... AS ENUM`）**；枚举列统一用 `smallint` / `varchar` + migration `CHECK`
  （见 `apps/docs/src/zh-CN/content/backend/schema.md` §3.9）。示例见
  `apps/server/libs/app-domain/src/demo/entity/demo.entity.ts` 的 `demo_enum` + `InitSchema` 的 CHECK，
  以及 `dept.entity.ts` 的 `status`。需要显示名 / i18n / 颜色 / 启停等属性或由配置维护的字典项，走字典表 / lookup 表 + FK。
- 改枚举值要三处同步：DTO 枚举标记 ↔ 源常量 ↔ migration `CHECK`。枚举三方守卫在
  `apps/server/apps/api/src/common/dto/__tests__/dto-entity.drift.spec.ts`，但它**只解析
  `InitSchema.ts` 里的 CHECK（`ENUM_SOURCE_CASES` 登记项）**；新 migration / 新表枚举不在扫描面，
  必须人工三处同步并补测试。
- 不要写 `@Prop({ enum: ... })`、`Object.values()` 那一套。

### 5. 空值、默认值、敏感字段

- 可空列：`@Column({ type: 'text', name: 'x', nullable: true }) x: string | null`；
  DTO 的可选性见上，`default` 与 DB 默认口径保持一致。
- 默认值 / 约束以 migration 为结构真源；`synchronize` 是关的，不要依赖它自动改表。
- 敏感字段（密钥 / 口令 / 恢复码等）：列上写 `@Column({ ..., select: false })` 做默认查询排除
  （**现役** TypeORM 用法，例：`apps/server/libs/identity/src/user_identity/entity/user-identity.entity.ts`、
  `apps/server/libs/identity/src/user_mfa/entity/user-mfa.entity.ts`），需要时走 repository 的显式
  `addSelect` 通道；同时不要加进 `@Expose` / `Safe` / Response DTO 白名单。
- 数据权限列（`created_by` / `dept_id` 等）由基类回填，不接受入参；登记与回填口径见 ADR 0027。

### 6. 索引 / 约束

结构（索引、FK、CHECK、partial unique）写在 migration；Entity 上同步 `@Index(...)` 与列选项，
与迁移保持同形（参考 `demo.entity.ts`、`dept.entity.ts`）。大表加索引前先看
`.claude/skills/postgres-best-practices` 的 indexing / query-optimization 参考。

## 关键约定

- Entity 类名 `XxxEntity`，是 **POJO**（**不继承** `WalnutAdminCommonBasicModel`）；写法：
  `@Entity({ name: 'sys_xxx' })`，表名 / 列名 snake_case，属性 camelCase 且 `@Column` 显式写 `name`。
- 主键：`@PrimaryColumn({ type: 'uuid', name: 'id', default: () => 'gen_random_uuid()' })`。
  追加型大表（日志 / 审计 / refresh token 等）按该模块既有口径用 `uuidv7()`；不要批量改别的表主键。
- `WalnutAdminCommonBasicModel` 是 **DTO 基座**（`XxxDTOBase extends ...`），不是 Entity 基类。
- 新模型：在 `apps/server/libs/db/src/db.const.ts` 的 `WalnutModelName` 按命名空间加 `SYS_` / `APP_` /
  `SHARED_` 前缀键（`basic.repository` 构造函数的 `modelName` 参数消费）；已有模型加字段不动它。
- 新模型还要按 `be-gen-module` 登记 recoverable（`createWalnutAdminRecoverableRegistrar` provider +
  域 `recoverable.ts` 聚合）；`DTO_ENTITY_CASES` 会断言注册表与实体匹配（`SYS_DELETED` 除外）。
- DTO ↔ Entity 漂移守卫：`apps/server/apps/api/src/common/dto/__tests__/dto-entity.drift.spec.ts`
  要求 `XxxDTOBase` 的 `@Expose` 字段 ⊆ Entity 属性；新 `*DTOBase` 必须登记进 `DTO_ENTITY_CASES`。
- Update DTO 必须 `RealPartialType(..., { preserveAbsent: true })`；service 侧继续 `omitUndefined`；
  显式 `null` 才表示清空，缺键表示不改（见 `backend/dto.md`）。

## 常见错误

- 只改 Entity 不加 migration → 本地 / CI 库缺列；只加 migration 不改 Entity / DTO → 反射与序列化漂移
- 用 `?` / `!` 表达可选性 → 与装饰器双真源
- 新 DTO 基座没登记 / 白名单没同步 → `dto-entity.drift.spec.ts` 红或 200 响应缺字段
- Enum 只改一处 → 三方守卫红
- Update DTO 漏 `{ preserveAbsent: true }` → 未提交的键被写成 `null`
- 继续用 `@Prop` / `MongoId` → 旧 Mongo 残留；`select: false` 本身是现行 TypeORM 写法，别误删
- 把 schema 变更只写进 `apps/docs/.../schema.md` 或直接手工改库 → 结构真源错位

## 验证

```bash
pnpm lint:fix && pnpm types:check
pnpm walnut lint:db-migrations
pnpm test
# 收尾：pnpm prepush
```
