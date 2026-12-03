# 架构待办事项

> **本页是本仓架构债的唯一真源。** 每条都写「**判据** + 证据到 `path:line` + 成本级别」，
> 不写「谁在哪天怎么做的」—— 逐批执行记录、已移出项的核实记录在
> [架构待办的历史](/content/archive/2026-09-24-architecture-ledger-history)（冻结语料，不必逐次通读）。
>
> 判据优先于清单：**「表里还剩什么」比「一共做完多少」有用**。所以做过的条目只留一行证据
> （见「已彻底关闭」），防止将来有人把做完的事再捞回来；仍然开着的条目必须写清「它现在为什么不能做 / 卡在谁那里」。

**最后核实**：2026-12-03 ｜ 工作树 0 dirty ｜ 包数以 `pnpm-workspace.yaml` 的 `packages` 字段为准
｜ 文档面门禁全绿（`lint:docs-refs` / `lint:adr` / `lint:doc-ts` / `lint:doc-budget` /
`format:check` / `build:docs`）；代码面门禁以 `pnpm prepush` 为准

## 优先级总览

| 级别       | 判据                                             | 条目                                                                                                                                                                                                                                                                                                |
| ---------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ~~P0~~     | 阻塞首次发版                                     | **当前为空** —— 唯一的 tag 发布链路端到端验证已被决定推迟，见下面「搁置」一节                                                                                                                                                                                                                       |
| ~~P1~~     | **没有任何东西在看这一面**（不是「哪里写错了」） | **当前为空** —— 已知的几面都有人看着：turbo tags 反向断言、根脚本形态、脚本入口两条 ESLint、动态 import、madge 0 环、四道文档门禁。2026-11-04 复核无新增                                                                                                                                            |
| **P2**     | 维护性 / 体验改善，成本有据                      | TS 7 迁移准备                                                                                                                                                                                                                                                                                       |
| **P3**     | 远期 / 条件触发                                  | 后端验证策略落地 · E2E 收尾（Phase 2/3） · 组件文档补写 · **UI 分层遗留（见下方同名小节）** · 两处安全观察 · `@walnut/i18n`/`@walnut/security` 新包 · Phase 4 组件自动注册 · `Global/AI` 评审缺陷 · 基建注释历史账 · env 模板三个 `VITE_*` · `list` 旧 `query` 兼容路径退役 · 设备缓存 TTL 兜底自愈 |
| **搁置**   | 等条件成熟（外部依赖，或已决定先不动）           | `pnpm peers check` · tag 发布链路端到端验证 · GitHub Environments · 国内 self-hosted runner · 锚点校验 · Windows Node 原生崩溃（24.15+ 回归）                                                                                                                                                       |
| **未裁决** | 连「做不做」都还没定                             | `C4` / `C5` / `C6` + 2026-09-21 评审遗留的 4 条设计选型                                                                                                                                                                                                                                             |

---

## 已彻底关闭（2026-11-04 核实；2026-12-03 追加 UI 分层收口项）

> 一行一条，只留**证据**。做过的细节在[执行记录](/content/archive/2026-09-24-architecture-ledger-history)，
> 决策理由在 `industry-research/backend-architecture-review/07-decisions.md`。

| 项                                                    | 证据（判据落到路径）                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D0** 单体内后台（不拆产品线）                       | 判据「抽包正当性 = 本仓自己的复用」：没有第二个产品线，`packages/platform-node` 至今未建（延后见「待触发」）                                                                                                                                                                                                                                                                                                                                                   |
| **D1** 删 `@walnut/ui` + 注册表改显式                 | `packages/platform-web/ui` 已不存在；3 个 naive 透传组件回到 `apps/admin/src/components/UI/`；`Base:Switch` 的「按目录名动态 import」换成静态注册表（2026-12 已按 ADR 0034 分批重建、批次 1 已实施，`packages/platform-web/ui` 为现役包）                                                                                                                                                                                                                      |
| **D2** list 三槽位止血 + 显式 `filters` wire          | 入参契约在 `apps/server/libs/list/src/list.dto.ts`（`filters: FilterDTO[]`），算子按**列类型**选在 `apps/server/libs/repository/src/pg-list.builder.ts`；回归面是 `apps/server/apps/api/test/integration/` 各 `*.int-spec.ts` 的 `filters` 断言                                                                                                                                                                                                                |
| **D3** worker 真接线                                  | `apps/server/apps/worker/src/main.ts`（组合根）+ `deploy/docker-compose.yml` 的 worker service（同一镜像、只换 command）+ `deploy/post-verify.sh` 的 `RUN_WORKER` 校验                                                                                                                                                                                                                                                                                         |
| **D6** `@walnut/types` 保留、platform 改 web          | `packages/platform-any/types/package.json` 的 `"platform": "web"`；后端对它的消费为 0（判据：`rg '@walnut/types' apps/server`）                                                                                                                                                                                                                                                                                                                                |
| **D7** `@walnut/utils` 收缩                           | `packages/platform-any/utils-core/src/` 只剩 `sign-raw.ts` / `object-paths.ts`（各带 spec），浏览器专用的值已下沉 `packages/platform-web/client`                                                                                                                                                                                                                                                                                                               |
| **D8** platform-web 删桶入口                          | `packages/platform-web/{client,http}/src/index.ts` 都不存在，只留子路径导出；ADR 0013 的口径改为「桶取决于有没有仓外消费者」                                                                                                                                                                                                                                                                                                                                   |
| **D9** `api-types` 归类 + `openapi:check` 两段        | 生成物在 `packages/generated/api-types/`；第二段查**暂存区**（`tooling/scripts/src/ci/__tests__/prepush.test.ts` 的「已 add 的生成物不许让门禁绿」）                                                                                                                                                                                                                                                                                                           |
| **D11** 分布式锁端口化                                | `apps/server/libs/lock/src/lock.port.ts` + `murlock.adapter.ts`（各带 spec），消费方按端口注入而不是直取 murlock                                                                                                                                                                                                                                                                                                                                               |
| **D12** 域缓存登记制                                  | ADR 0022 Decision 5 的四条准入判据 + 命名 `<domain>.cache.ts`（`apps/server/libs/cache/src/service/`）；新增域缓存不满足判据就不许进门                                                                                                                                                                                                                                                                                                                         |
| **D15** 分页稳定                                      | `apps/server/libs/repository/src/pg-list.builder.ts:120` 的 `withPgListTiebreaker(...)`：默认排序末尾追加 id 兜底                                                                                                                                                                                                                                                                                                                                              |
| **D18①** frontend 侧边界规则                          | 落在 `turbo.json:62-77`（`platform-web` deny `platform-node`）。刻意**不新建**只服务单包的 `frontend` 键，理由写在注释里；反向断言由 `lint:turbo-cache` 守                                                                                                                                                                                                                                                                                                     |
| **D18③** admin 动态 import 门禁                       | `tooling/scripts/src/ci/check-dynamic-imports.ts` 已进 `prepush.ts:145`（`lint:dynamic-imports`）。**`D18②` 仍开着**（编号 `C5`），见「未裁决」                                                                                                                                                                                                                                                                                                                |
| **D19** 不引 dependency-cruiser，madge 0 环进 prepush | `prepush.ts:87-90` 的 circular 段；`prepush.test.ts:67` 断言「摘掉 `--circular` 就红」（防止门禁退化成只数文件）                                                                                                                                                                                                                                                                                                                                               |
| **`.data` mtime 判据**                                | `apps/server/apps/worker/README.md` 的 SIGTERM 复现段：停 worker 前后比 `stat -c '%Y %s'` 与 sha256 —— `.data/tokensList.json` **不被重写**（不靠「应该不会写」的推断）                                                                                                                                                                                                                                                                                        |
| **段数防腐测试**                                      | `tooling/scripts/src/ci/__tests__/prepush.test.ts`：段数非 0、id 无重复、整表顺序稳定、每段 argv 都落得到真实脚本、每段都写了「凭什么」                                                                                                                                                                                                                                                                                                                        |
| **D13①** 删死库 `libs/delay`                          | 目录已不存在，tsconfig paths / nest projects / swcrc / `tsconfig.app.json` 的 include / ESLint 分层名单等注册面一并清；留着的唯一效果是让人以为有个延迟能力可用 —— `41be94ab`                                                                                                                                                                                                                                                                                  |
| **D13②** `libs/context` 并入 `libs/als`               | `libs/context` 已删除，`rg '@walnut-server/context' apps/server` 只剩别名残留。**搬的是模块边界，两套 `AsyncLocalStorage` 实例刻意不合并** —— 合并实例会让 winston 读不到 `requestId` —— `add9481b`                                                                                                                                                                                                                                                            |
| **`batch15-a`** 一段超时不再杀并发兄弟段              | 超时分支改调 `killChildTree(child)`（只收本条 gate 的子树），不再是无参的 `killActiveChild()`；兄弟段被连带判死的假红消失 —— `17450ef5`                                                                                                                                                                                                                                                                                                                        |
| **`batch15-b`** 门禁预算按段区分                      | `tooling/scripts/src/ci/prepush.ts` 里 `PrepushGate.budgetMs` 优先、缺省回落 `GATE_BUDGET_MS`（600s），`SLOW_GATE_BUDGET_MS` 给 lint / test 两段；`PREPUSH_BUDGET_MS` 仍是全表一处的覆盖入口 —— `17450ef5` · `5dbdb4e8`                                                                                                                                                                                                                                        |
| **D14** 剩余注册面守卫                                | `apps/server/apps/api/test/architecture/lib-registration.drift.spec.ts` 以磁盘（`libs/` 下含 `src/index.ts` 的目录）为基准对账两个按 lib 登记的注册面（tsconfig `paths`、`eslint.config.ts` 分层名单 + `layer(...)` 接线）；折叠后的输入面（nest `filenames` 的 `libs` 通配、三份 app tsconfig 的 `libs` 通配）只做结构断言 —— `add9481b`（2026-11-29 收缩，ADR 0032）                                                                                         |
| **A4** 孤儿模块守卫                                   | `apps/server/apps/api/test/architecture/orphan-module.drift.spec.ts`：扫 `@Module` 类再找 `imports` 命中，零引用即红 —— `add9481b`                                                                                                                                                                                                                                                                                                                             |
| **C1** admin 请求体 `as` → `satisfies`                | `apps/admin/src/api/system/device.ts` 已换成 `satisfies`；真根因不是断言而是 **`Initial` 类型取了实体面**，改取 wire 面 `components['schemas']['SysDeviceDTOInitialRequest']` 后两处松动各按真因修（`getMemoryGB(): number`、`deviceInfo.type` 可选就不发）—— `b382a580`                                                                                                                                                                                       |
| **C3** `concurrency` G6 偶发                          | 两条都关：测试侧种子改显式提交事务（`e2dc612d`），库侧是**真 bug** —— `apps/server/libs/db/src/tx.interceptor.ts` 的 catch 只 release 不 rollback，毒连接带着未提交事务回池（`c7f7e11f`）；负对照在真实 PG 上读到 `expected 'idle in transaction' to be 'idle'`                                                                                                                                                                                                |
| **`--skip-gates` 的记账**                             | 发版电池的「真跑通过」改成只数传入的 Set：显式跳过与子进程退 3 都单列「跳过（未验证）」并减 `ranCount` —— `5dbdb4e8`                                                                                                                                                                                                                                                                                                                                           |
| **`T2`** 契约可选性（生成器开关）                     | 判据落在**生成器**、不在前端类型：`packages/generated/api-types/package.json` 的 `generate` 带 `--default-non-nullable=false`，生成物的可选性才与 `apps/server/openapi.json` 的 `required` 一一对应（478 个属性从必填回到可选）；`SystemLocale` 补 `& { id: string, groupKey: string }`，C1 的 `Omit` shim 删除、`Initial` 直接取生成面 —— `ed69cb95`                                                                                                          |
| **`T3`** 事务惯用法收敛                               | DB 配对角逐收敛到 `withQueryRunnerTransaction`（`apps/server/libs/db/src/tx.runner.ts`）；收敛途中修掉 `otp` / `gitee` / `github` 三处既有缺陷：RLS 设置在 `try` 之外 ⇒ 设置本身抛错时既不 rollback 也不 release —— `1d484487`                                                                                                                                                                                                                                 |
| **`T4`** `verifyHash` 删除 + `libs/crypto` 首份单测   | 死方法删除；`apps/server/libs/crypto/src/__tests__/crypto.service.spec.ts` 是这一面的第一份单测 —— `8f409b13`                                                                                                                                                                                                                                                                                                                                                  |
| **`Q3`** `DEVICE_ID_ENCRYPTION_KEY` 退役              | 判据是**全仓 0 消费者**（`rg DEVICE_ID_ENCRYPTION_KEY` 只剩文档）；env 模板 / dotenvx 密文 / 配置骨架 / 类型声明一并清 ⇒「部署后不许改的密钥」清单少一条（清单本身以 `apps/server/AGENTS.md` 那一节为判据，别在这里抄数）—— `d3cd2b5c`                                                                                                                                                                                                                         |
| **根目录 `reports/` 删除**                            | 结论并入文档站后整目录删除（`21c3b098`），指向它的死引用同批清掉（workflow / Dockerfile / 迁移注释 / drift spec 注释等，`52602682`）。判据：`git ls-files` 里已无根级 `reports` 下的任何文件                                                                                                                                                                                                                                                                   |
| **guard 测试覆盖**                                    | 单测补齐 device / mfa / ip / security / throttler，接口补齐 sign / jwt / device / cap / 全局限流桶 / user-mfa / user-lock。真正的产物只有一条判据：**下列语义在补测之前没有任何用例** —— `40111`、滑动续期、Sign `40113`、B5 旧 64hex 形态、全局限流桶、Optional + 坏 AT 降级 —— `4e54806e` · `f28fe062` · `68d18f45` · `582f32e9`                                                                                                                             |
| **设备缓存的 purge 分叉（真 bug）**                   | 90 天留存只删行、不失效 `SYSTEM:DEVICE:<deviceId>`，而该缓存**没有 TTL** ⇒ 被删的设备仍被放行，留存形同虚设。修法是提交后逐键失效 + 失败逐键记 error（`apps/server/libs/system/src/device/repo/device.pg.purge.service.ts:99-107`），负对照 `apps/server/apps/api/test/integration/device/device.purge.cache.int-spec.ts` —— `37d162db`                                                                                                                        |
| **Sign 坏签名崩成 `50000`（真 bug）**                 | cookie-parser 对坏签名返回 `false`（不是 `null`），旧代码把它当有值 ⇒ `createHash('sha256').update(false)` 抛 `ERR_INVALID_ARG_TYPE` ⇒ `HTTP 200 + code 50000`。现在视同缺失走重签自愈，「签名合法但值不符」仍是 `40112` —— `582f32e9`                                                                                                                                                                                                                         |
| **store 工厂退役**                                    | `createWalnutStore` 已删除，`@walnut/client` 不再声明 `pinia`；admin 的 store 维持 `defineStore` + inside / outside 手写访问器（判据：`createWalnutStore` 在源码面零引用 —— `*.ts` / `*.tsx` / `*.vue` / `*.json` / `*.yaml`，排除 `*.md` 与 CHANGELOG）—— `f1857904`                                                                                                                                                                                          |
| **UI 分层：PhoneNumberInput 迁包**                    | B3 按「先解耦 `CountryCallingSelect` 再一起迁」落地：`packages/platform-web/ui/composite/src/components/CountryCallingSelect/index.vue` 的 geo store 读取改 `defaultCountry` prop；`packages/platform-web/ui/plugin/src/components/PhoneNumberInput/index.vue` 直接消费 `libphonenumber-js`（optional peer）。判据：`apps/admin/src/components/Extra/` 下已无 `PhoneNumberInput` 目录                                                                          |
| **UI 分层：CountryCallingSelect 隐式 resolver**       | 迁包后组件内 `<WSelect>` 由 `packages/platform-web/ui/composite/src/components/CountryCallingSelect/index.vue` 顶部的 `import WSelect from '../Select/index.vue'` 显式解析；admin 侧同名目录已删除，构建期 resolver 不再是该组件的依赖                                                                                                                                                                                                                         |
| **UI 分层：Select 的 naive 私有类型路径**             | 5 个文件改公开类型：`Select/index.vue` 的 `RenderOption` → `NonNullable<SelectProps['renderOption']>`，`TransitionSelect` / `ApiSelect` / `CountryCallingSelect` 的 `SelectMixedOption` → `NonNullable<SelectProps['options']>[number]`，`Scrollbar/types.ts` 的 `ScrollTo` → `ScrollbarInst['scrollTo']`；双向 tsc 赋值验证等价（naive-ui 2.45.3）。判据：`rg 'naive-ui/(es\|lib)/_' packages/platform-web/ui` 只剩 VerifyCode 的 `useFormItem` —— `b9dcb439` |
| **UI 分层：TransitionSelect 类型债**                  | `apps/admin/src/components/UI/Form/src/types.ts` 的 `'Extra:TransitionSelect'` 从 `ICompExtraTransitionProps` 改标 `ICompUISelectProps`；只影响 schema 类型提示、不影响运行。admin `types:check` 与 build 后 `types/generated/components.d.ts` 零 diff —— `138cb767`                                                                                                                                                                                           |
| **UI 分层：TreeSelect 命名清理**                      | `TreeSelect/index.vue` 的 `name: 'Name'` 改 `WCompUITreeSelect`，`nTreeSelctRef` 全部改 `nTreeSelectRef`（含 `useTemplateRef` 泛型与模板 `ref` 字符串），删 `types.ts` 里盲拷的 `// TODO 000`；resolver / componentMap / components.d.ts 按路径匹配、不受影响（admin build 后 d.ts 零 diff 为证）—— `566b680e`                                                                                                                                                 |
| **UI 分层：CodeMirror 默认语言词条**                  | 默认 `phrasesLoader` 改为包内 `CodeMirror/langs/zh-CN.ts` 的动态 import（非 `zh_CN` 仍返回 `undefined`）；宿主 `apps/admin/public/vendor/codeMirror/langs/zh-CN.js` 与 plugin 的 `src/env.d.ts`（`import.meta.glob` 最小声明）删除，包级 `phrases.test.ts` 覆盖两条分支。判据：admin build 产物 `dist/static/js/zh-CN-*.js` 含「控制字符 / 查找」—— `fa048238`                                                                                                 |
| **UI 分层：LocationPicker 标题死 key**                | `LocationPicker/index.vue` 的 `comp.location.title` 改 `app.base.location`（seed `sys_locale.json` 中英双语齐备：所在位置 / `Location`），`useUiT()` 第三参带英文 fallback；宿主语言包缺 key 时不再渲染原始 key —— `79558a22`                                                                                                                                                                                                                                  |

## 已知实现契约与风险面

> 这一节**不是待办**。它写的是「已经这么实现了 / 改它之前先读完这一条」。每条形制统一：
> **现在是什么样**（判据落到路径）、**别乱动什么**、**要动先定什么**。
> 留下的理由：这一节里每一条都被人当成过「显然安全的小改动」，而它们的错法都是**静默**的。

### 设备 `active` 没有消费者（也暂时不该有）

- **现状**：`sys_device.active` 只出现在两处 —— 写缓存时带进 `SYSTEM:DEVICE:<deviceId>`
  （`apps/server/libs/cache/src/service/device.cache.ts`），以及留存清理按 `active=false AND updated_at<90d` 选行。
  **拒绝链里没有它**：`DeviceGuard` 只在 `banned` / `locked` 时抛（`apps/server/libs/guards/src/guards/device.guard.ts:150-158`），
  所以 `markDeviceStale` 置 `false` 挡不住任何请求。
- **别直接改成拒绝**：那会把设备推进 `40605` 自愈链（`apps/admin/src/utils/axios/interceptors/response/device.ts`
  → 重走 `POST /system/device/initial`），而 `initial` 带 `@WalnutAdminGuardDeviceFree()`、upsert 写集里**无条件**
  带 `active: true`（`apps/server/libs/system/src/device/device.service.ts:152`）⇒ 刚标记的退役会被下一次请求**静默复活**，
  `$set` 语义还会顺带覆盖 `deviceName` / `ipHistory` / `locationHistory`。
  两层风险都要写清：①对设备是**假退役** —— 标记被下一跳自愈抹掉；②对留存策略是**锚点自毁** ——
  `active` 永远回不到 `false` ⇒ purge 的 `active=false AND updated_at<90d` 永远选不中它。
  坏法不是死循环（客户端有 `_deviceResetRetried`、每个请求只自愈一次），而是「**每台被退役的设备都被复活**」—— 比报错更难发现。
- **要动先定**：`active=false` 是**退役**（那就该删行或改标 `banned`，留存判据跟着换成「行不存在」），
  还是**临时挂起**（那要另立列 + 明确的解冻入口）。语义未定之前，`active` 保持「只被写、不被读」。已编号 `C6`，见「未裁决」。

### `X-Forwarded-For` 能换限流桶（部署契约，不是代码缺陷）

- **现状**：限流 tracker 是 `req.realIp`（`apps/server/libs/guards/src/guards/throttler.guard.ts:34-36`），
  而 `realIp` 来自 `@supercharge/request-ip` —— **header 优先、不校验跳数、不看 `trust proxy`**
  （`apps/server/apps/api/src/middleware/src/ip.middleware.ts`）。客户端自带一个 `X-Forwarded-For` 就能换一个桶。
- **封死在部署侧**：`deploy/nginx/conf.d/api.conf` 与 `deploy/nginx/conf.d/frontend.conf` 都用 **`$remote_addr` 覆写**
  这两个头（不是 `$proxy_add_x_forwarded_for`）。改成追加式、或让 API 端口直连暴露，
  **限流 / IP 黑名单 / 风控会被一个请求头整体绕过** —— 这是部署契约，不是可以在应用层补的洞。
- **现状已被用例钉住**：换 `X-Forwarded-For` 得新桶、同 IP 递减
  （`apps/server/apps/api/test/api/platform/throttle-global.api-spec.ts`）。改这条契约要先改那份用例，别让它悄悄失效。

### `lock_cross_device` 的默认值是 `true`

- **现状**：列默认值写在迁移里（`apps/server/apps/api/migrations/1792922206018-InitSchema.ts:441`）。
  为 `true` 时，锁一台设备 = **锁该用户所有设备**：共享层刷全部设备行
  （`apps/server/libs/identity/src/user_lock/shared/user_lock.shared.service.ts`），守卫写的是全局键
  `SECURITY:LOCK:<userId>:global`，且 `checkIsLocked` 先读它、优先级高于单设备键
  （`apps/server/libs/cache/src/service/cache.lock.ts`）。
- **判据**：想要「锁一台设备只锁那一台」，必须显式把该用户的 `lock_cross_device` 关掉 —— **默认值不是按设备锁**。

### RT 轮换不使旧 AT 失效

- **现状**：refresh 复用同一个 `sessionId`，只作废旧 **RT 行**（旧 jti 再用即 `40102`），
  会话键不动 ⇒ 旧 AT 在过期前仍然可用（`apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:276-303`，
  新 AT 的 `sid` 仍是同一个 `sessionId`，见同文件 :488）。
- **判据**：如果哪天改成「轮换即作废旧 AT」，`apps/server/apps/api/test/api/auth/jwt-guard.api-spec.ts` 会先红 ——
  那份用例是这条语义的机械守卫，别只改实现。

### device 缓存没有 TTL

- **现状**：`setSysDeviceCache` 只传缓存类型、不传 `ttl`（`apps/server/libs/cache/src/service/device.cache.ts`），
  而 `AppTechCacheService.set` 的 `ttl` 缺省 0 = 不过期（`apps/server/libs/cache/src/cache.service.ts:150-166`，
  日志里就是 `No Expiration`）⇒ `SYSTEM:DEVICE:<deviceId>` 的失效**完全依赖写路径主动删**。
- **本轮补了一半**：purge 现在在**提交后**逐键失效（见上面「设备缓存的 purge 分叉」）；为什么不在事务内删，
  理由写在 `apps/server/libs/system/src/device/repo/device.pg.purge.service.ts:99-107` —— 提交前删会被并发的 guard 请求回源灌回「放行」。
- **建议补 TTL 兜底**：TTL 由「可容忍的缓存↔DB 分叉时长」决定（起手 30–60min + ±10% 抖动，判据不写死数字），
  但**写路径失效必须保留** —— 只要还有一条绕过应用的写路径，no-TTL 就等于把「漏失效」升级成「永久放行」。已登记进 P3。

### Sign 的坏签名不再崩成 `50000`

- **现状**：`SIGN_TICKET` 签名不合法时 cookie-parser 返回 `false`（不是 `null`），旧代码把它当有值送去
  `createHash('sha256').update(false)` ⇒ `ERR_INVALID_ARG_TYPE` ⇒ `HTTP 200 + code 50000`。
  现在**视同缺失**、重签自愈（`apps/server/libs/guards/src/guards/sign.guard.ts`）—— `582f32e9`。
- **判据**：**「签名合法但值不符」仍然是 `40112`**，两者不能混。改 Sign 之前先看
  `apps/server/apps/api/test/api/security/sign-guard.api-spec.ts` 里那组正反对偶用例。

### 契约生成：`defaultNonNullable` 是关掉的

- **现状**：`packages/generated/api-types/package.json` 的 `generate` 带 `--default-non-nullable=false`。
  开着它时，openapi-typescript 会把**带 `default` 的字段抬成必填**（哪怕后端 DTO 上是可选的），
  前端于是被迫传后端没要求的字段，再靠 `Omit` / `as` 把它「修」回去 —— 失真两头都看不清。
- **判据（照它查）**：以后凡是遇到「**前端被迫传一个后端可选字段**」，先查这个开关、再看生成物的可选性是否与
  `apps/server/openapi.json` 的 `required` 一一对应，**别先动前端类型**。`ed69cb95` 那次纠正了 478 个属性的偏差。

### Windows 本机 Node 原生崩溃（`0xC0000005`，24.15+ 的回归带）

- **现象**：本机 Node 进程偶发以访问冲突退出 —— **没有输出、没有 JS 栈**（等价于「这一步没跑」），
  重跑即过，Linux CI 零复现。实测暴露面只有两处：ESLint 大批量（`turbo lint`、lint-staged 的成批
  `eslint --fix`）与 legacy 构建的 rolldown transforming 阶段（`VITE_BUILD_LEGACY`，已按守卫默认关闭，
  理由写在 `tooling/vite-config/src/plugins/index.ts` 的注释里）。
- **根因定性**：Node 24.15+ 的 Windows 回归，**不是本仓改配置能解决的**。上游证据：`nodejs/node#62991`
  （v24.15.0 起、v24.14.1 零复现）、`#65756`（v24.19.0，子进程在全部用例通过之后崩）、`#67133`
  （与本机同 OS build，仍 open）；`dotnet/aspnetcore#67402` 同症状，最终把 CI 钉回 24.14.1。
  ESLint 的 `--concurrency` 走 worker_threads，是**暴露面**不是成因；本机 24.21.0 落在回归带内。
  本仓自己量过并**排除**的成因（提交内存水位 / worker 数 / 堆上限 / turbo 包装）见
  `plans/tooling-restructure-plan.md` 第 14 节。
- **已落地缓解**：prepush 对 turbo 重道段（`lint` / `types` / `test`）命中崩溃特征时**自动重试一次**
  （`8e5b5f82`，19 个新用例含真子进程；判据与完整上游清单在 `tooling/scripts/src/ci/prepush.ts` 的
  `isNativeCrashFailure` 注释）。**lint-staged 中途崩溃不在覆盖内** —— 崩后手动 `pnpm lint:fix` 一次即可。
- **2026-11-28 的决定（所有者拍板）：维持 Node 24.21.0 + 重试兜底**，不钉版本、不盲升。
  `engines` 的 `>=24.15.0` 与 lint 的 `--concurrency=4` 都跟着不动 —— 后者的判据在
  `monorepo/package-scripts.md`，那里把成因推断为内存压力；**以上游定性为准**（固定 4 仍作为降暴露面保留，
  但它不是根因结论）。
- **解除条件**：Node 上游发布含修复的版本、且有连续稳定证据 ⇒ 评估升级；或改钉 24.14.1
  （低于 `engines` 线，需跨包决策）。
- **别把重跑读成通过**：崩过的段在 prepush 结果行标 `[崩溃后重试]`、成功汇总单列 —— 那是「机器不稳」的信号，
  不是「检查通过」的同义词。

## 剩余待办

### P2 — 维护性 / 体验改善

| 事项                     | 成本  | 判据与证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **TS 7 / tsgo 迁移准备** | **M** | ✅ **已由 [ADR 0031](../adr/0031-rust-toolchain-migration.md) 执行（2026-11-28）**：`typescript` 包面换成 TNB（classic 6.0.3 外壳 + 进程内 tsgo 7.0.2 引擎），检查侧 12 个包走 `tsrs`、admin/docs 走 `vue-tsc`；`baseUrl` 已清、`ignoreDeprecations: "6.0"` 仍在（裸装 `typescript@7` 仍是红线，见 Ledger D01）。**剩余小项已于 2026-11-30 解除**（[ADR 0033](../adr/0033-server-esm-migration.md)）：`apps/server/tsconfig.json` 此前未显式声明 `moduleResolution`（`module: commonjs` 使其落到默认 `node10`），ESM 翻转后已显式 `module: esnext` + `moduleResolution: bundler` |

> 已完成但仍需记住口径的两条：**API 路由迁移收尾**（U2 批）47 个 controller 前缀全部改用 contract 常量，
> parity 门禁即 `pnpm walnut contract:routes`（`tooling/scripts/src/ci/contract-routes.ts`，2026-12-01 C12 迁入，
> 原名为 server 侧 `route-catalog.drift.spec`）；**server 方法级路径仍是相对字面量**（Nest 的方法路径相对前缀，
> 换成绝对常量会改变路由），由 openapi 零 diff 兜底。

### P3 — 远期 / 条件触发

| 事项                                         | 成本            | 判据与证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **后端验证策略（落地）**                     | **L**           | 方向不变、前提已变：NestJS 12 已官方支持 Standard Schema（`@Body({ schema })` + `StandardSchemaValidationPipe`，同一 schema 还能驱动 OpenAPI），class-validator 仍完全支持、无移除计划。真正的缺口不在「换校验器」，而在**持久化读回 / 队列 / SSE** 三处边界校验 —— 补不上这三处，这次迁移就不值得做（详见 [ADRs 0016](../adr/0016-validation-strategy.md) 与 [zod 评估](../adr/zod-evaluation.md) 末尾的 2026-11-04 订正）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **E2E 收尾（Phase 2/3）**                    | **L**           | **Phase 1 / 2 已落地，Phase 3 进行中**：`apps/e2e` 是独立 workspace 包，Playwright 跑真实浏览器 × dist-stage 后端进程 × 独立 PG/Redis 栈（5433 / 6380，库 `walnut_e2e`），已有冒烟（UI 登录 / 首页 / 用户 CRUD）、设备 ID 全生命周期（签发 / 40605 自愈 / 滑动续期 / 封禁锁定 / 新设备 CAP）、risk 矩阵 U11–U16、40119 敏感操作重放、锁屏闭环（L1/L2）、R4 的菜单 / 角色 / 设置模块 spec、auth 面矩阵（MFA / 会话 / 登出）与 1 个 mobile 布局用例，以及扩面批次的 **pages 页面可达链（E4）与 journey J1–J10（E5'：socket 强踢 / WebAuthn / 权限 / 角色 / 回收站 / MFA 强制绑定 TOTP）**。**剩余部分见 [E2E 沙盒测试计划](../plans/e2e-sandbox-plan.md)**：Phase 3 的 i18n / 操作日志模块 spec 与 worker 账号池；部署后 smoke 按所有者决定挂起（无主机 / 域名 / 证书）。基础设施与稳定性优化（基线封板 / CI nightly / Redis 对账 / 选择器与等待预算 / stack profile）见 [E2E 优化计划](../plans/e2e-optimization-plan.md)。判据：新增跨端链路时先问「它能不能在这一层被测」，能就别只补接口测试 |
| **按新命名补写组件文档**                     | **L**           | 正典是 `content/frontend/component/index.md` 规划的那套（kebab-case + 六个目录）。现状：规划里的页面一篇未写，旧树 42 篇仍在 sidebar 里可达（写完之前先留着，否则组件文档就没入口了）。完成标志：新页存在 → 旧树删除 → sidebar 改指 → `index.md` 的纯文本改回链接（要过 `build:docs` 死链校验）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **两处业务代码的安全观察**（只登记不动手）   | **S**           | ① `apps/admin/src/utils/window/open.ts` 的 `openOAuthWindow` 调 `window.open` 没带 `noopener`；**但「照抄加上」是错的** —— 调用点在 `views/auth/src/shared/other.vue` 接住了返回值并靠它 `close()` 关窗，而带 `noopener` 时 `window.open` 返回 `null`（静默失效）。好在该流程的结果走 SSE，不依赖 `window.opener`。② 开 `no-dangerous-html` 类规则会立刻命中 4 个 `v-html`（`components/Global/AI/**`）与 2 处 `innerHTML = ''`（清空、非注入）—— 按「一排开始误报的门禁等于没有门禁」，现在不该开                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **`@walnut/i18n` / `@walnut/security` 新包** | **L**           | 目录都未创建。**真正的前置是前端组合根**：不先做显式 `createWalnutApp(options)`，这两个包落不了地（seam 形态也未定，见「未裁决」）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Phase 4 组件自动注册迁移**                 | **M**           | `unplugin-auto-import` 已移除（[ADR 0020](../adr/0020-remove-unplugin-auto-import.md)），但 `unplugin-vue-components` 还在 —— 它**没有类型安全网**（`strictTemplates` 未开，组件名写错 `vue-tsc` 不报）。要摘得靠 codemod + 运行时冒烟；component resolver 只扫 admin 自己的组件树                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **`Global/AI` 的评审缺陷**                   | **M**           | 仍然成立的：读 localStorage 全是 `as` 无字段级校验、面向用户文案硬编码中文无 i18n、`.pill` 写死浅色导致暗色发白、parser 对 AI 输出无字段守卫、兜底分支缺日志。已失效的**别再修**（`useFloatingDock` 已有卸载清理、`Thinking/TextShimmer` 早已内联 props、B2/B5 引用的 composable 已随业务层删除）。引用那份 REVIEW 前先看条目里的更正                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **基建注释里的历史账**                       | **S**（增量做） | 判据（照它做，别自由发挥）：① 注释里写**规则**、不写叙事；② 判据细节指向文档站；③ **不写会腐烂的计数**；④ 每批自证「`git diff` 里非注释改动为 0」。不单开批次，顺手做                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **env 模板里三个 `VITE_*` 是空串**           | **S**           | `VITE_GA_ID` / `VITE_GOOGLE_CLIENT_ID` / `VITE_SERVER_STATIC_PUBLIC_KEY` 的明文就是 `''`，`pnpm setup-env` 恢复不出真值。GA 与 Google 都有消费点自己的守卫，**`VITE_SERVER_STATIC_PUBLIC_KEY` 没人兜**（登录时与服务端下发的值比对，空串大概率判不匹配，未实测）。要决定：模板是否带一组可用 dev 值，还是把「空值 ⇒ 该功能关闭」定成所有消费点的统一约定                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **`list` 的旧 `query` 兼容路径退役**         | **S**           | `apps/server/libs/repository/src/pg-list.builder.ts` 的 `IListRequestParams.query` / `legacyConditionFromValue()` 及其 `raw` 分支。HTTP 层早已不收这个槽位（DTO 无该字段，顶层白名单直接 40099），今天只剩「库内 / 库外直接构造入参」的兜底，语义是**丢弃 + warn**。删除判据两条全满足：① 静态 0 调用点；② 运行面连续 30 天无触达（这条路径解释成功时**完全静默**，要按它判得先补触达计数）。现在不删：删它零收益，留着有回滚价值                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **设备缓存的 TTL 兜底自愈**                  | **S**           | `SYSTEM:DEVICE:<deviceId>` 现在**无 TTL**（`setSysDeviceCache` 不传 `ttl` ⇒ `No Expiration`），写路径漏一次失效就等于永久放行（本轮 purge 那条真 bug 就是这么来的）。TTL 由「可容忍的缓存↔DB 分叉时长」决定（起手 30–60min + ±10% 抖动），**必须与写路径失效并存** —— 只要还有一条绕过应用的写路径，no-TTL 会把「漏失效」升级成「永久放行」。背景见「已知实现契约与风险面」的 device 缓存一条                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### UI 分层遗留（2026-12-02）

> 2026-12-02 UI 分层专项（P0–P5）与 2026-12-03 B 批收尾后留下的条目。已关闭项按上面的
> 「已彻底关闭」口径只留证据：PhoneNumberInput 迁包、CountryCallingSelect 的隐式 resolver、
> CodeMirror 默认词条、`comp.location.title` 死 key、Select 私有类型路径、TransitionSelect
> 类型债、TreeSelect 命名清理（2026-12-03 A 批）。
> 下表保留 IconPicker 阻断项、包级 test runner 缺口、DemoCard 归属、`valueSeparator` 迁
> Form codec 的触发项，以及 2026-12-03 复核新增的观察（`comp.alioss.initFailed` 死 key、
> 包内仅剩 VerifyCode 的私有路径、admin 侧的私有路径清单、TextScroll 垂直滚动首项缺失疑点）。

| 事项                                                           | 成本  | 判据 / 解冻条件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **IconPicker 的迁包阻断**                                      | **S** | 阻断清单（2026-12-03 复核）：① `virtual:icon/list` + `virtual:icon/set` 两个宿主构建期虚拟模块；② 4 处模板 `$t`（`index.vue:160` / `:193` / `:206` / `:265`）；③ `useFormItem` 走 naive 私有路径 `naive-ui/es/_mixins`（无公开替代）；④ 6 个 `n-*` 标签依赖宿主 NaiveUiResolver（`n-spin` / `n-input` / `n-tabs` / `n-tab-pane` / `n-empty` / `n-pagination`）。**static generation 不可行**：`virtual:icon/*` 的内容由宿主 `IconifyPlugin` 在构建期按 `sets` / `treeshake` / `scanPaths` 动态生成 —— 同一份包源码换到第二个宿主就是另一份图标清单，包内静态快照只能覆盖 admin 当前配置，会给出错误或过量的图标。**解冻条件**：宿主提供不依赖 `virtual:*` 的图标清单契约（loader prop / 座位），或 `virtual:icon/*` 改为可注入的清单；在此之前留 `apps/admin/src/components/Extra/IconPicker/`。 |
| **包级 test runner（plugin 已补，其余三包未补）**              | **S** | 现状：`@walnut/ui-plugin` 已有 `test` 任务 + `vitest.config.ts`（node 环境，走 `@walnut/vitest-config` 默认预设）+ `phrases.test.ts`（2 个用例：zh_CN 返回内置词条、非 zh_CN 返回 `undefined`，`fa048238`）。`@walnut/ui` / `@walnut/ui-composite` / `@walnut/ui-motion` 仍无 `test` 任务（0 测试）。**解冻条件不变**：包内出现新的纯函数 / 派生逻辑（如 `useCountdown`、`transitionNames` 的再加工），或第二个消费方需要自动化回归；届时按 plugin 的写法补 `@walnut/vitest-config` + `vitest`（纯函数用 node 环境，不需要 jsdom / Vue 插件）。                                                                                                                                                                                                                                                  |
| **DemoCard 是 demo-only 组件却住在 composite（低优先级观察）** | **S** | 现状：`rg -l DemoCard apps/admin/src` 命中 61 个文件，**全部在 `views/demo/**`**；生产代码 0 消费。`packages/platform-web/ui/composite/src/components/DemoCard/` 的组合轴是 `WCard`（`header-preset="collapse"`）+ `WTitle`，落 composite 的直接原因是组合了 composite 的 `Card`（矩阵禁止 base → composite），不是它本身有复用契约。源码直消费可树摇、无运行时危害；**若将来发布 npm 包**再评估移回 admin 的 demo 面（现在不动：收益只是少一个 demo-only 入口，低于移动的 churn）。                                                                                                                                                                                                                                                                                                             |
| **`valueSeparator` 迁 Form codec（ADR-0038 的口径收口）**      | **M** | 现状：生产 schema **0 处显式设置**（`views/system/user/index.vue` 的 RoleSelect schema 未传；`RoleSelect` 只把 `valueSeparator` 原样透传给 ApiSelect）；demo **2 处**（`views/demo/form/baseForm.vue:188` / `:273`）；此外 `ApiSelect/index.vue:166` 自己还有一条按 `valueSeparator` split 的路径，与 `@walnut/hoc/valueCodec` 的 codec 并存。它描述的是**表单模型的序列化形态**（字符串 ⇄ 数组），不是控件能力 —— 只有 schema / Form 知道某个字段的模型是 `'1,2'` 还是 `['1','2']`。**解冻条件**：Form 侧出现第二个需要分隔符的字段族，或要把 `valueSeparator` 从三个组件的公开 props 移除时。**修法**：Form 的 schema componentProp 收 `valueSeparator`，在 `useForm` 的 model 读写层做 codec，组件只留 `valueType`。                                                                          |
| **`comp.alioss.initFailed` 死 key（观察）**                    | **S** | `OSSUpload/index.vue:163` 的初始化失败提示用 `t('comp.alioss.initFailed', undefined, 'Failed to initialize file upload')`，seed 的 `sys_locale.json` 没有该 key（只有 `comp.alioss.upload` / `uploading` / `choose`）；因为传了英文 fallback，界面**不会渲染原始 key**。**修法**：补 seed 条目（并按 seed 流程重播测试库），或改用已有的 `comp.alioss.*` key；未修之前不要当成渲染回归。                                                                                                                                                                                                                                                                                                                                                                                                         |
| **包内 naive 私有深路径仅剩 VerifyCode（升级检查项）**         | **S** | A1 批把 Select / Scrollbar / ApiSelect / TransitionSelect / CountryCallingSelect 的类型改走公开类型（`b9dcb439`）。判据：`rg 'naive-ui/(es\|lib)/_' packages/platform-web/ui` 只剩 `VerifyCode/index.vue:6` 的 `useFormItem` —— naive 没有公开替代，暂留。升级 naive 时把它当检查项：症状是 `vue-tsc` 报模块 / 导出不存在（**类型检查先红**，不会静默退回）。                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **admin 侧 naive 私有深路径（升级时按类型红排查）**            | **S** | 判据：`rg -l "from 'naive-ui/(es\|lib)/" apps/admin/src` 当前 12 个文件（IconPicker、Form / Table / Tree 的类型与工具、demo 等）。它们不在包边界内，升级 naive 时同样会以类型红暴露；处置是按 `vue-tsc` 报错逐个排查，**不为消掉而提前改私有类型**（多数是 naive 未公开的内部接口，改了反而锁死升级路径）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

| **TextScroll 垂直滚动首项缺失疑点（观察）** | **S** | `packages/platform-web/ui/motion/src/components/TextScroll/src/Vertical.vue:33` 有一行 `// TODO first item missing`。**生产消费面**是 tab 标题滚动（`apps/admin/src/layout/default/TheTab/src/components/tabsItem.vue:146`；当前传单条文本、走默认 horizontal，vertical 分支只在 demo 触达，见 `apps/admin/src/views/demo/Extra/TextScroll.vue:35`）。**未复现 / 未定位**：不能判定是真实的丢首项还是注释已过期，仅登记、不排期。**验证方式**：在 UI 上让 tab 标题走 TextScroll 的 vertical 分支，观察垂直滚动时是否丢首项；复现后再定修法。 |

## 测试目录约定（2026-11-04 起，`9238dcc8`）

> 判据优先：写「什么该放哪」而不是写文件数 —— 数目会腐烂，落点规则不会。

- **单测与源码同目录**：`__tests__/` 放在被测文件旁边（如 `apps/server/libs/als/src/__tests__/`），
  不再有把单测与源码分居两棵树的集中目录。判据：找一个模块的源码就能在它旁边找到它的单测，
  反之亦然。
- **接口测试**：`apps/server/apps/api/test/api/<模块>/` —— 一级目录与 `apps/server/apps/api/src/modules/`
  的一级目录一一对应；**跨切面的放 `platform/`**，`helpers/` 只放不承载用例的夹具。
  判据：`test/api/` 的一级目录集合 = `src/modules/` 的一级目录集合 + `platform/` + `helpers/`，
  多出一个模块目录或少一个都算漂移。
- **集成测试**：`apps/server/apps/api/test/integration/<领域>/` —— 一级目录按**领域**（一次真实的跨模块
  协作，如 auth / device / tx）分，不按模块分。判据：新建领域协作才新建目录，单个模块的编排进 `test/api/`。
- **架构 drift spec**：`apps/server/apps/api/test/architecture/`（2026-11-24 起）。判据是**被测对象**：
  断言的是**整个 server 的结构** —— 模块装配图与扫描序、注册面完备性、路由目录、产物形状 ——
  而不是某个模块的行为；后者仍回它旁边的 `__tests__/`。它们读源码做静态对账（零装载），
  因此也不该进产品源码与生产产物：连工具一起住这里（`module-graph.ts` 只解析 import 图，
  没有 `@Module` 也不是运行期代码）。这批 spec 不在 `src/` 下，由 `vitest.config.ts` 的
  `include` 单独点名，漏收就会静默不跑。
- **e2e**：`apps/server/apps/api/test/e2e/`（vitest，`test:e2e` 脚本；装配真实 AppModule 直打
  Nest 实例，验的是服务端 HTTP 栈）。**全链路 E2E 不是这一层**：它在 `apps/e2e/tests/`
  （Playwright，`pnpm walnut e2e`）—— 真实浏览器 × 真实后端进程 × 独立 PG/Redis 栈，
  验跨端链路（设备身份、CAP、签名握手、风控）。判据：用例需要浏览器或需要「库被重建过」时才去
  `apps/e2e`，否则留在 server 的 vitest 里。

> 这次重整**只动位置、不动内容**（用例集合不变），所以「目录约定」不是新增纪律，而是把已经落地的
> 事实写下来 —— 新增用例按**被测对象**选目录，不按「上一批放哪」。

## 待触发 / 建议不做

| 项                                                                   | 为什么现在不做                                                                                                                                                | 什么情况下捞回来                                                                                                                                                                                                                           |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`D4` 的 P1**（两个包自建 CJS dist，恢复包边界）                    | 现状走 P2「不搬」：边界清晰今天已由 ESLint 六层 + 3 个 drift spec + madge 提供；P1 的代价是新增一条构建流水线 + `peerDeps(@nestjs/*)` + 28 库搬迁             | 出现**第二个 Node 产品线**（不是第二个进程 —— worker 与 api 共用同一份 AppModule 与构建产物，不构成跨包复用），或决定把后端能力对外发布。触发条件与实测结论见 `industry-research/backend-architecture-review/07-decisions.md` 的 D4 修订记 |
| **`turbo.json` 的 `platform-node` tag**                              | 留着当 P1 的落点：今天没有 subject（`packages/platform-node` 未建），那条规则永远空转 —— **属已知冗余，不是遗漏**                                             | 走 P1 建包那天它自动生效；现在删掉反而要在同一批里加回来                                                                                                                                                                                   |
| **`D18②`**（共享包的 barrel 从 knip `entry` 摘出，改「0 引用」脚本） | 处方**实测判为物理不可执行**：knip 会从 `package.json` 的 `exports` 把同一个 barrel 推回 `entry`，**摘了等于没摘** —— 判据与推理写在 `knip.config.ts:155-165` | 要查 barrel 自身的死导出只能另立「barrel 符号 0 引用」专用脚本（成本 M）。**要不要接受「改成不做」需拍板 —— 已编号为 `C5`**，见「未裁决」                                                                                                  |
| **`D20` / `D10` 的 `build/image/**` 旧拷贝**                         | 是**本地构建遗留**的 deploy 产物，**已被 gitignore**（判据：`git status --ignored -- build` 只显示 `!! build/image/`）⇒ 不进仓、不影响任何门禁                | 不需要捞回来：要清就重跑一次 `pnpm deploy` 让它自净（或直接删目录），别为它写清理脚本                                                                                                                                                      |
| **UUID v7 / dependency-cruiser / 第三个 platform-node 包**           | 已决定「不做 / 等触发」，留痕在 `07-decisions.md` 的「明确不做」一节                                                                                          | 条件写在同一节，别在这里重抄                                                                                                                                                                                                               |

## 搁置（等条件成熟）

> 🅿️ 这一节是「**已经决定先不做**，在等一个外部条件」—— 每行必须写清解冻条件，否则它就该回 P2/P3。

| 事项                                                                          | 搁置原因与解冻条件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm peers check` 红（+ `peerDependencyRules` 豁免机制随 pnpm 12 迁移消失）  | **2026-09-23 的决定：先不动**，因为马上要做全量 deps 升级，5 组 unmet peer 的结论可能变。它**不在任何门禁里**，不影响 CI 与钩子。**解冻**：全量升级后重跑，看还剩几组再决定 (a) 恢复等价白名单并接门禁 还是 (b) 正式记录「红是预期」。⚠️ 单独升 turbo 那次重跑**仍是同样 5 组**，别指望顺手清掉                                                                                                                                                                                                                                                          |
| tag 发布链路端到端验证                                                        | **2026-09-23 的决定：首次发版不着急**。未验证的是镜像构建 → 推 TCR → 自动部署 → post-verify（本机无 Docker，只能等真跑一次 tag）。**解冻**：准备发第一个版本时；清单见 [CI/CD 与容器构建](./ci-cd)                                                                                                                                                                                                                                                                                                                                                       |
| GitHub Environments                                                           | 已核实 deploy 作业**未**使用原生 `environment:`（只有作业级 `env:` + `workflow_call`/`workflow_dispatch` 的 `environment` 输入 + `concurrency`）。**解冻**：stage 服务器到位后再评估                                                                                                                                                                                                                                                                                                                                                                     |
| 锚点（`#fragment`）校验                                                       | **2026-09-23 实测后搁置**：VitePress 只查「目标页存在」，**不查 fragment**；能补的现成工具只有 `lychee`。当时全站带锚点的站内链接**实测 8 条**，为一个二进制 + 一个 CI 步骤换 8 条链接的校验，ROI 说不通。**解冻**：① 带锚点的站内链接涨到几十条；② 出现一次锚点静默失效的真实事故（读者点不到，构建照样绿）。📌 已经付过一次代价：那次手工核对当场查到 1 条坏的，且执行记录里「页内锚点全部可解析」那句从写下那天起就是错的 —— 这一面没有任何东西在替我们看着。另半条（prose 里几百处反引号仓库路径）**已经不做**，由 `pnpm walnut lint:docs-refs` 覆盖 |
| knip                                                                          | **2026-11-28 已收口为 `exit 0`**（此前按 2026-09-23 的「有意维持红」运行）。分类判据与配置理由写在 `knip.config.ts` 顶部：模板公共 API 按入口导出处理、不报；命令行入口 / barrel / `build/generate` 用 `entry` 显式点名；真死代码与无用依赖已清。**仍不进硬门禁**：接门禁前需把 `ignoreIssues` 与 `ignoreDependencies` 的短名单当定期复审的白名单                                                                                                                                                                                                        |
| 国内 self-hosted runner（决策门）                                             | **解冻**：仅当 tag 链路实测显示「tag 发布总时长 > 20 min 且跨境推送占大头」。runner 在美国、镜像仓库在腾讯云上海，跨境上传是旧流水线 78 分钟的主要嫌疑之一。**先看数据再决定**                                                                                                                                                                                                                                                                                                                                                                           |
| **Windows 本机 Node 原生崩溃**（`0xC0000005`，Node 24.15+ 的 Windows 回归带） | **2026-11-28 的决定（所有者拍板）：维持 Node 24.21.0 + 重试兜底**，不钉版本、不盲升 —— 上游没有「改配置即可」的解，重跑是唯一确定有效的处置，prepush 已把它自动化（`8e5b5f82`）。**解冻**：Node 上游发布含修复的版本且有连续稳定证据 ⇒ 评估升级；或改钉 24.14.1（低于 `engines` 的 `>=24.15.0` 线，需跨包决策）。现象、上游证据与 lint-staged 未覆盖的那半条见「已知实现契约与风险面」的 Node 原生崩溃一条                                                                                                                                               |

## 未裁决（等你一句话）

> 每条都写了选项与倾向；裁决结果要么变成上面的 P2/P3 条目，要么写进 ADR（「已否决」也要留痕）。

### 本批 3 条（带 `C` 编号，登记在[需要拍板的](/content/reports/decisions)）

| #      | 议题                                                                       | 选项与倾向                                                                                                                                                                                                                                                                                                                                                      |
| ------ | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **C4** | `platform-node` 走 **P1**（两个包自建 CJS dist）还是 **P2**（不搬 = 现状） | (a) **P2 不搬**（当前按这个做的）：边界由 ESLint 六层 + drift spec 守；(b) P1 自建 dist，第一关必须是「`tsc` 产出的装饰器元数据与 SWC 等价」—— 错了的症状是**静默的**（接口 200 但字段消失）。**推荐 (a)**，触发条件见「待触发」                                                                                                                                |
| **C5** | `D18②` 的原处方被判**物理不可执行**，接不接受「改成不做」                  | (a) **接受**（当前按这个做的）：barrel 死导出这条面**不做**，只在 `knip.config.ts` 留判据与理由（成本 0）；(b) 另立「barrel 符号 0 引用」专用脚本（报告模式 → 白名单 → 进 prepush，成本 M）。**推荐 (a)**；编号来由：这条原在本表里没有 `C` 号，2026-11-04 补成 `C5`                                                                                            |
| **C6** | 设备 `active=false` 的语义：**退役**还是**临时挂起**                       | (a) **退役**：删行或改标 `banned`，留存判据跟着换成「行不存在」；(b) **临时挂起**：另立一列 + 明确的解冻入口，`active` 只作历史位。**倾向 (a)** —— 今天没有任何「挂起」的消费方，多一列就是多一条没人读的状态；但这条**改变产品行为**（退役的设备是不是该能自己回来），所以摆在这里。背景与「为什么不能直接改成拒绝」见「已知实现契约与风险面」的 `active` 一条 |

### 2026-09-21 评审遗留的 4 条设计选型

| 议题                                             | 选项与倾向                                                                                                                                     |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/i18n` / `@walnut/security` 的 seam 形态 | (a) TS `interface`；(b) abstract class + 独立 provider 包。**倾向 (b)**（`interface` 无运行时令牌，表达不了「依赖 definition 而非 provider」） |
| 前端组合根                                       | (a) 维持隐式全局；(b) 显式 `createWalnutApp(options)`；(c) 轻量 DI 容器。**倾向 (b)**；(a) 会让上面那两个新包无法落地                          |
| 源码面 / 产物面分离                              | (a) 维持 ADR 0002 的双模 `exports` + 补一道「dist 过期」检测；(b) 让消费者显式声明所在面。**倾向先 (a) + 检测**                                |
| admin 内部分层是否入门禁                         | 建议先只加最贵的一条：**API 层不得 import store**                                                                                              |

> 已裁决的留痕（不再列进本表）：文档类建议全部落地；`@walnut/ui` 迁移**撤销**（实测「零 app 依赖 + ≥2 处复用」为 1/0/0；2026-12 已按 ADR 0034 分批重建、批次 1 已实施）；
> API 路由迁移的 server 侧采用「drift spec 即 parity 门禁」；后端验证策略的选型并入上面的 P3 条目。

## 做过什么（历史）

> 逐批执行记录、已移出待办项的核实记录、以及一份已决的调研结论，都在
> [架构待办的历史：执行记录 · 核实记录 · 已决调研](/content/archive/2026-09-24-architecture-ledger-history)。
>
> 搬走的理由：这个页面要回答的是「**还剩什么**」，而历史占过九成篇幅 ——
> 每次都要翻过几万字才找得到剩下的活。历史进冻结语料（`archive/`），不再逐次通读。

## 相关文档

- **另一本账（产品 / 功能待办）**：仓库根的 [`TODO.md`](https://github.com/walnut-admin/walnut-admin/blob/main/TODO.md)
  —— 记的是**功能与体验**；本表记的是**架构与工程债**，两者刻意分开。
  ⚠️ 那个文件里的编号项（`000` / `111` / `999`）**被源码里的 `// TODO NNN` 注释引用**，改编号等于改一堆注释锚点。
- **需要拍板与已代拍的账**：[需要拍板的](/content/reports/decisions)（已收口：§1 只剩 `C4` / `C5` / `C6` 待拍板，`C1` / `C2` / `C3` 均已结案留档）
- **后端结构调研的决策与计划**：`industry-research/backend-architecture-review/` 的
  [06 复核](/content/industry-research/backend-architecture-review/06-cross-check) ·
  [07 决策](/content/industry-research/backend-architecture-review/07-decisions) ·
  [08 排期](/content/industry-research/backend-architecture-review/08-recommended-plan) ·
  [10 实施计划](/content/industry-research/backend-architecture-review/10-implementation-plan)
- [CI/CD 与容器构建](./ci-cd) ｜ [发布 & 发版指南](./release.md)
- [ADR 索引](../adr/index.md) ｜ [ADR 0009 CI 质量门禁](../adr/0009-ci-quality-gates.md) ｜ [ADR 0017 包重组](../adr/0017-package-reorganization.md) ｜ [ADR 0018 Git 钩子迁 lefthook](../adr/0018-git-hooks-lefthook.md) ｜ [ADR 0019 tsconfig 预设与无 `.mjs`](../adr/0019-tsconfig-presets-and-no-mjs.md) ｜ [ADR 0022 后端 lib 分层与组合根](../adr/0022-backend-lib-layering-and-composition-roots.md)
- [归档：架构 Review 与调研审计](../archive/2026-09-21-architecture-review.md)（F / D 项的完整论证）
  —— 其中**第三档「明确不建议照搬」的 10 条**是**已否决的决策**，按「否决也要留痕」留在那里，本表不重复。
- [归档：CI/CD 重构实施记录](../archive/2026-09-21-ci-cd-pipeline-plan.md)
- [行业调研 - CI/CD](../industry-research/03-ci-cd-pipeline.md) ｜ [行业调研 - 测试](../industry-research/04-testing-strategy.md)
