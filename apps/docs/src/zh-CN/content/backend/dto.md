---
docType: reference
owner: backend
---

# DTO 与装饰器

> 本文是后端常驻指引 `apps/server/AGENTS.md` 的**参考部分**：里面只留了「写 DTO 之前必须知道的两条」，
> 完整规则、全部示例与装饰器顺序在这里。

## CRUD 装饰器工厂

CRUD 装饰器由工厂函数生成，一个模块建一次：

```typescript
import { WalnutCrudDecorators } from '@walnut-server/crud'

const {
  WalnutAdminDecoratorCreate,
  WalnutAdminDecoratorRead,
  WalnutAdminDecoratorUpdate,
  WalnutAdminDecoratorDelete,
  WalnutAdminDecoratorDeleteMany,
  WalnutAdminDecoratorList,
} = WalnutCrudDecorators({
  title: 'YourModule',
  DTO: YourDTOSafe,
})
```

工厂的 `title` 会写进操作日志，`DTO` 会写进 Swagger 响应声明 —— 两者都不是可选的装饰性参数。
工厂同时还接受 `extra.needOperateLog`（默认 `true`）来关掉某个模块的操作日志。

## DTO 设计规则

### 必须用 RealPickType / RealPartialType

**绝不**直接用 NestJS 原生的 `PickType` / `PartialType`，一律用项目包装 `@walnut-server/utils/dto` 里的版本：

```typescript
import { RealPartialType, RealPickType } from '@walnut-server/utils/dto'

// 基础 DTO —— 继承 Model
export class SysUserDTO extends SysUserModel {
  constructor(partial: Partial<SysUserDTO>) {
    super()
    Object.assign(this, partial)
  }
}

// Create DTO —— 挑出必填字段
export class SysUserCreateDTO extends RealPickType(SysUserDTO, [
  'username',
  'email',
  'role',
] as const) {
  constructor(partial: Partial<SysUserCreateDTO>) {
    super()
    Object.assign(this, partial)
  }
}

// Update DTO —— Create DTO 的可选版本
export class SysUserUpdateDTO extends RealPartialType(SysUserCreateDTO) {
  constructor(partial: Partial<SysUserUpdateDTO>) {
    super()
    Object.assign(this, partial)
  }
}
```

**原因**：全局 `ClassSerializerInterceptor` 开了 `excludeExtraneousValues: true`（`apps/server/apps/api/src/main.ts`），
它要求所有字段带 `@Expose()` 才会被序列化。原生 `PickType` / `PartialType` **不会**补 `@Expose()`，
字段会被静默地从响应里过滤掉 —— 表现为接口 200 但字段凭空消失，极难排查。
项目包装正是在这里补 `@Expose()`（`RealPartialType` 还会给每个键补 `@IsOptional({ always: true })`）。

#### Update DTO 必须用 `{ preserveAbsent: true }`

**规则**：所有 PATCH / update DTO 写成 `RealPartialType(CreateDTO, { preserveAbsent: true })`。

```typescript
export class SysUserUpdateDTO extends RealPartialType(SysUserCreateDTO, { preserveAbsent: true }) {
  constructor(partial: Partial<SysUserUpdateDTO>) {
    super()
    Object.assign(this, partial)
  }
}
```

**不加会怎样**：字段装饰器（`@walnut-server/decorators/field`）在 `toClassOnly` 阶段会把 nil
落成 `null`（给 create 的默认值兜底），而 `plainToClass` 会对**所有** `@Expose` 键跑 Transform。
于是请求体里没出现的键也被写成 `null`，service 把整个 DTO 交给 repo 时变成
`UPDATE … SET col = NULL` —— 「只改 title 却清掉 name」就是这种坑（menu update 的历史 bug）。
`preserveAbsent` 在派生类上装一道收尾 Transform：源对象里没有该键 ⇒ 值变回 `undefined`
（ValidationPipe 的 `exposeUnsetFields: false` 不会把它落到实例上）。

**三条配套口径**：

- **显式 `null` 才是清空**：`{ name: null }` 保留 `null`，service 照常写 NULL；
  `{ name: undefined }` 与「键不存在」等价，都表示不改。
- **service 侧仍要 `omitUndefined`**：repo / `save` 不应收到 `undefined` 键（不同写路径行为不一致）；
  update 前统一 `omitUndefined(dto)`，与 `preserveAbsent` 是两道独立防线，别只留一道。
- **`meta` 这类子对象仍是整体替换**：JSON 子文档没有「子键不存在 ⇒ 不改」的语义；
  要改其中一个子键就把整个 `meta` 回传（admin 表单的真实口径）。

已采用的 update DTO：dictType / dictData / setting / demo / role / lang / user / menu
（新写 update DTO 照此办理，别再退回不带 options 的 `RealPartialType`）。

### 用项目自己的字段装饰器

字段一律用 `@walnut-server/decorators/field` 的装饰器，不要裸写 class-validator：

```typescript
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'

export class UserRequestDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { description: 'User email' },
  })
  email: string

  @WalnutAdminDecoratorFieldBoolean({
    default: false,
    swaggerOptions: { description: 'Is admin' },
  })
  isAdmin: boolean
}
```

**好处**：一个装饰器同时承担「校验 + 转换 + Swagger 文档」三件事，三者不会再互相漂移。
可用的装饰器还有 `WalnutAdminDecoratorFieldEnum`（枚举）、`FieldDate`、`FieldNumber`、
`FieldObject`（嵌套对象）；主键 / uuid 引用字段的校验用 validator 层的
`WalnutAdminDecoratorValidatorUuid`（不锁 uuid 版本 —— 存量 v4 / v7 / v5 三条 ID 通道都放行）。

### 字段声明不要 `?` 与 `!`；可选性用 `validateOptions.optional`

**绝不**在 DTO 字段上用 TypeScript 的可选（`?`）或明确赋值断言（`!`）标记。可选性是**一个真源**：
字段装饰器的 `validateOptions.optional`（运行时「缺省即跳过校验」+ OpenAPI `ApiPropertyOptional`）。

```typescript
// ❌ 错
export class UserDTO {
  value!: string // 不要用 !
  isActive?: boolean // 不要用 ?
}

// ✅ 对 —— 可选性/默认值交给装饰器
export class UserDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { description: 'value' },
  })
  value: string // 不带标记

  @WalnutAdminDecoratorFieldBoolean({
    default: false, // 转换默认值（缺省时落 false），不是可选性声明
    swaggerOptions: { description: 'is active' },
  })
  isActive: boolean // 不带标记，有默认值

  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true }, // 可选性真源：缺省跳过校验、schema 为可选
    default: null, // 仅表达「缺省时落 null」的转换默认值
    swaggerOptions: { description: 'optional code' },
  })
  code: string
}
```

理由：`?` / `!` 会让「字段是否必填」出现**第二个真源**（类型位 vs 校验装饰器上的 `optional`）。
声明成不可选 + 装饰器 `validateOptions.optional: true`，必填性就只有一个地方说了算；
`default` 只决定「值缺省时变换成什么」，**不要**用它来表达可选性（可选但没有默认值时应留
`undefined`，而不是伪造一个 `null` / `0` / `''`）。
（`apps/server/tsconfig.json` 开了 `strictPropertyInitialization: false`，所以不写 `!` 也能编译。）

## 装饰器顺序

顺序由 ESLint 硬性强制（`local/sort-nestjs-decorators`，见 `apps/server/eslint.config.ts` 引的
`@walnut/eslint-config/nest`），跑 `pnpm lint:fix` 可以自动修。下面三张清单就是规则里的顺序表，
**别凭记忆排**。

### 方法装饰器顺序

自上而下：

1. HTTP 方法（`@Get`、`@Post`、`@Put`、`@Patch`、`@Delete`）
2. 响应码（`@HttpCode`）
3. 权限 / 角色（`@WalnutAdminDecoratorHasPermission`、`@WalnutAdminDecoratorHasRole`）
4. 功能性 Guard（`@WalnutAdminDecoratorFunctionalGuard`）
5. CRUD 装饰器（`@WalnutAdminDecoratorList`、`@WalnutAdminDecoratorCreate`、`@WalnutAdminDecoratorRead`、`@WalnutAdminDecoratorUpdate`、`@WalnutAdminDecoratorDelete`、`@WalnutAdminDecoratorDeleteMany`）
6. Guard Free（`@WalnutAdminGuardJwtOptional`、`@WalnutAdminGuardLockFree`、`@WalnutAdminGuardSignFree`、`@WalnutAdminGuardMFAFree`、`@WalnutAdminGuardJwtFree`、`@WalnutAdminGuardCapFree`、`@WalnutAdminGuardDeviceFree`、`@WalnutAdminGuardIpFree`）
7. 事务（`@WalnutTx`，见 [PostgreSQL 事务](./transactions.md)）
8. Swagger（`@ApiExtraModels`、`@ApiParam`、`@ApiQuery`、`@ApiBody`、`@ApiWalnutOkResponse`、`@ApiOkResponse`、`@ApiOperation`、`@ApiResponse`、`@ApiExcludeEndpoint`）
9. 功能性（`@WalnutAdminDecoratorFreeResponse`、`@WalnutAdminDecoratorCache`、`@WalnutAdminDecoratorAuthLog`、`@WalnutAdminDecoratorOperateLog`、`@WalnutAdminDecoratorThrottle`、`@WalnutAdminDecoratorDevOnly`、`@Render`）
10. `@UseGuards`（**在最后**，不是「Guard 那一条」的位置）

> ⚠️ 最容易记错的是第 4 条与第 10 条：`@UseGuards` 排在最末，而不是紧跟权限装饰器。

**不在清单里的装饰器一律排到最后**（优先级 = 表长），且彼此保持书写顺序：`@Sse`、`@HealthCheck`、
`@UseInterceptors` 这类框架/自定义装饰器都属于这一档。所以 `@Sse` 要写在 `@ApiOperation` /
`@ApiResponse` **之后**（这正是 4A 收录这三个文档装饰器时踩到的：收录前后它们同属「未知档」，
收录之后 `@Sse` 必须后移）。新增一个常用的方法装饰器时，别指望未知档的默认行为 —— 把它加进
`tooling/eslint-config/nest-local-rules.ts` 的 `DEFAULT_METHOD_ORDER` 并同步本表。

### 参数装饰器顺序

1. 上下文（`@WalnutAdminDecoratorJti`、`@WalnutAdminDecoratorUser`）
2. 设备（`@WalnutAdminDecoratorDeviceId`）
3. 会话（`@WalnutTxSession`）
4. Cookie（`@WalnutAdminDecoratorCookie`）
5. 路径参数（`@WalnutAdminDecoratorParamUuid`、`@WalnutAdminDecoratorParamUuids`）
6. 标准（`@Req`、`@Request`、`@Res`、`@Response`、`@Param`、`@Query`、`@Body`、`@Headers`）
7. 元信息（`@Ip`、`@I18n`）

### 类装饰器顺序

1. `@Controller`
2. `@ApiTags`
3. `@UseGuards`
