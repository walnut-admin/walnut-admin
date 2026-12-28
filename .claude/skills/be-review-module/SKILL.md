---
name: 审计模块
description: 审计 NestJS 模块是否符合 Walnut Admin 项目约定（NestJS 12 + TypeORM + PostgreSQL）。适用场景：代码审查、检查模块规范合规性。
when_to_use: 审计模块、审查代码、检查规范、review 模块、模块合不合规
paths:
  - apps/server/**
---

# 审计模块

逐项检查模块是否符合当前后端约定（**NestJS 12 + TypeORM + PostgreSQL**）。只报告违规项，不列通过的项
（除非明确要求完整报告）。发现旧 Mongo 写法（`@Prop`、`Mongoose`、`MongoId`、`ClientSession`、
`ISysXxxDocument`、`WalnutDBInjectModel`）按违规报告 —— 这些已全部退役。

## 架构与分层

- [ ] Controller **只有**接收参数 + 调用 service + 包装响应，无业务逻辑
- [ ] controller 级 `*.service.ts` **没有**直接注入 `DataSource` / 用 `getRepository` 动库（数据访问必须走 BasicRepository / RepoService / SharedService）
- [ ] Repository 继承 `WalnutAdminCommonPgBaseRepository<XxxEntity>`，构造里显式 `@InjectDataSource(WalnutPGConnectionName)` + `super(Entity, WalnutModelName.X, dataSource)`；没有 `@InjectModel` / `WalnutDBInjectModel` / `Model.name`
- [ ] Entity 经 `TypeOrmModule.forFeature([XxxEntity], WalnutPGConnectionName)` 注册（不另建 `*.pg.module.ts`）
- [ ] `@Global` 判据：Repository 的消费方模块 ≥ 2 才对；= 1 时由拥有者模块显式 import；SharedService 默认不 `@Global`（`repo-global.drift.spec.ts` 守）
- [ ] 模块接线完整：模块 `index.ts` → `libs/<domain>/src/index.ts`；域聚合 `imports` / `exports`；HTTP 模块 `controllers`
- [ ] 新 `*DTOBase` 模型已登记 recoverable：模块有 `createWalnutAdminRecoverableRegistrar` provider，`registerXxxRecoverable` 已进域 `recoverable.ts` 聚合（`DTO_ENTITY_CASES` 断言注册表与实体匹配，`SYS_DELETED` 除外）
- [ ] 受行级数据权限约束的实体已登记 `apps/server/apps/api/src/common/repository/data-scope.ts`；`created_by` / `dept_id` 由基类回填、不接受入参

## Controller

- [ ] 权限码来自 `@walnut/contract`（`SystemPermissions` / `AppPermissions`），`@WalnutAdminDecoratorHasPermission` 有执行点；没有自造 controller 局部 `const Permissions`（`demo` / `error` 例外）
- [ ] Controller 类级前缀是 contract 的 `*Routes` 常量；方法级相对字面量正常
- [ ] 装饰器顺序符合 `backend/dto.md`：HTTP → `@HttpCode` → 权限 / 角色 → 功能 Guard → CRUD → Guard Free → `@WalnutTx` → Swagger → 功能装饰器 → `@UseGuards`（最后）
- [ ] 参数装饰器顺序符合 `dto.md`：上下文（Jti / User）→ DeviceId → `@WalnutTxSession` → Cookie → `ParamUuid` / `ParamUuids` → 标准（Req / Param / Query / Body / Headers）→ Ip / I18n；**没有** `ParamMongoId`
- [ ] 响应经 `plainToInstance(XxxResponseDTO, ...)` 包装；没有 `.toObject()` / 裸返回 entity
- [ ] 删除 / 多写端点标注 `@WalnutTx()`（自管事务的例外如 `deleted.deleteMany` 需在注释说明）；事务见「Service 与事务」

## DTO

- [ ] 使用 `RealPickType` / `RealPartialType`（`@walnut-server/utils/dto`），**未**用 NestJS 原生版本
- [ ] Update DTO 用 `RealPartialType(..., { preserveAbsent: true })`
- [ ] 字段装饰器来自 `@walnut-server/decorators/field`，**未**用原生 class-validator；uuid 字段用 `WalnutAdminDecoratorValidatorUuid`（**没有** `MongoId`）
- [ ] 字段**没有** `?` 或 `!`；可选性写 `validateOptions.optional`；`default` 只表达缺省变换值
- [ ] DTO 有构造函数 `constructor(partial) { super(); Object.assign(this, partial) }`（按同模块现有实现）
- [ ] List Request / Response 用 `CreateWalnutAdminRequestListDTO()` / `CreateWalnutAdminResponseListDTO()`
- [ ] DTO 基座 `XxxDTOBase extends WalnutAdminCommonBasicModel`；新 `*DTOBase` 已登记 `dto-entity.drift.spec.ts` 的 `DTO_ENTITY_CASES`；`@Expose` 字段 ⊆ Entity 属性
- [ ] 敏感字段不在 `@Expose` / Response / Safe DTO 白名单里

## Entity 与 Migration

- [ ] `@Entity({ name: '...' })` 的 POJO，**不**继承 `WalnutAdminCommonBasicModel`；类名 `XxxEntity`
- [ ] 每列 `@Column` 显式 `type` + `name`；可空列类型 `T | null`；主键 `uuid` 默认 `gen_random_uuid()`（追加型大表按既有约定用 `uuidv7()`，不要批量改）
- [ ] Enum 列统一用 `smallint` / `varchar` + migration `CHECK`（**禁止 PG 原生 enum**；不是 `@Prop` / `Object.values()`）；DTO 枚举标记、源常量、CHECK 三处同步；带属性 / 可维护的值走字典表（见数据库文档 §3.9）
- [ ] 新表 / 新字段 / 索引 / 约束都有日期命名 migration（`YYYYMMDD-Name.ts`，类名后缀 13 位）且历史冻结；migration 只做结构、没有 DML；`lint:db-migrations` 过
- [ ] 新模型已在 `WalnutModelName` 登记；`@Index` / 可空 / 默认值与 migration 同形

## Service 与事务

- [ ] **没有**显式返回类型（TypeScript 推断）
- [ ] **没有**无意义的 try-catch（仅翻译外部 / 协议错误时允许）
- [ ] 错误信息用 i18n key
- [ ] null / undefined 检查用 `isNil`
- [ ] 事务：controller `@WalnutTxSession()` 取 `ctx.em` → service 最后一个可选参数 `em?: EntityManager` → repo 全程透传；**所有写库都带 `em`**；提交后副作用走 `runAfterCommit`；没有 `dbSession` / `ClientSession`
- [ ] 并发读改写按需加悲观锁（`pessimistic_write`，只在活跃事务内）

## Import 与导出

- [ ] 跨模块引用用 `@/*` 或 `@walnut-server/*`（无跨模块 `../../`）
- [ ] 顶层 `import type`（非内联 `import { type X }`）
- [ ] 路由 / 权限 / 跨端值来自 `@walnut/contract`
- [ ] lib 的 `index.ts` 已补导出；`apps/api/src/modules` 的 controller 目录没有自建 barrel（跟随现状）

## 通用

- [ ] 无未使用 import 或变量
- [ ] 无 `any` 类型
- [ ] 无单次使用的专用异常类（用内联异常替代）
