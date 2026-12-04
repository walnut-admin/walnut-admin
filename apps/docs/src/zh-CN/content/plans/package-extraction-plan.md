# Package 抽离实施计划大纲

> **定位**：把 [Package 抽离调研](../industry-research/package-extraction-research.md) 的现状盘点与业界判据、以及 2026-12-01 用户确认的五项决策，落成**批次骨架**：每批做什么、按什么顺序、关键步骤与验收门禁。调研篇负责「为什么」，本篇负责「做什么、按什么顺序、怎么验」；逐步操作手册不在本篇。
> **读者**：评审与执行批次的仓库所有者与 agent。短期批可立即执行；中期不设触发条件、按序推进；长期只认触发条件（§5）。
> **权威边界**：批次拆解、验收口径与已拍板决策以本篇为真源；现状判断以调研篇为真源；包的现行定位以[架构地图](/content/monorepo/architecture)的「我要加 X，该放哪」与 [ADR 0017](/content/adr/0017-package-reorganization) 的 2026-12-01 追记为准。与代码冲突时以代码为准并回改本篇。
> **状态**：**短期已实施（2026-12-02）· 中期 M1 / M2 与 UI 下沉 B1–B5 已实施（2026-12-03）**（2026-12-01 用户确认五项决策）。批次表随推进更新勾选；UI 下沉的终态与不做清单以 [ADR 0037](/content/adr/0037-component-sinking-criteria) 为准。
> **口径**：本篇出现的数量均为 2026-12-01 盘点口径；包数以 `pnpm-workspace.yaml` 的 `packages` 字段为判据，不抄死数。

## 0. 已拍板决策（2026-12-01）

| #   | 决策项            | 结论                                                                                                                                                                                                                                                                                                                           | 落点            |
| --- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- |
| D1  | UI 组件包         | **中期分批重建**（推翻 2026-11「可复用 UI 组件暂不进 packages」口径）。源码直消费起步、`vue` / `naive-ui` 仅设 peer、零 store / i18n / router / 业务依赖；批次 1 = A 类透传 + C 类值转换，批次 2 = B 类纯展示件。**重三方口径已被 2026-12-03 的 ADR 0037 Decision 3 取代：能力库走 optional peer，封装进 `@walnut/ui-plugin`** | M1 / M2 / B1–B5 |
| D2  | 契约上收          | **纳入短期第一批**：C1 加密信封类型、C2 UUID 判据、C4 批量 id 分隔符上收 `@walnut/contract`；C3 设备 id 先补 drift 门禁、暂不搬值。C4 常量在 server 留 re-export 壳、C1 / C2 直接改 import，不动 `@walnut-server/*` 引用面                                                                                                     | S1 / S2         |
| D3  | client 死面清理   | **纳入短期**：退役 `createWalnutStore` + pinia 声明、删 `useDraggableElement` 死导出、处置零外部消费的 `useExpireTimer`                                                                                                                                                                                                        | S4              |
| D4  | 旧文档            | **全量订正**（package-sinking-proposal、ADR 0007 / 0017 / 0022、架构页、归档文档头部）——独立任务，不在本篇范围                                                                                                                                                                                                                 | 见 §8 注记      |
| D5  | platform-any 准入 | **纯度优先**：准入 = 零平台专有 API 依赖 + ≥1 个真实消费者；密码学 / 安全类仍要求双端逐字节同源。因此 `withErrorBoundary` / `list-filters` 这类「纯但当前仅前端消费」的函数**进 `@walnut/utils`，不是 client**                                                                                                                 | S3              |

D5 是本系列最容易被默认建议带偏的一条：它推翻了「只服务前端就放 client」的直觉，也意味着 `@walnut/utils` 的包定位要从「只剩双端同源两件」改写为「双端同源 + 纯函数（平台无关）」。

## 1. 目标与原则

### 1.1 抽包判据（唯一门槛）

**一个东西该不该变成包：2+ 真实消费者，或存在非复用型边界收益（平台隔离 / 生成物隔离 / 独立构建 / ownership）；「可复用」本身不是理由。**

- 只有「避免重复」一条理由时，等第二个消费者出现再拆（rule of three）。
- 单消费者持续存在的包应反过来评估 inline（Nx 的 project-size 口径）。
- 判据来源与业界样本的对照见调研篇；本篇只执行。

### 1.2 三类包的准入

| 组                         | 准入判据                                                                                                                                                                                                                                                                                     | 形态                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `platform-any`             | **零平台专有 API 依赖 + ≥1 真实消费者**（纯度优先，D5）。密码学 / 安全类另加「双端逐字节同源」                                                                                                                                                                                               | 双模构建（CJS + ESM）、`types` → src、`import` / `require` → dist                    |
| `platform-web`             | 依赖 vue / 浏览器 API、**不依赖任何 UI 组件库**；需要组件库的进 UI 包                                                                                                                                                                                                                        | 源码直消费（`exports` → `./src/*.ts`）、包级 `build.outputs: []`、vue 为 peer        |
| UI 包（`@walnut/ui` 四层） | 纯净度硬约束：base / composite 的 peer 仅 `vue` + `naive-ui`，motion 的 peer 只有 `vue`；运行时 workspace 依赖只允许平台包与轻工具，零 store / i18n / router / 业务包；三方能力库走 **optional peer**（ADR 0037 Decision 3）。HOC 已拆出为独立包，见 [HOC 包实施计划](./hoc-package-plan.md) | 源码直消费起步：`exports` 直指 `./src/*.ts`，只被前端 bundler 消费（见 §6 解析口径） |

平台分组的机械守卫已存在：根 `turbo.json` 的 `boundaries` 拒 `platform-any` → `platform-web` / `platform-node`、`platform-web` → `platform-node`、`backend` → `platform-web`。**UI 包放进 `platform-web` 组即自动获得「不被后端依赖」的保证**。

### 1.3 不做清单（红线）

| 不做                                                                        | 判据                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 把 `apps/server/libs` 源码整体搬进 packages                                 | 两条硬红线：① **SWC 搬源码**——`filenames` 指向 `../../packages/...` 后构建 exit 0 但产物写到 `apps/packages/...`，`start:prod` 才 `MODULE_NOT_FOUND`（ADR 0007 追记实测）；② **装饰器元数据**——tsdown / rolldown 不发射 `design:paramtypes`，`@Injectable()` 搬包后运行期**静默** DI 失败。方向只能是「按值上收」（L3 是唯一例外形态）                 |
| 领域库 / app 组合根 / server-only 值集抽包                                  | 单 Nest 消费方 = 单包 + 内部模块（twenty 实证）；出现第二个 Nest 消费方（worker / CLI / webhook 进程）才谈 dal / shared 升包（novu 判据，L5）。领域库即系统域三库（system / auth / security，identity 是内核层，见 ADR 0022；以 `apps/server/libs/` 与 ESLint 层名单为准）。server-only 值集有明文决策维持                                             |
| Form / Table / CRUD / Tree 整体迁包                                         | 与 store / router / i18n / 业务组件同生共死；ADR 0034 Decision 4 维持有效、ADR 0037 Decision 2 扩展到 CRUD。**Tree 不迁**：技术上可解耦但维持红线一致性；headless 拆分是长期触发项（L4），当前只完成 `BaseAPIType` 前置解绑，不是顺手迁包                                                                                                              |
| LocaleSelect / AvatarUpload 迁包                                            | 宿主能力 / 业务薄壳：LocaleSelect 绑 locale store + router；AvatarUpload 绑 user-profile store + AliOSS + Cropper。ADR 0037 Decision 2 明确留 admin，不因「技术上可解耦」而迁移。**IconPicker 已不在此列**：R5 把虚拟图标清单的读取收口到 admin 薄适配器（`icons` / `sets` props 注入），组件本体迁 `@walnut/ui-composite`（ADR 0037 2026-12-03 追记） |
| contract 加运行时依赖 / 出现与 OpenAPI 重复的 DTO                           | 防双真源：契约只放两端**运行时**共享物；HTTP 形状唯一真源是 `@walnut/api-types` 生成物                                                                                                                                                                                                                                                                 |
| `@walnut/i18n` / `@walnut/security`                                         | 已有明确决策**维持不建**（ADR 0017 追记）：语言包真源在后端数据库、admin `messages` 为空；安全残余是 store / router / axios 编排，消费方只有一个                                                                                                                                                                                                       |
| UI 包做 vben 式 `@core` ↔ `@vben` 双层薄包装                                | 本仓包数少，纯样板；一层就够                                                                                                                                                                                                                                                                                                                           |
| echarts / codemirror / tinymce 类重三方**作为 `dependencies` 直接进 UI 包** | 纯净度硬约束；封装形态已定为 `@walnut/ui-plugin` + **optional peer**（ADR 0037 Decision 3），宿主自备 public 资产与消费者编译配置。作为普通依赖随包分发仍是红线                                                                                                                                                                                        |

### 1.4 类型三处口径

| 类型面                     | 唯一真源                              | 禁止                                                         |
| -------------------------- | ------------------------------------- | ------------------------------------------------------------ |
| 手写跨端常量 / 枚举 / 判据 | `@walnut/contract`                    | 在 app 或 server lib 里写第二份字面量（留 re-export 壳可以） |
| HTTP 请求 / 响应形状       | `@walnut/api-types`（OpenAPI 生成物） | 手抄 DTO；在 contract 里写与 OpenAPI 重复的 DTO              |
| server 内部 DTO / 实体     | `apps/server/libs/**`                 | 上收 contract（它们不是跨端 wire）                           |

## 2. 批次总览

**短期（第一批，本分支后紧跟）**：

| 批  | 内容                                                                            | 前置                            | 状态                 |
| --- | ------------------------------------------------------------------------------- | ------------------------------- | -------------------- |
| S1  | 契约上收：C1 加密信封 + C2 UUID + C4 id 分隔符                                  | —                               | 已实施（2026-12-02） |
| S2  | 设备 id 形态 drift 门禁（e2e 三份副本）                                         | —（可与 S1 并行）               | 已实施（2026-12-02） |
| S3  | 纯函数进 `@walnut/utils`：error-boundary / list-filters / nonce                 | S1 的注册面经验可直接复用       | 已实施（2026-12-02） |
| S4  | client 死面退役：`createWalnutStore` / `useDraggableElement` / `useExpireTimer` | —                               | 已实施（2026-12-02） |
| S5  | admin 清理：Cookie shim / `~/*` 别名 / const 再导出评估                         | S3、S4（import 面稳定后一次清） | 已实施（2026-12-02） |
| S6  | ADR 补录：UI 包重建 / 纯度准入 / 契约上收三件事                                 | S1 口径定稿后                   | 已实施（2026-12-02） |

建议主线：**S1 → S3 → S4 → S5 → S6**，S2 独立可并行。短期不改任何 OpenAPI 面，全部批次共享「`openapi:check` 零 diff」的验收前提。

**中期（无触发条件，按序执行）**：

| 批  | 内容                                                                                                              | 前置                                             |
| --- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| M1  | `@walnut/ui` 建包 + 批次 1（A 类透传 + C 类值转换）——**已实施（2026-12-02），待人工冒烟**                         | S5 清完 admin 的死面                             |
| M2  | UI 包批次 2（B 类纯展示件）——**已由 [UI 层级架构专项](./ui-layer-architecture-plan.md) 取代并实施（2026-12-02）** | M1 建包 + 三处同步机制稳定                       |
| M3  | hooks 参数化迁 client：`useAppDark` / `openOAuthWindow` 拆分                                                      | M2（先让 UI 包的消费面固定）                     |
| M4  | 包治理：contract dist barrel / `sideEffects: false` / 发布模拟                                                    | M1（新包建立后统一治理）                         |
| M5  | server 六层边界看守核对（保留既有 ESLint 分层规则，只补待证实盲区）                                               | —（可与 M1-M4 并行）                             |
| M6  | turbo tag 分轴（kind / platform / layer）+ deny → allow                                                           | 以 `apps/server/eslint.config.ts` 现有层名单为准 |
| M7  | naive 强耦合 hook 的 adapter 评估（可选）                                                                         | M1 / M2（UI 包消费面稳定）                       |

> UI 下沉的 B1–B5 批次与应用终态见 [UI 层级架构计划](./ui-layer-architecture-plan.md) 的
> 「实施结果 · B1–B5」；不做清单（Tree / LocaleSelect / IconPicker / AvatarUpload / headless）
> 以 [ADR 0037](/content/adr/0037-component-sinking-criteria) 为准。

**长期（触发条件制）**：见 §5。触发条件未满足时**不排期、不预研到代码**。

## 3. 短期（第一批，本分支后紧跟）

### S1 契约上收（C1 / C2 / C4）

**条目**（迁移手法按条目不统一，见下；共同点是「值上收 contract、server 不留第二份字面量」）：

1. **C1 加密信封类型**：server `apps/server/libs/rsa/src/rsa.service.ts` 与 admin `apps/admin/src/utils/http/interceptors/request/crypto.ts` 各有一个同名 `CipherEnvelope`（请求信封，字段一致）—— 上收进 contract 既有的 `crypto-wire` 模块（已承载 AES-GCM 长度常量与 `AppKeyTypeConst`），两侧改 import 该类型。**响应信封是另一回事**：`response/crypto.ts` 没有 envelope 声明（server 组装 `{ cipher, key }`、admin 直接解构），需在 contract 新命名一个 interface（与请求信封分开命名，批内定稿），admin 解析处改注解。
2. **C2 UUID 判据**：`apps/server/libs/pipes/src/base/uuid.pipe.ts` 等处的正则副本与 admin 侧 list-filters（原文件 apps/admin/src/utils/table/list-filters.ts，已于 S3 上收 `@walnut/utils`）的私有 `UUID_RE` 同形不同源。contract 新增 UUID 判据模块（命名批内定），导出 pattern 常量 + 守卫函数；判据函数是 pipe 内部直接调用，**server 没有公开壳可留**，各处改 import 即可。
3. **C4 批量 id 分隔符**：server `apps/server/libs/const/src/app/config.ts` 的 `idSeparator` 与 admin `apps/admin/src/components/UI/Table/src/hooks/useTableAPI.ts` 的 `join(',')` 是同一条 wire 约定。分隔符上收 contract 常量；这条是**常量转发**，server 的 config 改 re-export 壳。C2 / C4 这类**值判据**会让 migration 里的字面量保留一份（设备 id 的 C3 同理，见 §6 风险 4）。

**关键步骤**：

1. contract 侧每新增一个模块都动**五处注册面**：`src/<x>.ts` 实现文件、`tsdown.config.ts` 的 entries、`src/index.ts` 的具名 barrel（禁 `export *`、禁 default）、`package.json#exports`（`./*` 通配，但 entries 门禁逐模块对账）、`__tests__/entries.drift.test.ts` 的预期；另外 `dist-exports.test.ts` 会验「具名导出、无 default、空产物名单对齐」。
2. 快照是显式变更：跑 contract 的 `vitest -u` 生成 diff，**单独提一个提交**，逐条说明新增了哪些键；不顺手重生成其他包的快照。
3. 只有 **C4** 的 server 侧留 re-export 壳（示意如下）；C1 是类型消费、改 import 即可，C2 的判据在 pipe 内部直接调用、无公开壳。server 侧整体不改 `@walnut-server/*` 的任何引用面：

   ```ts
   // 示意（模块名与导出名批内定稿）：C4 的常量转发，不再写第二份字面量
   export { BATCH_ID_SEPARATOR } from '@walnut/contract/...'
   ```

4. admin 侧改 import 并删除本地副本；`list-filters` 的注释里「前端不猜列类型」的段落保留（它记录的是与 `apps/server/libs/repository/src/pg-column-op.ts` 的分工，不是可删的历史）。

**验收**：

- `pnpm test`（contract 包）+ `pnpm walnut openapi:check` **零 diff**（本批不碰 DTO / 装饰器）。
- contract 快照一次有意 diff、单独提交、逐条可解释；`entries.drift` / `dist-exports` 全绿。
- C2 的生产面副本 grep 清零 —— 点名 `apps/server/apps/api/src/modules/system/dept/dept.controller.ts` 的 `UUID_REGEX`（生产代码里另写一份）；测试副本（`apps/api/test/**` 的 `UUID_RE` 断言，2026-12-01 盘点 20+ 处）二选一：显式豁免（它们断言的是响应形状、不是 wire 判据）或统一改 contract 判据，批内定。
- server 侧真源文件内**零值字面量残留**（C4 只剩 re-export 行）；migration 的 SQL 字面量是唯一豁免（见 §6 风险 4）。
- `pnpm prepush` 全绿。

### S2 设备 id 形态 drift 门禁

**条目**：设备 id 的判据真源在 `apps/server/libs/const/src/app/device.ts`（`d1_` + 32 位小写 hex），e2e 有三份各写一遍的副本：`apps/e2e/scripts/redis-gc.ts` 的 `DEVICE_ID_PATTERN`、`apps/e2e/lib/device-fixtures.ts` 的内联正则、`apps/e2e/lib/redact.ts` 的 `DEVICE_ID_VALUE`。本批**只补门禁、不搬值**——前端没有消费者，为 e2e 私有镜像在 contract 里造一份判据是第二个真源。

**关键步骤**：

1. 新增 `device-id-form.drift.spec.ts`（e2e 包的 vitest 面，与 `redis-gc.test.ts` 同目录层级）：源码解析 server 真源，断言三份副本的正则体与真源同形。
2. 把 `apps/server/libs/const/src/app/device.ts` 加进 `apps/e2e/turbo.json` 的 `test.inputs`（`$TURBO_ROOT$` 形态，照 `server-consts` 那组先例）——它不在本包目录下、`$TURBO_DEFAULT$` 看不见，不加则 server 改判据后 turbo 回放旧缓存、门禁**假绿**。
3. 篡改自测：改一份副本的前缀或位数，测试必须红——证明它盯的是形态而不是「文件存在」。
4. 不新增 contract 常量、不新增 prepush 段（走既有 `turbo run test`）。

**验收**：e2e 包 `test` 绿；篡改一份副本后红、还原后绿；`pnpm lint` / `pnpm types:check` 绿。

### S3 纯函数进 `@walnut/utils`

**条目**（D5 的纯度优先判据，去向是 platform-any **不是** client）：

| 函数                | 现状位置                                                                        | 纯度判据                                                                             |
| ------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `withErrorBoundary` | apps/admin/src/utils/error/withErrorBoundary.ts（已于 S3 上收 `@walnut/utils`） | 纯 Promise 错误边界，零平台专有 API；注释里的 naive-ui 是使用场景说明、不是依赖      |
| `list-filters`      | apps/admin/src/utils/table/list-filters.ts（已于 S3 上收 `@walnut/utils`）      | `isUuid` 运行时判据 + wire 类型；零 DOM                                              |
| `generateNonce`     | apps/admin/src/utils/security/nonce.ts（已于 S3 上收 `@walnut/utils`）          | 只用 `globalThis.crypto.getRandomValues`（浏览器与 Node 均原生），不引 `node:crypto` |

**关键步骤**：

1. 在 utils 新增三个子路径模块，实现逐字搬、只改 import；每个补 `*.test.ts`（测试范式见 `packages/platform-any/utils-core/src/__tests__/` 的既有测试）。
2. `list-filters` 运行时 import `isUuid` + wire 类型 → `@walnut/utils` 新增 `@walnut/contract` 为 workspace 依赖（**运行时依赖**，不是纯类型）。
3. utils 的注册面：`tsdown.config.ts` entries + `src/index.ts` barrel + **包描述改写**（当前描述是「只剩双端同源两件」，加三件后失真）。
4. admin 改 import：`withErrorBoundary` 有 38 个 import 点（2026-12-01 盘点），可先做 re-export 转发、再逐批直连；删除原文件。
5. 不改 `@walnut/utils` 的双模构建形态——它仍是 CJS + ESM 产物，server 侧无新增消费，但 admin 的运行时 import 走 dist。

**验收**：`pnpm walnut lint:exports` / `syncpack:lint` / `lint:lockfile` 绿；utils 包 `test` 与 `types:check` 绿；admin `types:check` 零新增错误；`pnpm prepush` 绿。

### S4 client 死面退役

**条目**：

1. **`createWalnutStore`**（store 工厂，已于 S4 删除）—— 0 消费（admin 与 client 内部都无），连 `packages/platform-web/client/package.json` 的 `pinia` peer / devDependency 声明一并删；`vue` peer 保留（其余 hooks 仍用）。
2. **`useDraggableElement`**（client 的 vueuse hook，已于 S4 删除）—— 死导出，删文件。
3. **`useExpireTimer`**（client 的 timer hook，已于 S4 删除）—— 零**外部**消费，但被 `packages/platform-web/client/src/persistent/storage/{sync,async}.ts` 内部使用：把实现内联进两个调用点（行为逐字不变，`tryOnUnmounted` 等保留），再删独立文件，避免留一个「看起来是公共 API」的内部工具。

**验收**：client 包 `types:check` / `test` 绿；`createWalnutStore` / `useDraggableElement` / `useExpireTimer` 在源码面零引用（`*.ts` / `*.tsx` / `*.vue` / `*.json` / `*.yaml`，排除 `*.md` 与 CHANGELOG —— 历史文档里的提及应保留）；admin `types:check` 绿；顺手用 `pnpm walnut knip` 复核（它不是硬门禁，只作为反向抽包信号）。

### S5 admin 清理

**条目**：

1. apps/admin/src/utils/persistent/Cookie.ts 只是一层转发 shim（已于 S5 删除）：消费方直连 `@walnut/client/browser/cookie`。
2. `apps/admin/src/hooks/app/useAppTextSelection.ts` **保留**（用户定性：全局选区监听工具函数，当前 `apps/admin/src/layout/default/index.vue` 的 `:54` 在用、待接入更多场景；2026-12-01 调研曾按 console.log 实现误判为调试残留，不删）。
3. `~/*` 别名：`apps/admin/tsconfig.json` 声明了 `~/*` → `./types/*`，但 Vite 未定义、全仓 0 使用 → 移除声明（可选，随批做；留着会让下一个人以为它可用）。
4. `const` 再导出 shim 直连评估：`apps/admin/src/const/menu.ts` / `apps/admin/src/const/app.ts` 里把 contract 常量重新导出为 `AppConst*` 命名。**判据不是「删 shim」而是「这层命名是否承担了仓内词汇」**——它给 admin 提供稳定的本地词汇，删掉会把 contract 的模块名散进视图。结论倾向保留，但在文件头注明「真源在 contract、这里只是别名」；确需直连的只做单独一两个点，不整批改。

**验收**：admin `types:check` / `lint` 绿；`grep` 无 `utils/persistent/Cookie`；`pnpm walnut build:admin`（或 CI 等价段）确认无按需加载断链。

### S6 ADR 补录

**条目**（三件事，都是「决策已拍板、记录还没落」的欠账）：

1. **`@walnut/ui` 分批重建**：源码直消费起步、peer 仅 vue + naive-ui、纯净度硬约束、分批与「Form / Table / CRUD / Tree 永不整体迁」的红线。
2. **platform-any 纯度准入判据**：零平台专有 API + ≥1 消费者；密码学 / 安全类另加逐字节同源。写明它**推翻**了「只服务前端就放 client」的默认建议（D5）。
3. **契约上收 C1 / C2 / C4**：按值迁的口径（C4 常量留 re-export 壳，C1 / C2 直接改 import），与 ADR 0023 的关系（0023 是方法来源，本篇批次是它的延续）。

**关键步骤**：

1. 先读 `apps/docs/src/zh-CN/content/adr/index.md` 的形状约定（`pnpm walnut lint:adr` 会验）；编号取索引里的下一个可用号，**不自造**。
2. 写完后在 ADR 索引页登记；ADR 正文里的历史路径不受 `lint:docs-refs` 路径检查（`content/adr/` 被排除），但 markdown 链接仍受死链校验。

**验收**：`pnpm walnut lint:adr` 绿；`pnpm build:docs` 通过（死链门禁）。

## 4. 中期（无触发条件，按序执行）

### M1 `@walnut/ui` 建包 + 批次 1（已实施 2026-12-02 · 待人工冒烟；执行细则见 [M1 细致计划](./ui-package-m1-plan.md)）

**建包**（按仓库既有的新建包 checklist，判据不抄步骤）：platform-web 组；`private: true`、`type: module`；`exports` 的 `./*` 指 `./src/*.ts`；`peerDependencies` 只放 `vue` + `naive-ui`（catalog 版本）；`dependencies` **如实登记迁入组件的实际 import**：`@walnut/client`（Dropdown 的 `useProps` / `isInSetup`）、`@walnut/hoc`（Select / Radio / Checkbox 的 `WithValue`，方向单向 ui → hoc）、`easy-fns-ts`（TreeSelect / Select）；批次 2 再补 `@zxcvbn-ts/core`、`@vueuse/core` 等（Transition 所需的 `lodash-es` 届时一并登记）。**HOC 已拆出为独立包**（`@walnut/hoc`，先于 M1 实施），其依赖与迁移步骤见 [HOC 包实施计划](./hoc-package-plan.md)。**纯净度评估**：这些都是平台基建与轻三方，且 `hoist: false` 下必须显式声明、否则包内解析直接失败；store / i18n / router / 业务依赖仍为零。包级 `turbo.json` 的 `tags` 为 `["shared", "platform-web"]`（M6 三轴化后为 `["kind-lib", "platform-web"]`）、`build.outputs: []`；`tsconfig` 用 `vue.json` 预设；登记进 `pnpm-workspace.yaml` 的 `versioning.fixed` 组、commitlint `SCOPES`、knip 与文档三处（架构页 / turbo 包表 / package-scripts）。

```jsonc
// 示意（字段名与条件以建包批的定稿为准）：源码直消费 + peer 仅 vue / naive-ui
{
  "name": "@walnut/ui",
  "private": true,
  "type": "module",
  "exports": { "./*": "./src/*.ts" },
  "peerDependencies": { "naive-ui": "catalog:", "vue": "catalog:" },
  "dependencies": {
    "@walnut/client": "workspace:*",
    "@walnut/hoc": "workspace:*",
    "easy-fns-ts": "catalog:",
  },
}
```

**迁入批次 1**：

- **A 类纯透传**（主体只依赖 naive-ui）：DatePicker / InputNumber / Switch / DynamicTags / TimePicker；Dropdown 另依赖 `@walnut/client`（`useProps` / `isInSetup`），TreeSelect 依赖 `easy-fns-ts`。
- **C 类值转换**：Select / Radio / Checkbox（通过已拆出的 `@walnut/hoc/WithValue` 复用值转换 HOC，见 [HOC 包实施计划](./hoc-package-plan.md)）。

**三处同步（本批最大风险面）**：admin 有三套彼此不认识的组件发现机制——

1. `apps/admin/src/components/UI/Form/src/components/FormItem/componentMap.ts`：显式的字面量注册表。迁出组件后这里必须改指 `@walnut/ui/<Name>`；不改的症状是 **构建全绿、页面静默不渲染**（2026-11 的真实事故：`Switch` / `DynamicTags` / `TimePicker` 搬走后注册表悬空）。
2. `apps/admin/vite.config.ts` 的 component resolver：`globSync('src/components/**/**/index.ts')` 只扫 admin 源码，看不到包内组件——要么让迁入组件显式 import，要么扩 resolver（扩之前先确认 `unplugin-vue-components` 的 dts 生成不覆盖仓库里提交的 `apps/admin/types/generated/components.d.ts`）。
3. `apps/admin/types/generated/components.d.ts`：提交进仓的生成物，diff 必须只含预期新增。

**手动冒烟**（不可省）：用 `Base:Switch`、`Base:Select` 等 schema 的页面逐个打开确认渲染；这类断链**没有任何构建门禁能拦**，只有肉眼。

**验收**：`pnpm walnut boundaries` / `lint:turbo-cache` / `lint:exports` / `syncpack:lint` / `check` 绿；admin `types:check` + 生产预览手测清单全过；`lint:docs-refs` 的 `ALLOWED_MISSING_PACKAGES` **删掉 `@walnut/ui` 条目**（它当前的理由是「已删除」，建包后不删会让门禁恒真）。

### M2 UI 包批次 2（纯展示件）

> **已由 [UI 层级架构专项](./ui-layer-architecture-plan.md) 取代并实施（2026-12-02）**：B 类纯展示件按四层模型分别迁入 base / composite / motion / plugin，本节只保留为历史口径；最终归属与未迁项见该专项的「实施结果」。

迁 EmailInput / Password / Transition / QRCode / CapsLockTooltip / AbsImage 等纯展示组件。它们比 A 类多一层 props 契约，但仍无 store / router / i18n 依赖；迁入前逐个 grep 确认零 `@/` 业务 import（Transition 的 `@/const/transition` 是纯展示词汇，随组件上收；Password 补 `@zxcvbn-ts/core` + `@vueuse/core`、AbsImage 补 `@walnut/client` + `@vueuse/core`，依赖清单如实登记）。

三处同步与手动冒烟同 M1；本批起把「新增 UI 组件 = 改 componentMap + 跑 dts 生成 + 冒烟」写进 `apps/admin` 包级指引（一处即可，别抄第二份）。

### M3 hooks 参数化迁 client

1. `useAppDark`（`apps/admin/src/hooks/app/useAppDark.ts`）：storageKey 从 `AppConstPersistKey.DARK_MODE` 改为参数；实现迁 client 的 hooks 目录（`@walnut/client/hooks/...` 子路径），admin 保留同名 wrapper 转发、只换 wrapper 内部实现，**消费方零改**。`toggleDark` 的 View Transition 逻辑一并迁（它只用浏览器 API）。
2. `openOAuthWindow`：从 `apps/admin/src/utils/window/open.ts` 拆出进 client；admin 唯一消费点 `apps/admin/src/views/auth/src/shared/other.vue` 改 **1 处 import**。`openExternalLink` 依赖 `mainoutConst` 路由，留 admin。
3. 判据：这两个都是「参数一给就能复用」的候选，属于 platform-web 的典型面；**不进 UI 包**（UI 包不碰交互编排）。

**验收**：client 包 `test`（jsdom 面已有）/ `types:check` 绿；admin `types:check` 绿；`useAppDark` 的消费面 grep 无新增直连 client 的调用（wrapper 是唯一入口）。

### M4 包治理

1. **contract dist barrel**：`packages/platform-any/contract/scripts/build-barrel.ts` 用 `readdirSync` 把 dist 下所有 `.cjs` 全量 re-export 成 `index.cjs` —— 运行时大桶。**先量化热路径**（根入口与子路径 import 的实际分布）再定修法，三选一：① 文档化「热路径必须走子路径」；② barrel 改显式清单生成；③ 加测试断言根导出集 == 公共 API 清单。倾向先做 ③（成本最低、把约定变成门禁），② 留给 L7 发布化时一起做。
2. **`sideEffects: false`**：全仓共享包（platform-any + platform-web + generated）逐个确认「模块顶层无副作用」后加声明；有副作用的模块（如有）显式列白名单，不能整包开。
3. **workspace 说明符禁令（调研判定的真实缺口，本次补上）**：加两条 ESLint `no-restricted-imports` —— ① 禁 `@walnut/*/src/*`、`@walnut/*/dist/*` 深路径说明符（只能走包根或 `exports` 子路径）；② 禁相对路径穿透包目录（`../../packages/...`）。规则落根 ESLint、对 apps / packages 全生效，并带**负向自测**：注入一条 `@walnut/contract/dist/...` 与一条 `../packages/...`，`pnpm lint` 必须红；还原后绿。
4. **发布模拟 CI（可选）**：只经 `dist/*.d.ts` 跑 `tsc --noEmit`，抓 src-only 类型泄漏与裸 workspace specifier 泄漏。当前全私有可缓；挂到 L1 / L7 的触发条件上，有包要对外发布时再做。

**验收**：contract 单测 + `pnpm walnut lint:exports` 绿；`openapi:check` 零 diff（纯包治理不影响 wire）。

### M5 server 六层边界看守核对（保留既有规则）

**现状**：分层方向**已有机械看守** —— `apps/server/eslint.config.ts` 的 `layer(...)` 按层声明 banned 集（基建 / tech-base / tech-assemble / identity / system / auth / security / guards / app-domain），rank 禁上行、未登记的 lib 直接 fail-closed；ADR 0022 明文「层间方向由 ESLint 分层规则机械守」。`turbo boundaries` 只看 workspace 包、不覆盖包内分层，两者互补；`lib-registration.drift.spec.ts` 已把层名单与 `apps/server/libs/` 磁盘对账。

**做法**：本批只做**核对并保留**既有看守——跑既有 drift spec 与 `pnpm lint`，确认层名单与磁盘逐条一致，不重造规则、不换表达。确需补的只有两处待证实的盲区：① `.d.ts` 文件的 import 是否被现有源码路径规则覆盖；② 同层 lib 互引（同层环）是否在 deny 方向之外。任一盲区先实测证实存在再补规则，补则带**负向自测**（注入违规 → `pnpm lint` 红、还原后绿）。

**明确不做**：不引入 dependency-cruiser —— 架构待办 D19 已有既成决策「不引 dependency-cruiser、madge 0 环进 prepush」；也不把既有 `layer(...)` 规则改写成另一套配置。

**验收**：`pnpm lint`（server 包）与 `lib-registration.drift.spec.ts` 绿；若补规则，负向自测红、还原绿；层名单与 `apps/server/libs/` 磁盘零差异。

### M6 turbo tag 分轴

**现状**：tags 混轴（当前声明面：`app` / `frontend` / `backend` / `docs` / `e2e` / `generated` / `tooling` / `shared` / `pure` / `platform-any` / `platform-web` / `platform-node`，以各包 `turbo.json` 为判据）；`docs` 与 `app` 没有边界规则（已知缺口）。

**做法**：

1. **先快照现有允许边**：记录每包 tags 与当前 `turbo boundaries` 的判定结果，作为改动前的基线。
2. tags 拆成 `kind:*` / `platform:*` / `layer:*` 三轴；`layer` 轴的词汇以 `apps/server/eslint.config.ts` 现有层名单为准（不另造一套）。
3. 成熟子图把 deny 黑名单渐进升 allow 白名单（如 `platform-any` 只许依赖 `platform-any`），一次只升一个子图。
4. **形态前提**：`tooling/scripts/src/ci/check-turbo-cache.ts` 的 tag 校验是**严格小写 kebab**（`kind:app` 里的 `:` 会被判红）。分轴要么改写为 `kind-app` 形态，要么同批放宽判据并补测试——**先决定形态再改 tags**，别让门禁先红。

**验收**：`pnpm walnut lint:turbo-cache` / `boundaries` 绿；反向断言（临时删一条规则，必须有包被判红）通过；边界语义变化单独写 ADR 或在 ADR 0017 追记。

### M7 naive 强耦合 hook 的 adapter 评估（可选）

对象：`apps/admin/src/hooks/component/useMessage.ts` 一类直接拿 naive-ui 单例的 hook（还有 `useNoti` / `useConfirm` 同族）。形态评估：adapter（inject 契约 + admin 提供 naive 实现）把「消息能力」从 naive-ui 解耦，供 UI 包内组件复用。

**触发前置**：M1 / M2 完成且 UI 包消费面稳定；若届时 UI 包组件没有任何 toast / confirm 需求，**不做**（单消费者 + 无边界收益）。本项默认不做，只在评估结论为正时排入 M 序列。

## 5. 长期（触发条件制）

| 条目                              | 触发条件                                                                                                       | 届时形态                                                                                                                                                                                                        |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1 `@walnut/ui` 进阶              | 发 npm **或** 出现 ≥2 前端消费方（第一阶段）；**真按需引入**（单组件级 tree-shaking 有实际收益）时再进第二阶段 | 第一阶段：双条件 `exports`（`development` / `production` → src，`default` → dist）+ `publishConfig`。第二阶段：`preserveModules` + 保留 style 的 `sideEffects`（element-plus 三阶段里的后两段，当前属过度设计） |
| L2 api-client 包                  | 第二个前端 app                                                                                                 | `BaseAPI` + path 拼装 + 注入 axios 实例；当前这些在 admin 的 `api/` 与 `utils/http` 里。**2026-12-03 已先完成最小前置**：`BaseAPIType` 解绑宿主 axios 实例并迁 `@walnut/client/api/base`，包本身未建            |
| L3 pg-list 包（platform-node）    | 第二个 Node 产品 **或** 对外发布                                                                               | **包自建 dist + 装饰器元数据对拍**（`design:paramtypes` 逐类比对），**不是**把 `apps/server/libs/repository` 源码搬进 packages（SWC 红线）；`pg-list.builder.ts` / `pg-column-op.ts` 是候选本体                 |
| L4 Form / Table headless 拆分     | 第二个前端 app                                                                                                 | 拆 schema → state → 请求的 headless 层，组件壳留 app；当前体量与 store / router 同生共死。**2026-12-03 决定不启动**，只完成 `BaseAPIType` 前置解绑（ADR 0037 Decision 4）                                       |
| L5 Nest dal / shared 升包         | 第二个 Nest 消费方（worker / CLI / webhook 进程）                                                              | novu 判据：多进程部署才有 `libs/dal`；升包同样受装饰器元数据红线约束                                                                                                                                            |
| L6 plugins 子路径 / optional peer | **已实施（2026-12-03 B1–B5）**                                                                                 | Vendor 的 Vue 封装全部进 `@walnut/ui-plugin` 子目录，三方能力库走 **optional peer**（ADR 0037 Decision 3）；`./plugins/<x>` 兄弟包形态未采用（单消费方期样板成本不抵收益）                                      |
| L7 发布化改造                     | 任何包对外发布                                                                                                 | fixed 组拆分、`types` 切 dist、`publishConfig`、发布编排评估（当前是 pnpm 原生 release management，不提前引入 changesets）；与 L1 同步做                                                                        |

## 6. 风险与红线

1. **componentMap 静默断渲染（最高风险）**：组件迁包 / 改名 / 换路径必须同时改三处（componentMap、vite resolver、`components.d.ts`）+ 手动冒烟。历史事故的症状是**构建全绿、页面空白**，任何现有门禁都拦不住。
2. **契约快照是显式变更**：`-u` 更新必须单独提交、逐条审；不要顺手重生成 `apps/server/openapi.json`（本系列短期批全部零 diff）。
3. **`verify-deploy-stage.ts` 的硬编码断言**：`apps/server/infra/scripts/verify-deploy-stage.ts` 的 `REQUIRED_STAGE_ARTIFACTS` 明确列出随部署产物必须存在的 workspace 包 dist（判据 = server 的 `dependencies` 里实际声明的 workspace 包）。新增**运行时** workspace 包（L3 类）必须同步该清单与 `verify-build-assets`，否则容器启动才炸。
4. **migration 拿不到别名**：migration 经 Node 原生类型剥离执行，解析不到 `@walnut-server/*` 与 `@/` 别名 —— 值上收后 migration 里的 SQL / 字面量仍要抄一份。**UUID 判据与 id 分隔符的 drift 门禁不能省**（设备 id 的 `device-id-form` 门禁同理），删它等于让 migration 与真源静默漂移。
5. **类型 / 运行时解析口径**：双模包（contract / utils）的 `types` 指 src、`import` / `require` 指 dist —— 运行时条件若指回 src，`pnpm deploy` 进 `node_modules` 后 Node 拒绝类型剥离（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`）。源码直消费的包（client / http / UI 包）`exports` 直接指 `./src/*.ts`，只能被前端 bundler 消费、**不能进后端 `dependencies`**。反过来，运行时 import 走 dist ⇒ 裸 `pnpm dev` 需要 dist 存在（turbo `dev dependsOn ^build` 兜底）。
6. **两条后端硬红线别越界**：SWC 搬源码（产物逃出 dist、exit 0 假绿）与装饰器元数据（tsdown / rolldown 不发射 `design:paramtypes`、运行期静默 DI 失败）。所有「把 lib 变成包」的想法先对照这两条。
7. **平台方向**：`platform-any` 禁 `platform-web` —— 所以 `@walnut/utils` 不能 import `@walnut/client`；`platform-web` 禁 `platform-node`；UI 包在 platform-web 组，后端不可能依赖它。新包声明 tags 时先看根 `turbo.json` 的既有规则。
8. **文档门禁的隐藏状态**：`pnpm walnut lint:docs-refs`（脚本 `tooling/scripts/src/ci/check-doc-refs.ts`）的 `ALLOWED_MISSING_PACKAGES` 里 `@walnut/ui` 的理由是「已删除」；建包后不删条目，门禁就变成恒真。同理，新增计划里提到的**尚未存在的路径**不要写成反引号路径（路径检查会把 `packages/...` 形态当真），要么等建出来再写，要么写进围栏代码块。
9. **`~/*` 别名**：只有 tsconfig 声明、没有 Vite 定义、0 使用 —— 在 S5 移除；不要在迁包时顺手用它。

## 7. 批次验收清单

**全批基线**（每批必过，不再逐批判列举）：`pnpm lint` / `pnpm types:check` / `pnpm test` / `pnpm prepush`。prepush 的门禁表以 `tooling/scripts/src/ci/prepush.ts` 为唯一真源，本篇不抄段清单。

| 批次类型              | 追加门禁                                                                                                                                                             | 判据要点                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 新包 / 包结构变动     | `pnpm walnut boundaries`、`lint:turbo-cache`、`lint:exports`、`lint:lockfile`、`syncpack:lint`、`check`                                                              | tags 非空且形态合法；`build.outputs` 显式；versioning.fixed 组锁步 |
| 契约值上收（S1）      | contract `test`（含 entries drift / dist-exports / 快照）、`pnpm walnut openapi:check` 零 diff                                                                       | 快照 `-u` 单独提交并逐条审；server 真源文件零字面量                |
| server 侧改动         | `lib-registration.drift.spec`、`alias-table.drift.spec`、`verify-build-assets`、`verify-deploy-stage`                                                                | 注册面与磁盘对账；产物与 stage 断言不受影响                        |
| admin 组件面（M1/M2） | `pnpm walnut check:bundle-budget`（若有）、`components.d.ts` diff 审阅、手动冒烟清单                                                                                 | 三处同步；静默断渲染只能靠冒烟                                     |
| 文档面（S6 / 本系列） | `pnpm walnut lint:docs-refs`、`lint:adr`、`lint:doc-ts`、`build:docs`                                                                                                | 包名 / 路径真实存在；ADR 形状；死链                                |
| 提交口径              | conventional commits，scope 用真实包名（`feat(contract)` / `feat(admin)` / `feat(client)` / `feat(docs)` 等）；新包 scope 未登记时按 commitlint 兜底口径走 `tooling` | 登记 scope 是独立小改动，不夹带进功能批                            |

## 8. 相关文档

- [Package 抽离调研](../industry-research/package-extraction-research.md) —— 现状盘点、业界样本与判据来源（姊妹篇）
- [架构地图](/content/monorepo/architecture) —— 「我要加 X，该放哪」的现行判据
- [ADR 0017 Package 重组](/content/adr/0017-package-reorganization) —— platform-any / platform-web 分组与 2026-12-01 追记
- [ADR 0022 后端 lib 分层与组合根](/content/adr/0022-backend-lib-layering-and-composition-roots) —— 不做清单与 M5 / M6 分层词汇的依据
- [ADR 0023 契约上收与路由门禁](/content/adr/0023-contract-uplift-and-route-parity-gates) —— 「按值迁 + re-export 壳」的方法来源
- [ADR 0007 后端 lib 不升包](/content/adr/0007-backend-libs-not-workspace) —— 两条后端红线的原始决策
- [前后端契约收口计划](/content/plans/contract-completion-plan) —— 契约面的上一轮收尾；本篇 S1 是它的按值延续
- [架构待办事项](/content/monorepo/architecture-todo) —— 架构债唯一真源（D19 等既成决策在此）

> 旧文档（`package-sinking-proposal.md`、ADR 0007 / 0017 / 0022、归档索引）的订正由独立任务负责，结果以落地后的文本为准；本篇不回写它们的正文。

## 追记（2026-12-03）：mobile/miniapp 新端批次接口

> 本节**只追加**：S / M / L 的既有条目、验收口径、勾选状态与决策 D1–D5 一律不改。

**执行真源**：apps/mobile-app（Vue 3 + Vite 构建 web 内核、Capacitor 打原生壳）与 apps/miniapp
（Taro + Vue 3 的微信小程序）相关的所有批次，唯一执行真源是
[mobile-miniapp-plan.md](mobile-miniapp-plan.md)（同目录）；选型依据见
[../industry-research/mobile-miniapp-selection-research.md](../industry-research/mobile-miniapp-selection-research.md)，
拓扑草案与本仓现状的完整映射见调研篇的
[2026-12-03 追记](../industry-research/package-extraction-research.md)。本篇只登记**接口**：哪些既有
条目会被新端改变语义、哪些继续有效、哪些明确不由新计划自动接管。已实施的短期与中期批次不因新端
重开。

**执行顺序补充（2026-12-03）**：桌面端壳已由所有者拍板为第一批次先行（更贴近现有 web 生态，壳选型专项另文）；本篇既有批次的语义与勾选状态不变。

### 与既有批次的交互点

| 既有条目                                                    | 类型   | 与新端的关系 / 归属                                                                                                                                                                                                                      |
| ----------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §1.1 抽包判据、§1.2 三类包准入                              | 判据   | 继续适用，新端建包不豁免。新端若引入小程序运行时这一平台形态，现有三类准入（platform-any / platform-web / UI 包）都没有对应位 —— 组归与准入的缺口由新计划先行定义，本篇不改既有三类                                                      |
| §1.3 不做清单：`@walnut/i18n` / `@walnut/security` 维持不建 | 红线   | 所有者已于 2026-12-03 重开 i18n 方向（ADR 0017 追记的「维持不建」红线在方向层面解除）：拆包方向已拍板，形态按 [i18n 跨端调研](../industry-research/i18n-cross-end-research.md) 推荐案评审后落，包建在共享层适配批；security 维持不建。   |
| §1.3 不做清单 / 校验策略：ADR 0016                          | 接口   | 新计划已拍板前端共享 Zod 层（独立 schemas 包，D8）：ADR 0016 是**后端**校验策略（class-validator 维持），不是全仓禁令，前端 Zod 层与之不冲突；其触发条件第 1 / 4 条由新端专项满足。包建在共享层适配批。                                  |
| §1.3 不做清单：Form / Table / CRUD / Tree 整体迁包          | 红线   | 新增前端消费方不改变红线。新计划已显式表态（D10）：新端表单 / 表格端内实现，**不触发** headless 拆分；不得以「第二个前端 app 已出现」为由默认启动（ADR 0037 Decision 4 的 2026-12-03 结论不变）                                          |
| L1 UI 包进阶                                                | 触发项 | 触发条件「≥2 前端消费方」在 mobile-app 的 web 内核消费四层 UI 包时成立；是否本轮做双条件 `exports` 由新计划判定，L1 的既有形态描述不改                                                                                                   |
| L2 api-client 包                                            | 触发项 | 触发条件「第二个前端 app」被新端满足，且 miniapp 不能走 axios 正是 L2 的形态动因：**api 层的跨端化由新计划接管**。L2 的既有前置（`BaseAPIType` 已解绑、迁 `@walnut/client/api/base`）继续有效                                            |
| L4 Form / Table headless                                    | 触发项 | 新计划已显式表态（D10）：**维持不启动**；新端表单 / 表格端内实现（mobile-app 可消费四层 UI 包基础能力，miniapp 用 Taro 生态组件）；触发制——未来 2+ 端出现同构表单规则的事实再重开 ADR 0037。ADR 0037 Decision 4 的 2026-12-03 结论不变。 |
| L3 / L5 / L7                                                | 触发项 | 均不触发：新端都是前端应用，不产生第二个 Node 产品、第二个 Nest 消费方，也不涉及对外发布                                                                                                                                                 |
| M4 包治理                                                   | 已实施 | 新包沿用同一套治理（`sideEffects` 判据、深路径说明符禁令、contract 注册面），新计划不另立门禁表                                                                                                                                          |
| M6 tag 三轴                                                 | 已实施 | 新端包必须落 `kind-*` / `platform-*` / `layer-*`。当前 platform 白名单只有 `platform-{any,web,node}`，小程序运行时没有对应取值 —— 新计划立项时先定取值、同步 `lint:turbo-cache` 的白名单，别让门禁先红                                   |
| §7 批次验收清单                                             | 门禁   | 新端批次沿用全批基线（`pnpm lint` / `pnpm types:check` / `pnpm test` / `pnpm prepush`）；新增门禁一律按架构地图的六步接线，不另立脚本与门禁表                                                                                            |

### 映射摘要（同调研篇追记，简化）

- api：不新建同义包——`@walnut/client`（`BaseAPI` 注入面）+ `@walnut/http`（axios 机制）+
  `@walnut/api-types`（生成物）已覆盖类型与机制；缺的是不与 axios 绑死的传输 adapter 缝隙。
- types / utils：`@walnut/types` 与 `@walnut/utils` 直接复用，后者受 ADR 0035 纯度准入。
- schemas：已拍板建独立包（前端共享 Zod 校验层）——ADR 0016 是后端校验策略（class-validator
  维持），不是全仓禁令；其触发条件第 1 / 4 条由新端专项满足。包建在共享层适配批。
- domain / config：当前不存在或内聚在 admin → 触发制。
- i18n：2026-12-03 已拍板拆包（重开 ADR 0017 追记的「维持不建」），形态按
  [i18n 跨端调研](../industry-research/i18n-cross-end-research.md) 推荐案评审后落，包建在共享层适配批。
- ui-web：即既有四层 UI 包（`@walnut/ui` / `@walnut/ui-composite` / `@walnut/ui-motion` /
  `@walnut/ui-plugin`），概念对应、不改名；ui-mini → 触发制新建。
- infra/native：触发制新建，且不属于 packages 抽离。

两篇的口径边界不变：本篇管既有批次的执行与验收，新端批次的「做什么、按什么顺序、怎么验」只在
[mobile-miniapp-plan.md](mobile-miniapp-plan.md) 里维护。
