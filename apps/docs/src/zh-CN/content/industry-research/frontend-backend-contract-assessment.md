# 前后端契约方案评估：路线全景与开源实践

> **定位**：回答「前后端契约的三件事 —— 路由地址、模型与数据库设计、接口入参出参 —— 业界成熟与现代化的方案是什么、开源项目怎么做、本仓在坐标系里的位置与残差在哪」。只做判定与证据，不做排期；执行批次见[前后端契约收口计划](../plans/contract-completion-plan.md)。
> **读者**：要给契约收口拍板的仓库所有者；按计划执行各批次的 agent。
> **权威边界**：本篇是 **2026-11-30 的 as-of 快照**。外部工具与开源项目的版本、能力、仓库结构以当日查到的官方页面与仓库为准（链接见文末），过时以官方为准；仓库侧事实以代码为准，与正文冲突时以代码为准并改文档。技术路线的既有决策见 [ADR 0016](/content/adr/0016-validation-strategy)（验证策略）与 [ADR 0023](/content/adr/0023-contract-uplift-and-route-parity-gates)（契约上收与路由 parity），本篇不推翻它们；与[全栈架构通识调研](/content/industry-research/07-fullstack-architecture)重叠的部分，以本篇为「契约」专题的更新口径（该篇成文时本仓还没有 openapi 生成链路）。

## 1. 元信息

| 项       | 值                                                                                                                                                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 调研日期 | 2026-11-30                                                                                                                                                               |
| 分支     | `main`（7532e4aa）                                                                                                                                                       |
| 调研方法 | 三路并行：① 仓库盘点（契约双轨、门禁、消费面，只记事实不下路线结论）② 外部查证（官方文档与对比评测，逐条标日期）③ 开源仓库逐个扒（第 5 节，以当日公开仓库结构为准）      |
| 口径     | 版本号一律当日快照，不是长期承诺；「业界主流」指检索到的多数实践，不是规范；仓库侧每条结论都能用文中路径复核；正文里的计数（路由数 / DTO 数等）一律标「口径 2026-11-30」 |

## 2. 结论速览

**总判定：本仓契约走的是路线 A（OpenAPI 中枢），而这恰好是 2026 年 REST 生态的成熟主流 —— 不换路线；真正的欠账集中在三处残差，全部可以在现有路线内收口，不需要引入任何新范式。** 开源案例（第 5 节）印证该判定：11 个仓库的归纳里本仓已是「OpenAPI 中枢 + 生成物入库 + 防漂移闸」的完备形态，soybean v3 草案甚至把与本仓现状同构的形态当作未来目标去规划。

| 提问                    | 业界主流做法                                                                                            | 本仓现状                                                                                                                 | 判定                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| 1. 路由地址             | 三档：硬编码字符串（反模式）→ 集中常量表 + parity 门禁 → 生成物即路由表（`paths` 字面类型，拼错编译红） | 常量表（`packages/platform-any/contract/src/routes.ts`）+ route parity drift spec + `openapi:export` 零 diff（ADR 0023） | **已在主流上限**；残差：drift spec 对 CRUD 复合装饰器有盲区                                            |
| 2. 模型接口与数据库设计 | 实体不出后端，wire DTO 隔离，前端用生成物；例外是 Prisma / Drizzle 小项目直接用 infer 类型              | entity 私有于 libs 数据面；DTO 谱系 + `ClassSerializer` 受控；`@walnut/api-types` 是唯一 wire 镜像                       | **无欠账，是强项**；Safe 别名 shim 源头修复**已收口（C2，2026-11-30）**——响应面 DTO 拆分后别名层零垫层 |
| 3. 接口入参出参         | DTO 单真源 → OpenAPI → 类型 / 客户端生成；消费端三形态（schemas + 手写签名 / `paths` 推导 / 全 SDK）    | 出参已生成化；入参已生成化（C1 收口，`request.d.ts` 只剩 4 条带理由残留）                                                | 请求类型生成化**已收口（C1，2026-11-30）**；Safe 别名 shim 源头修复**已收口（C2，2026-11-30）**        |

四条路线的一句话判定：

| 路线              | 代表                                                        | 判定                                                                                 |
| ----------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| A · OpenAPI 中枢  | openapi-typescript / openapi-fetch / hey-api / orval / kubb | **本仓现行**，REST 生态成熟主流；不换，补治理工具                                    |
| B · TS 端到端 RPC | tRPC / ts-rest / oRPC                                       | 判据不满足（Nest 装饰器生态 + REST/OpenAPI 投资巨大）；仅绿场可再评估                |
| C · Schema 单真源 | Zod v4 + Nest 12 Standard Schema / nestjs-zod               | [ADR 0016](/content/adr/0016-validation-strategy) 结论不变：触发条件未满足，保持观察 |
| D · GraphQL       | twenty 案例见第 5 节                                        | 与 REST 定型现实冲突，不考虑                                                         |

**最重要的三条残差**（即收口计划的靶心）：

1. **请求类型手写**：C1 前 `apps/admin/src/api/request.d.ts` 的 `IRequestPayload` 命名空间以手写 interface 为主（31 个成员，口径 2026-11-30），而同文件里已有「请求面就是生成物本身」的先例（`System.Deivce.Initial` 直接取 `components['schemas']['SysDeviceDTOInitialRequest']`）—— 说明这不是路线问题，是覆盖面问题。**已收口（C1，2026-11-30）**：31 个手写成员收敛为 4 条带理由残留（登录表单模型 `LoginFormModel`、`Google`、WebAuthn 三方交集、`Device.Initial`），其余请求面消费 `@walnut/api-types` 的 `AuthXxxRequest` / `SystemXxxRequest` 语义别名。
2. **Safe 别名 shim**：`packages/generated/api-types/src/index.ts` 对 Safe 响应统一 `& { id: string }`，根源在 server 侧同一个 DTO 类兼任「list 过滤面（id 可选）」与「响应面（id 恒有）」；另有 AppLogger / AppMonitorCache 两处「约束性虚构」（DTO 本身无 id，垫 id 只为满足 `BaseAPI` 泛型约束，已登记 DESIGN-ISSUES）。**已收口（C2，2026-11-30）**：server 为相关模块派生响应面 DTO（`id` 进 `required`，locale 的 `groupKey` 一并必填），AppLogger / AppMonitorCache 补真实稳定 `id`（日志文件相对路径 / Redis 全量 key）；别名层的 `& { id: string }` / `& { id: string; groupKey: string }` 垫层清零。
3. **权限码无跨端 parity**：`system:menu:create` 这类动作码 server 侧散在各 controller 的本地 `const Permissions`，admin 侧靠模板字符串拼（`` `system:${key}:create` ``），contract 只有权限**类型**枚举没有动作码全集 —— 这是 ADR 0023「按值上收」模式唯一没覆盖的高频契约面，改名 / 删码两端都不会红。**已收口（C3，2026-11-30）**：`SystemPermissions` / `AppPermissions` / `MePermissions` 三组常量进 contract（当时口径 116 个权限码 / 130 个执行点，值零变更），controller / admin 消费面全部改引用；新增 permissions parity spec（装饰器 ↔ contract 双向锚定 + 唯一）与 `check-seed` 的 `sys_menu.permission ⊆ 全集` 单侧门禁，当批复扫额外清掉 4 个死权限（`system:role:delete` / `app:health:database` / `system:lang:delete` / totp 三个 TODO 常量中的死项）。（**2026-12-16 追记**：自服务权限 `MePermissions` 及偏好 / OPAQUE 改密的 5 个权限点随后已移除；contract 权限分组现仅 `SystemPermissions` / `AppPermissions`，权限码与执行点以 `packages/platform-any/contract/src/permissions.ts` 与当前门禁输出为准。）

## 3. 本仓现状基线（契约双轨制）

### 3.1 双轨分工与耦合链路

本仓的契约不是单一包，而是**双轨**：`@walnut/contract` 管「跨端语义值」（错误码、wire 枚举、路由常量、纯类型），`@walnut/api-types` 管「HTTP wire 形状」（DTO 的机械镜像）。两者没有直接依赖，通过 server 间接耦合：

```text
server DTO（class-validator + @ApiProperty / 自定义 field 装饰器）
  ├─ 直接引用 contract 的错误码 / 枚举 / 路由常量        ← 语义轨
  └─ @nestjs/swagger 扫描 → apps/server/openapi.json     ← wire 轨的源头
       └─ openapi-typescript → @walnut/api-types/src/schema.d.ts（禁手改）
            └─ src/index.ts 手写语义别名（SystemUser 等）→ apps/admin、apps/e2e
```

这条分工的判据是「值的语义稳定性」：错误码数值、枚举取值这类**语义承诺**进 contract（改值 = 显式契约变更，快照审阅）；DTO 字段形状这类**随业务演进的结构**不进 contract，走生成链（改形状 = OpenAPI diff 审阅）。

### 3.2 已有门禁清单

| 门禁                   | 管什么                                                                                                       | 在哪                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| contract 快照          | 错误码数值、路由路径、wire 常量、权限码的静默变化必须显式审阅                                                | `packages/platform-any/contract/src/index.test.ts`（快照 + 结构用例）                            |
| contract entries drift | `src/<x>.ts` ↔ tsdown entries ↔ barrel ↔ package.json exports 四处全等；禁 `export *`                        | `packages/platform-any/contract/__tests__/entries.drift.test.ts`                                 |
| route parity           | 每条真实路由被 contract 值覆盖、每个 contract 值被真实路由锚定（反孤儿）、分组域与全局唯一                   | `tooling/scripts/src/ci/contract-routes.ts`（`pnpm walnut contract:routes`，C12 迁入）           |
| permissions parity     | 每个 `HasPermission` / 权限 `SetMetadata` 实参被 contract 覆盖、每个 contract 值被真实执行点锚定、值全局唯一 | `tooling/scripts/src/ci/contract-permissions.ts`（`pnpm walnut contract:permissions`，C12 迁入） |
| seed 权限 parity       | `sys_menu.permission ⊆ contract 权限全集`（单向往，防死权限）                                                | `tooling/scripts/src/ci/check-seed.ts`（C3，2026-11-30）                                         |
| OpenAPI 零 diff        | 「代码 ↔ openapi.json ↔ schema.d.ts」三者同步；两段检查 + prepush 对暂存区补一道 index vs HEAD 的防假绿      | `apps/server/package.json` 的 `openapi:check:*`；CI 有独立 openapi job                           |
| swagger 形状单测       | bearer 注入、servers、关键端点 200 schema、enum 参数                                                         | `apps/server/apps/api/src/common/swagger/__tests__/`                                             |

已知盲区（口径 2026-11-30，C4/C12 收口后更新）：route parity 对 CRUD 复合装饰器的盲区**已收口**——`WalnutCrudDecorators` 展开规则已写进 `contract-routes.ts`（19 个 CRUD controller 展开 74 条）；占位名逐段同名断言（C8/C12）与 `@Sse` 谓词亦已覆盖。仍保留的盲区：前缀常量同源自洽时两侧一起改不会红（`openapi:export` 零 diff 兜底）、import 别名形式的执行点不可见（全仓无别名，头注释记录）。

### 3.3 三个问题的现状定位

**路由地址** —— 两类「路由」要分开看：

- **API 路由**（HTTP endpoint）：ADR 0023 已收口 —— controller 类级前缀全部引用 contract 常量，方法级保留相对字面量（Nest 的方法路径相对前缀解析，硬塞绝对常量会改变真实路由），最终兜底是 `openapi:export` 零 diff。admin 侧 API 层消费同一份常量，字面量清零。
- **SPA 路由**（菜单 / 页面）：本仓是**后端下发** —— 登录后 `GET /auth/permissions` 返回 `permissionRouteTree` / `permissionMenuTree` / `permissionStrings`，admin 的 `buildRoutes()` 把路由树转成 `RouteRecordRaw[]` 并用 `import.meta.glob` 按 `node.component` 字符串匹配真实 `.vue` 文件；前端只写死 auth / 错误页 / lock 等内置路由。契约物是 `IWalnutAdminMenuMeta`（contract，纯 interface，server 的 `SysMenuMetaDTOBase` `implements` 它）与变换后的 `AuthPermissions`（admin 侧 `frontend-shapes.ts`）。

**模型接口与数据库设计** —— 本仓的分层是教科书式的「实体不出后端」：

- entity 在 `apps/api/src` 下是零个（口径 2026-11-30），全部私有于 libs 数据面（identity / system / auth / app-domain / repository，ADR 0022 分层）；对外可见的只有 wire DTO 谱系：`SysXxxDTOBase → SysXxxDTO → SysXxxDTOSafe / Tree / ListResponse / CreateRequest / UpdateRequest`。
- `ClassSerializer` 全局 `excludeExtraneousValues: true` 保证 wire 面受控（未标 `@Expose` 的字段物理不出接口）；派生 DTO 用自研 `RealPickType` / `RealPartialType`（原生 PickType 不补 `@Expose` 会静默丢字段）。
- 前端拿到的永远是生成物而非实体：`@walnut/api-types/src/schema.d.ts` 由 openapi.json 机械生成（`--default-non-nullable=false` 保可选性不失真），别名层补语义名（`SystemUser` 等），并明确注释 `createdAt` / `updatedAt` 是 ISO string 不是 `Date`。
- 数据库设计本身的文档真源是[数据模型与表设计](/content/backend/schema)（现状文档），前端没有也不需要有 DB 形状的类型。

**接口入参出参** —— 出参已生成化，入参已收口（C1）：

- 出参：admin 82 个文件 import `@walnut/api-types`（口径 2026-11-30），业务 API 函数的响应泛型全部来自生成物别名；`src/api/types/frontend-shapes.ts` 只保留「不可从 swagger 推导」的前端消费形态（如 `AuthPermissions` 变换结果）。别名层历史上垫过三类 shim：「Safe `& { id: string }`」（响应恒真补偿）、「无 id DTO 的约束性虚构」（AppLogger / AppMonitorCache）、「端点响应别名」（正确形态，不是 shim）——前两类**已随 C2（2026-11-30）从 server 源头收口**（响应面 DTO 的 `id` 必填 + 组装行补真实稳定 id），现在只剩第三类。
- 入参：**已收口（C1，2026-11-30）**。`apps/admin/src/api/request.d.ts` 只剩 4 条带理由残留（`LoginFormModel` 客户端表单模型、`Google`、WebAuthn 三方交集、`Device.Initial`），OTP / TOTP / WebAuthn options / OPAQUE / Deleted.Recover / UserIdentity / UserDevice 的请求面全部改消费 `@walnut/api-types` 的 `AuthXxxRequest` / `SystemXxxRequest` 语义别名；路径参数（identity 的 type/purpose、device 的 deviceId）在 API 函数签名里显式前置，body 只留生成 DTO。

## 4. 路线全景

### 4.1 路线 A：OpenAPI 中枢（本仓现行）

链路：**代码优先**（DTO 装饰器）→ 生成 OpenAPI → 消费端 codegen。NestJS 生态的对应物就是 `@nestjs/swagger` 扫描 controller 与 DTO —— 本仓 `swagger.document.ts` 是唯一组装入口，`export-openapi.ts` 离线导出。

**类型生成器格局**（2026-11-30 快照，各家定位以官方文档为准）：

| 工具                | 定位                                               | 产物                                                  | 对本仓                                                                                                                                                    |
| ------------------- | -------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| openapi-typescript  | 类型 only                                          | `paths` / `components` / `operations` 纯类型          | **在用**（7.13.0）；零运行时，schema.d.ts 禁手改                                                                                                          |
| openapi-fetch       | 类型 + 薄客户端（官方口径约 6 kb，tree-shakeable） | `createClient<paths>()`：路径字面量、body、响应全联动 | 机制层不可换 —— 本仓 axios 的加密 / 签名 / 刷新 token 拦截器是策略层资产；但「用 `paths` 推导端点形状」可以借鉴（e2e 的 `EndpointData<P, M>` 已是同形态） |
| @hey-api/openapi-ts | 全 SDK 生成（可插 TanStack Query / Zod 插件）      | 生成 client 函数 + 类型                               | 不引入：生成的 client 代码与既有「axios 机制层 + admin 策略层」分层冲突，两套 HTTP 栈并存得不偿失                                                         |
| orval               | 全 SDK（hooks / MSW mock）                         | 同上                                                  | 同上                                                                                                                                                      |
| kubb                | 插件化生成器                                       | 灵活但重                                              | 同上                                                                                                                                                      |

**治理面**（spec 之后的长治久安）：

- **零 diff 快照**（已有）：生成物 checked-in + `git diff --exit-code`，管「代码 ↔ spec ↔ 生成物」三者同步 —— 这是本仓已有的、也是路线 A 里最硬的一道闸。
- **tsc 波及**（已有）：生成类型变化自动波及 admin 编译，管「前端消费面的形状破坏」。
- **oasdiff**（缺）：对两个版本的 spec 做语义 diff，专抓「破坏性变更」（官网口径 792 类规则，2026-11-30）。增量价值评估为**中低**：tsc 已覆盖「前端用到的形状」大头，oasdiff 补的是「当前没人消费但语义破坏」与 e2e / 未来外部消费者的保护 —— 可作为可选拍板项。
- **Spectral**（缺）：spec 质量 lint（operationId 稳定性、命名约定）。operationId 进生成物（`operations["SysUserController_list"]`），controller 方法改名会波及 admin 引用 —— 现在靠零 diff 变红，Spectral 是把它规则化，优先级低。

### 4.2 路线 B：TS 端到端 RPC

| 框架    | 模型                                              | OpenAPI                         | 与 NestJS 的关系                 |
| ------- | ------------------------------------------------- | ------------------------------- | -------------------------------- |
| tRPC    | procedure RPC，类型经 router 链路推断             | 原生无（社区适配器属边缘方案）  | 无官方集成                       |
| ts-rest | contract-first：Zod 定义 contract，双端实现       | ✅ 从 contract 生成标准 OpenAPI | 需要替换 controller 层与校验体系 |
| oRPC    | procedure，2025 年 v1 stable；与 OpenAPI 双向兼容 | ✅ 兼容 OpenAPI 客户端          | 同上                             |

**判定判据**（三家官方与社区对比文的共识）：路线 B 的甜点是「两端同 TypeScript、绿场、过程式 API、无对外文档需求」。本仓三条都不满足：47 个 controller（口径 2026-11-30）+ guard / 装饰器体系 + Scalar 文档 + e2e 的 `EndpointData` 全部投资在 OpenAPI 上；迁移 = 重写 controller 层。**结论：不迁移。「契约单真源」的收益已被路线 A 的「DTO 装饰器体系 + openapi 零 diff」近似达成，而 B 要付出的是整层重写。**

### 4.3 路线 C：Schema 单真源

2025-2026 这条路线的关键变化有两条，都已核实：

1. **Zod 4 stable** 且实现了 Standard Schema 规范（Zod / Valibot / ArkType 的公共接口）。
2. **NestJS 12 官方支持 Standard Schema 进 OpenAPI**：route 参数装饰器接受 `schema` 选项，实现了 Standard JSON Schema 的库（Zod 4.2+）**零配置**被 `@nestjs/swagger` 拾取并转成 OpenAPI 的 request body / parameters（文档明示目标 openapi-3.0；不兼容的库走 `standardSchemaConverter` 兜底）。

也就是说，[ADR 0016](/content/adr/0016-validation-strategy) 当年「Zod 要多一层胶水」的成本理由已消失（这一点 [Zod 评估订正记录](/content/adr/zod-evaluation)已在 2026-11-04 确认）。但其余不迁移理由逐条仍成立：本仓的 `WalnutAdminDecoratorField*` 已把 validation + transformation + swagger 文档三合一（体验上就是「单一声明」），存量 DTO 迁移成本高、双范式并存成本高、前端表单复用（VeeValidate + Zod）未启动。触发条件表无一满足。**结论：维持 ADR 0016；本篇新增事实只有一条 —— 重新评估时，成本项只剩「存量迁移」本身。**

### 4.4 路线 D：GraphQL

本仓 REST 已定型（176 paths，口径 2026-11-30），GraphQL 只在「客户端形态多样、按需取数是痛点」时才有净收益 —— 见第 5 节 twenty 案例的机制描述。对本仓不适用，不再展开。

### 4.5 选型判定

| 判据（按权重排序）                                        | A                        | B                       | C                                | D          |
| --------------------------------------------------------- | ------------------------ | ----------------------- | -------------------------------- | ---------- |
| 保住既有投资（47 controller / guard 体系 / Scalar / e2e） | ✅                       | ❌ 整层重写             | ◐ DTO 体系重写                   | ❌         |
| 「前端避免重复 interface」的目标达成度                    | ✅ 生成物 + `paths` 推导 | ✅ 推断最彻底           | ✅ schema infer                  | ✅ codegen |
| 对外文档 / 第三方消费者                                   | ✅ OpenAPI 是产物        | ◐ ts-rest / oRPC 可产出 | ◐ 需 converter                   | ✅         |
| 与 axios 策略层（加密 / 签名 / 刷新 token）的兼容         | ✅                       | ❌ 自带 client          | ✅（只换校验层）                 | ◐          |
| 迁移风险                                                  | 零（现行）               | 极高                    | 高（~100+ DTO，口径 2026-11-30） | 极高       |

**结论：维持路线 A，把力气花在残差收口与治理工具上。** 重开这个决策的判据：出现第二个非 Vue 前端（ROI 重估 C 路线）、或新增绿场子服务自选技术栈（届时可试点 B / C，不背存量）。

## 5. 开源项目的契约设计

> 数据来源：2026-11-30 各仓库默认分支的浅克隆（放在仓库外工作目录），文内路径均为仓库内真实路径；未核实到的一律标注（见第 8 节）。「为什么这么设计」的动机部分是结构推断，未逐一考证 PR 讨论。

### 5.1 总览：五类范式

| 范式            | 项目                                                 | 契约机制                                                              | 一句话                   |
| --------------- | ---------------------------------------------------- | --------------------------------------------------------------------- | ------------------------ |
| 共享 DTO 包     | Novu（NestJS + React）                               | `@novu/shared` 手写 DTO，controller 返回类型 / swagger / 前端三处复用 | 与本仓 contract 定位最近 |
| GraphQL codegen | Twenty（NestJS + React）                             | `@Entity` + `@ObjectType` 双装饰 + 按 schema 分三套 codegen           | 「实体即契约」的激进派   |
| OpenAPI 中枢    | Formbricks（Next.js）                                | spec bundle 入库 → 生成 zod → `--check` 防漂移 + spec 覆盖率测试      | 防漂移机制最全           |
| zod 单源        | Dub（Next.js）                                       | zod schema 一处定义，`z.infer` + `zod-openapi` 同源                   | 同仓同语言的高性价比     |
| 端到端 RPC      | Cal.com、Documenso（内部）                           | tRPC 过程推断；Documenso 另用 ts-rest contract 对外发 REST            | DX 极致，ORM 类型易外泄  |
| 无契约          | ToolJet、Infisical、vben、soybean v2、naive-ui-admin | 手写字符串 + 手写 / 无类型                                            | 反面标尺                 |

### 5.2 逐项目要点

**Novu**（`novuhq/novu`，Nx monorepo）—— 「共享 DTO 包」路线的完整样本：DB 层（`libs/dal` 的 Mongoose entity + schema）与契约层（`packages/shared/src/{dto,entities,consts}`）严格分离，controller 同时拿共享 DTO 当返回类型、`@ApiResponse` 与前端类型（`dashboard` 里 `from '@novu/shared'` 714 处、`from '@novu/api'` 0 处，当日实测）。前端路径是手写内联字符串，靠 client 收口版本段。对外 SDK（`@novu/api`）由 Speakeasy 从 swagger 生成，**只服务外部消费者** —— `api.client.ts` 里有一段 `DO NOT CHANGE THIS CODE` 把生成的 SDK 注释掉，内部坚持轻量 fetch。另有 `lint:openapi`（Spectral）与 CI 的 validate-openapi action。

**Twenty**（`twentyhq/twenty`）—— 最激进也最有警示性：核心模块的 TypeORM entity 同时挂 `@ObjectType`（`user.entity.ts` 一份类既是表结构又是 GraphQL 类型），DB 迁移直接变成 API breaking change，靠 `upgrade-version-command/**` 一大批版本升级命令兜底；业务对象（用户自建）则完全没有静态类型，按运行时元数据拼 GraphQL（`ObjectRecord = Record<string, any>`）。它是案例集中**唯一**抽共享路由常量的：`twenty-shared/src/types/ApiPath.ts`（注释要求与 nginx ingress 同步 —— 本质是「部署耦合段」常量，不是业务路由表）。codegen 按三个 schema 分治（core / metadata / admin-panel 各一套产物）。

**ToolJet**（`ToolJet/ToolJet`）—— 反面对照：前端以 JS/JSX 为主（当日统计 2078 个 `.jsx` vs 97 个 `.ts`），51 个 service 里 47 个模板字符串拼 URL，后端 48 个 DTO / 108 个 entity 前端一概看不见。证明「有 NestJS 后端」并不自动带来契约。

**Cal.com**（`calcom/cal.com`）—— tRPC 端到端推断的标本：入参 zod 显式标注，出参不声明、由 handler 直接推断 —— **Prisma 类型顺着出参漏进前端**（前端 56 处 import `@calcom/prisma`，部分 RSC 直查库）。另有一套独立的 NestJS v2 REST（`apps/api/v2`）服务外部 API 用户，web 端零消费。tRPC 的 tRPC 版本还在 beta 线。

**Dub**（`dubinc/dub`）—— 注意时效：**当前 main 已无 tRPC**（全仓 grep 为 0），改走 App Router Route Handlers + zod 单源：`lib/zod/schemas/*` 一处定义，前端表单校验（24 处 import）、后端解析、`zod-openapi` 的 `createDocument` 三处复用。URL 手写、无集中常量；生成物防漂移也没做，靠同仓相对 import 兜住。

**Formbricks**（`formbricks/formbricks`）—— **防漂移三件套**，本案例集最值得抄的机制：

1. spec bundle **提交进仓库**（`docs/api-v3-reference/openapi.yml`）；
2. `@formbricks/api-v3-schemas` 用 `@hey-api/openapi-ts` 从 bundle 生成 **zod 模块**（不只类型），`schemas:check` 做逐字节比对，漂移即 exit 1，挂在 `pnpm lint`；
3. 契约测试**反向校验实现**：手写 router schema 与生成物 diff（`*.schemas.contract.test.ts`，带 `EXPECTED_UNENFORCED` 白名单）+「每个 route 都被 spec 覆盖」的覆盖率测试（`route-spec-coverage.test.ts`）。

**Infisical**（`Infisical/infisical`）—— 反例：后端 Fastify + zod 渗透率极高（当日统计 1370 个文件 import zod）+ `@fastify/swagger` 运行时文档，但前端逐域手写类型（`hooks/api/*/types.ts`），全仓无任何 codegen 工具 —— 「有 swagger 无 codegen」正是生成类型包的最大收益场景。

**Documenso**（`documenso/documenso`）—— 双轨样本：内部 tRPC（挂在 Hono 上）；公开 v1 用 **ts-rest contract 即唯一真源**（`packages/api/v1/contract.ts`，且复用 tRPC 的 zod schema 同时喂两端），`@ts-rest/open-api` 从 contract 生成文档、`/openapi.json` 直接暴露。

**vue-vben-admin v5**（`vbenjs/vue-vben-admin`）—— 与本仓形态最像的前端壳：API 层是「骨架」（`apps/web-antd/src/api/core/` 只覆盖登录 / 菜单 / 用户），请求客户端在 `packages/effects/request`（axios 封装 + 拦截器链，与本仓 `@walnut/http` 同构）；但类型纯手写（`get<T>` 的 `T` 调用点自填），mock 是 Nitro 文件路由，官方文档全篇未提 openapi / codegen。分层值得抄，类型策略把问题留给了使用者。

**soybean-admin v2 + 官方 NestJS 后端**（`soybeanjs/soybean-admin`、`soybeanjs/soybean-admin-nestjs`）—— 关键发现：官方前后端组合自己也没解决契约 —— 后端 NestJS + CQRS + Prisma + class-validator DTO 规规矩矩，前端 `typings/api/*.d.ts` 手写全局命名空间，与后端 DTO 无任何生成关系；且后端 DTO 直接 `@IsEnum(Status)` 把 **Prisma 枚举漏到 API 契约面**。但 `docs/v3.md`（v3 实现方案，**草案供评审**）把痛点写成了目标：「单一契约源 + OpenAPI codegen（openapi-typescript）→ typed client，mock 退役、手写 API 层全删」—— **目标态与本仓现状几乎同构**（已核对当前 main：`src/schema/` 不存在，仍是 v2.3.0，引用时注意是路线图不是事实）。

**naive-ui-admin**（`jekip/naive-ui-admin`）—— 最弱档标尺：`InResult<T = any>` 全局类型且调用处从不填参，入参 `any`，路径硬编码且有拼写不一致 —— 泛型留空等于没有类型。

### 5.3 三问的业界共识（11 仓库归纳）

**(a) 路由地址怎么共享 —— 共识是「不共享完整 path」**。11 个仓库里只有 Twenty 抽了共享常量（且是部署耦合段：前缀/版本级）；其余要么框架接管（tRPC 过程名、Next 文件路由），要么手写字符串 + 统一 client 收口 baseURL / 版本 / 鉴权信封。真正被普遍共享的是「前缀 + 版本 + 信封结构」，不是每个 endpoint。

**(b) entity → DTO → 前端隔几层 —— 分三档**：

| 档位                    | 代表                                                    | 做法                           | 风险                                       |
| ----------------------- | ------------------------------------------------------- | ------------------------------ | ------------------------------------------ |
| 0 层（实体即契约）      | Twenty                                                  | `@Entity` + `@ObjectType` 同体 | DB 迁移 = API breaking，靠升级命令重资产兜 |
| 1 层（实体 + 手写 DTO） | soybean-nestjs、Novu 请求 DTO                           | 实体留后端，DTO 手写           | 双写漂移（Prisma enum 漏进 DTO）           |
| 2 层（实体 + 生成契约） | Novu 共享包、Dub / Formbricks / Documenso zod、**本仓** | ORM 只在内层，API 形状独立定义 | 需要 discipline 保证 route 不回吐 ORM 对象 |

把 ORM 类型直给前端的有：Twenty（结构如此）、Cal.com（Prisma enum + RSC 直查）、soybean-nestjs（DTO 引 `@prisma/client`）。

**(c) 入参出参类型怎么拿 —— 四条路线及适用条件**：

1. 共享包手写（Novu / vben / soybean / naive / Infisical）：成本最低靠人审，仓库越大越腐化（Infisical 是警戒线标本）。
2. OpenAPI → codegen（Formbricks / Twenty / Novu 对外 SDK / soybean v3 计划 / **本仓**）：适合已有 swagger 且前端消费方多；必要配套是「生成物入库 + 防漂移闸」。
3. 端到端推断（Cal.com / Documenso 内部）：DX 最好，绑定同仓同语言，且出参不显式声明时 ORM 类型外泄。
4. 运行时元数据（Twenty 的 ObjectRecord）：只适合「用户自定义对象」类产品，普通后台不适用。

### 5.4 反模式清单（均有实仓出处）

1. **泛型留空**：naive-ui-admin `InResult<T = any>` 从不填参。
2. **信封层 `any`**：soybean `App.Service.Response<any>` + transform 直取 `data.data`，错误码语义靠猜。
3. **前后端各写一遍同名类型**：soybean 官方前后端组合即是（`Api.Auth.LoginToken` 与后端 DTO 无机械关联）。
4. **生成物无漂移检测**：案例集中只有 Formbricks 做了逐字节 `--check` + spec 覆盖率测试；其余「记得就跑」。
5. **ORM 类型漏到 API 表面**：Cal.com 前端 56 处 import `@calcom/prisma`；soybean-nestjs 的 DTO `@IsEnum(Status)`。
6. **前端 import 服务端源码**：ToolJet 测试里相对路径引 `server/src/...`。
7. **JS 前端 + NestJS 后端**：ToolJet 47/51 个 service 模板字符串拼 URL、零类型。
8. **生成 SDK 硬塞内部前端**：Novu 反向印证 —— 生成的 `@novu/api` 在 `api.client.ts` 里被显式注释禁用，SDK 只对外。

### 5.5 对本仓的印证与校准

- **印证一（路线）**：本仓 = 案例中「OpenAPI 中枢 + 生成物入库 + 防漂移闸」的完备形态；soybean v3 把与本仓现状同构的形态当作**目标态**去规划 —— 业界正在收敛到这条路线，本仓已经在终点附近。
- **印证二（闸门）**：Formbricks 的三件套里，本仓已有两件（生成物入库 + `openapi:check` 逐字节零 diff ≈ 它的 `schemas:check`），**缺「spec 路由覆盖率测试」**（每条真实路由都出现在 openapi.json 的 paths 里，顺带覆盖 CRUD 复合装饰器盲区）→ 收口计划 C4。
- **校准一（路由常量）**：业界只共享「前缀 + 版本 + 信封」，本仓的全量路由常量表 + parity 门禁在案例集中**最激进但成立** —— 因为 parity 门禁把维护成本机械化了，不必回退；新增契约面（权限码）**已沿用（C3，2026-11-30）**同一模式：常量进 contract + 双向 parity 门禁。
- **校准二（两种共享形态各取所长）**：Novu 证明「手写共享 DTO 包」可行（且它拒绝把生成 SDK 塞给内部前端），本仓把这一形态用在**语义轨**（contract：错误码 / 枚举 / 常量），把生成形态用在 **wire 轨**（api-types）—— 恰好是两种形态的分工版，不需要改道。
- **不学 Twenty**：`@Entity` + `@ObjectType` 双装饰让 DB 迁移直接变 API breaking；本仓 entity 私有 + DTO 谱系 + mapper 的分层正是对的做法，保持。

## 6. 三问的业界答案 × 本仓落点

### 6.1 路由地址

- **业界答案**：成熟度从低到高三档 —— ① 前端硬编码 url 字符串（最普遍的反模式，admin 模板生态尤甚）；② 集中常量表 + parity 门禁（自研系的天花板，本仓 ADR 0023 在这一档）；③ 生成物即路由表：`paths` 的字面量键直接成为调用侧的类型约束，路径 / 方法拼错编译红（codegen 路线的附带收益，本仓 e2e 已用，admin 未用）。11 仓库的实测口径（§5.3a）：只有 Twenty 抽了共享常量且只到「部署耦合段」，其余框架接管或手写字符串 —— 本仓的 ② 全量形态在案例集中最完备。
- **本仓已有**：API 路由的 ② 已落地；SPA 路由走「后端下发 + meta interface」模式，与主流 RBAC admin（后端管菜单）同构。
- **残差与去向**：① route parity 对 CRUD 复合装饰器的盲区 → 计划批次 C4；② 菜单 `node.component` 字符串与 `import.meta.glob` 集合没有对账（匹配失败的行为未验证，见第 8 节）→ 计划批次 C4 一并核；③ admin 侧是否升到 ③（`paths` 推导 API 函数签名）→ 计划批次 C9 评估，不默认做。

### 6.2 模型接口与数据库设计

- **业界答案**：共识是「实体不出后端」，前端拿 wire DTO 或生成物；把 ORM 实体类型直接给前端（常见于 Prisma `User` / Drizzle infer 的小项目）被成熟项目视为反模式 —— 实体形状是存储优化对象，一改动就波及前端，且序列化形态（`Date` → ISO string、关联的 inflate / deflate）在类型上不可见。案例反例都有实仓出处（§5.3b / §5.4）：Twenty 的 `@Entity` + `@ObjectType` 同体（DB 迁移 = API breaking）、Cal.com 前端 56 处 import `@calcom/prisma`、soybean-nestjs 的 DTO 直接 `@IsEnum(Status)` 把 Prisma 枚举漏到契约面。
- **本仓已有**：分层完整（entity 私有 → DTO 谱系 → ClassSerializer 受控 → 生成物镜像），且比多数开源项目多了两道闸（ClassSerializer 强制 `@Expose`、openapi 零 diff）。**这一问没有欠账。**
- **残差与去向**：Safe DTO 兼任过滤面导致响应面 `id` 可选 → 前端别名层垫 shim → **已收口（C2，2026-11-30）**：server 在响应声明处改用响应面 DTO（`id` 恒有，locale 的 `groupKey` 一并必填），AppLogger / AppMonitorCache 由 server 补真实稳定 id（日志文件相对路径 / Redis 全量 key），别名层垫层清零、BaseAPI 的 `{ id: string }` 约束不变。

### 6.3 接口入参出参

- **业界答案**：DTO（或 schema）是入参出参的唯一真源，前端类型一律生成或推断，不手写；消费端按投入从轻到重三形态 —— ① `components['schemas']` + 手写函数签名（最低投入）；② `paths` 推导（调用即约束，无需生成 client 代码）；③ 全 SDK 生成。本仓机制层（加密 / 签名 / 刷新 token 的 axios 策略层）决定了 ③ 不划算、① 与 ② 可以组合 —— Novu 的实践反向印证了 ③（生成的 SDK 在内部前端被显式注释禁用，`@walnut/http` 与之同构）。案例的另一条印证：Formbricks 防漂移三件套里，本仓已备齐两件（生成物入库 + 逐字节零 diff），唯缺 spec 路由覆盖率测试（§5.5）；soybean v3 草案的目标态与本仓现状同构。
- **本仓已有**：出参全量 ①，e2e 已用 ②（`EndpointData`）。
- **残差与去向**：入参 `IRequestPayload` 31 个手写成员（C1 前口径）→ 计划批次 C1 逐模块替换为生成 schema（server 缺请求 DTO 的端点先补 DTO，这本身也是 Scalar 文档完整性的收益）；替换判据沿用 device initial 的先例 —— 「请求面就是生成物本身，不再有 shim」。**已收口（C1，2026-11-30）**：残留 4 条且各带理由；唯一没有 server 真源的 Google 登录不改「手写」形态，而是删掉了 server 那个零消费的死 DTO（body 由 passport strategy 消费，controller 无 `@Body()`）。

## 7. 结论与建议

1. **不换路线**：四条路线的判定表见 4.5；本仓现行的路线 A 就是 REST + OpenAPI 生态的成熟主流，欠账不在路线在覆盖面。
2. **残差收口交给计划**：三处残差 + 2026-11-30 三路盘点（server 语义值穷举 / admin 手写镜像反查 / OSS 共享包分类）新增的收束面，批次拆解、验收标准与已拍板决策见[前后端契约收口计划](../plans/contract-completion-plan.md)（v2：C0 缺陷修复 → C1 请求类型生成化 → C2 shim 源头修复 → C3 权限码 → C5 wire 枚举 → C6 校验常量 → C7 字典对齐 → C8 路由/e2e → C4 对账收口 → C9 可选评估）。
3. **保持观察（不排期）**：Nest 12 Standard Schema（ADR 0016 触发条件）、oRPC 的 NestJS 集成成熟度（绿场子服务场景）、oasdiff / Spectral 的引入时机（外部消费者出现时）。

## 8. 未核实 / 存疑

按「结论被当事实引用会造成损失就该列在这里」的判据：

- 第 5 节案例基于 2026-11-30 各仓库默认分支的浅克隆逐仓核对（文件路径与 import 计数为当日实测），但项目演进快，引用前以仓库现状为准；各项目「为什么这么设计」的动机部分是结构推断，未逐一考证 PR / 讨论；vben-admin-pro 为闭源未核实；Dub 的 npm SDK 与对外 OpenAPI 路由不在主仓库。
- oasdiff「792 类破坏性变更」是官网自述口径，未逐条核。
- openapi-fetch「约 6 kb」是官方文档口径，未实测。
- `buildRoutes()` 对「菜单 `node.component` 字符串匹配不到 `.vue`」的运行时行为未验证（静默 404 还是报错）—— 这是 C4 批次要先验证的事，不是本篇结论。
- 「业界主流」均为检索到的多数实践与官方对比文口径，未做系统性定量统计。

## 9. 参考资料

**工具与对比**

- openapi-typescript / openapi-fetch：[openapi-ts.dev](https://openapi-ts.dev/openapi-fetch)（openapi-fetch 官方文档）
- hey-api：[hey-api 官方仓库](https://github.com/hey-api/openapi-ts)
- orval：[orval.dev](https://orval.dev/)
- kubb：[kubb.dev 对比表](https://kubb.dev/docs/5.x/introduction/comparison)
- 生成器选型对比：[Which OpenAPI Codegen Should You Choose?（dev.to，2025）](https://dev.to/nyaomaru/which-openapi-codegen-should-you-choose-openapi-typescript-vs-hey-api-vs-orval-vs-kubb-100p)、[Orval vs openapi-typescript vs Kubb（pkgpulse，2026）](https://www.pkgpulse.com/guides/orval-vs-openapi-typescript-vs-kubb-openapi-client-2026)、[Typesafe API Code Generation（saschb2b.com，2026）](https://www.saschb2b.com/blog/typesafe-api-codegen-2026)
- RPC 路线对比：[Hono RPC vs tRPC vs ts-rest（pkgpulse，2026）](https://www.pkgpulse.com/guides/hono-rpc-vs-trpc-vs-ts-rest-type-safe-api-clients-2026)、[oRPC v1 公告（orpc.dev，2025）](https://orpc.dev/blog/v1-announcement)、[tRPC vs Hono RPC vs ts-rest（kanopylabs，2026）](https://kanopylabs.com/blog/trpc-vs-hono-rpc-vs-ts-rest)
- Zod 与 Standard Schema：[Zod 4 release notes](https://zod.dev/v4)、[NestJS OpenAPI 官方文档（Standard Schema 一节）](https://docs.nestjs.com/openapi/introduction)、[nestjs-zod](https://www.npmjs.com/package/nestjs-zod)
- 治理工具：[oasdiff 破坏性变更规则](https://www.oasdiff.com/docs/breaking-changes)、[oasdiff GitHub](https://github.com/oasdiff/oasdiff)、[Spectral 与 oasdiff 的分工（mironsoft，2026）](https://www.mironsoft.de/en/blog/restapi-detecting-api-breaking-changes-automatically-in-ci-with-openapi-diff-tools)

**开源案例**（§5 证据来源，均为 2026-11-30 默认分支口径）

- [novuhq/novu](https://github.com/novuhq/novu) ｜ [twentyhq/twenty](https://github.com/twentyhq/twenty) ｜ [ToolJet/ToolJet](https://github.com/ToolJet/ToolJet)
- [calcom/cal.com](https://github.com/calcom/cal.com) ｜ [dubinc/dub](https://github.com/dubinc/dub) ｜ [formbricks/formbricks](https://github.com/formbricks/formbricks)
- [Infisical/infisical](https://github.com/Infisical/infisical) ｜ [documenso/documenso](https://github.com/documenso/documenso)
- [vbenjs/vue-vben-admin](https://github.com/vbenjs/vue-vben-admin) ｜ [soybeanjs/soybean-admin](https://github.com/soybeanjs/soybean-admin) 与 [soybeanjs/soybean-admin-nestjs](https://github.com/soybeanjs/soybean-admin-nestjs) ｜ [jekip/naive-ui-admin](https://github.com/jekip/naive-ui-admin)

**仓库侧真源**

- 契约分工与门禁：[ADR 0023](/content/adr/0023-contract-uplift-and-route-parity-gates)、[ADR 0004](/content/adr/0004-direct-contract-consumption)、[ADR 0013](/content/adr/0013-barrel-exports-policy)
- 验证策略：[ADR 0016](/content/adr/0016-validation-strategy) 与 [Zod 评估订正](/content/adr/zod-evaluation)
- 分层与 wire 面：[ADR 0022](/content/adr/0022-backend-lib-layering-and-composition-roots)、[DTO 与装饰器](/content/backend/dto)、[数据模型与表设计](/content/backend/schema)
