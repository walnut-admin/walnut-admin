# Mini App 迁移决策记录（Taro → weapp-vite）

> 本文件由主对话（Agent 调度者）维护，记录迁移过程中的决策点。体裁不统一：D1–D15 多数含
> 「背景 / 候选 / 决策 / 理由」四要素，D8–D15 部分为简式登记；D16 起为大纲评审修订与逐批
> 偏差登记（D17–D21），只记非显然事实与处理，不重复完整四要素。供人工 review 用。
> 随迁移批次滚动更新，文末的补录条目反映最新状态。

- 日期基线：2026-12-09 深夜（全自主模式）
- 分支：`feat/weapp-vite-migration`（自 main@0fa15e9f 切出）
- 目标：`apps/miniapp` 从 Taro 4.3 全量迁移到 weapp-vite（wevu / Vue SFC 模式）

## 迁移完成状态（2026-12-10）

- **批次**：Batch 0–6 已全部提交。D1–D23 全部闭环（D12 按 `MIGRATION-PLAN.md` 的决策摘要
  补录在下方）；D24–D28 为后续调研 / 修复 / R1 落地记录 —— D24 待用户拍板，D25–D28 已落地。
- **L0（无 DevTools，已全绿）**：`wv prepare` / `wv build` / `wv analyze --budget-check`、
  两段 `vue-tsc`、ESLint、纯逻辑 vitest、`test:runtime` headless、主包体积门禁、`pnpm prepush`。
- **L1（2026-12-10 已验证）**：首页真实语言包请求（成功 / 失败态）、三个 tab 的真实切换、
  Wot UI 组件在 DevTools 中的渲染、`test:weapp` automator 9/9。登录页 UI 与三层守卫已验；
  **OPAQUE 登录本身仍不可用**（运行时 WebAssembly + 服务端 CAP / Sign / RT cookie 门槛，见 D24）。
- **开放问题**：生产 API 合法域名未定（`.env.production` 仍是占位）；appid 已配置为
  `wx9028775f9f42e6aa`，`urlCheck` 上线前改回 true；Wot UI 2.5.1 的对象形式
  `v-bind` 视觉降级（D20，2.5.1 未修，等上游）；headless 是否纳入 `pnpm test`（当前独立
  `test:runtime`）；`@weapp-vite/oxlint` / `@weapp-vite/oxfmt` 的 P2 试点；`wv dev` watch 链路
  尚未纳入 L0/L1 清单。`@walnut/http` 已上收 `platform-any`（ADR 0041），不再是开放项。
- **验收口径**：实现已完成，验收分层如上；批次判据保留在 `MIGRATION-PLAN.md`，不事后改写。
- **L1 回归步骤（本机已配好 DevTools）**：① 微信开发者工具扫码登录，设置 → 安全设置 →
  开启服务端口；② 起后端 `APP_PORT=3300 pnpm dev`（或构建时覆盖基址）；③
  `pnpm --filter @walnut/miniapp test:weapp`（无 DevTools 时整组优雅 skip）；④ DevTools 打开
  `apps/miniapp` 目录（不是 dist）手工核验首页请求三态 / 三 tab 切换 / 组件渲染无未注册标签警告；
  ⑤ 补 `wv dev` watch 链路的观察（当前不在 L0/L1 清单内）。

---

## D1 · 总体路线：weapp-vite + wevu（Vue SFC）

- 背景：用户拍板弃 Taro，选 weapp-vite。仓库文档已立项：`apps/docs/src/zh-CN/content/plans/dependency-security-longterm-plan.md` §4.3「Taro 退场清理清单」（D8，2026-12-08）。
- 候选方向：
  1. weapp-vite 原生模式（零运行时，Page/Component + WXML）
  2. **weapp-vite + wevu（Vue SFC 编译 + wevu 运行时）** ← 推荐
  3. 继续观望 Taro
- 决策：**方案 2**。理由：用户明确指定 WEVU 模式为官方主推；wevu 复用 Vue 3 响应式心智（`ref/computed`），与主仓 Vue3 技术栈心智一致；SFC 写法与 admin 端一致；官方为 SFC+wevu 提供一等公民支持（模板、volar、lint 预设）。原生模式仅作为个别极简页面的逃生舱（两种写法官方允许同仓混用）。
- 关键事实修正：调研确认「WEVU」不是一个独立于 Vue3 的模式，而是 wevu 运行时（非 vdom、快照 diff + 最小 setData）；`.vue` 是编写格式，运行期必须配 wevu。即 **SFC + wevu = 用户所说的 WEVU 模式**。
- 版本锚点：`weapp-vite@7.13.0` + `wevu@7.13.0`（严格同版本，catalog 钉精确版本，不带 `^` 漂移——官方周更节奏下锁版是纪律）。

## D2 · 旧 Taro 代码处置：直接移除，新骨架重建

- 背景：既有 miniapp 只有 Taro 框架壳 + 1 个自证页（~300 行），无任何业务。用户确认：「Taro 直接移除就可以了……现在 Mini APP 只有一个 Taro 的框架，里面没有任何内容」。
- 候选方向：新骨架重建（推荐）/ 全量逐页搬迁 / 探索后再定。
- 决策：**新骨架重建**。旧页面仅作「共享包接入方式」的参考（http 信封解包、contract 消费方式），业务页面零搬迁成本。
- 按用户要求，新骨架 demo 包含：tabBar 多 tab、首页、真实网页请求（打后端接口）、组件库组件演示。

## D3 · Taro 及 catalog 适配的移除时机：验证通过后统一移除

- 候选方向：新骨架验证通过后统一移除（推荐）/ 开工即移除（尽早清依赖，但新旧并存期间门禁风险高）。
- 决策：**新骨架验证通过后统一移除**（用户在开工问卷中的选项）——新 weapp-vite 骨架构建/类型/测试跑绿后，在收官批次按 `dependency-security-longterm-plan.md` §4.3 清单统一删除 Taro 依赖、catalog/overrides/publicHoistPattern/allowBuilds/audit.ignore 等全部适配痕迹；投影文件（osv-scanner.toml / audit-baseline.json / dependabot-triage-rule.txt）用 `pnpm walnut security:reconcile` 再生，不手改。
- 注意：期间新旧短暂并存时，仓库门禁（audit:check、dedupe:check、prepush）必须始终可过。
- 主对话核对过的待删面（pnpm-workspace.yaml 实测行号，供实施批次引用）：
  - `minimumReleaseAgeExclude` Babel 批次 `:15-31`（建 miniapp 时的临时豁免，整段删）
  - `trustPolicyExclude` `detect-port` `:57` 附近、`rollup` `:62` 附近（Taro 链专属）
  - `publicHoistPattern` `'@tarojs/taro-loader'` `:94`
  - overrides：`adm-zip` / `decode-uri-component` / `glob@10.2.6` / `html-minifier` / `serialize-javascript` / `swiper` / `postcss` / `launch-editor` / `shell-quote` / `websocket-driver` / `webpack`（后五个需先确认无其他消费者再删）
  - `allowBuilds`：`'@tarojs/binding': false` / `'@tarojs/cli': false`
  - catalog：`@tarojs/*` 10 键 + `babel-preset-taro` + `css-loader` / `style-loader` / `tsconfig-paths-webpack-plugin` / `vue-loader`（保留 `vue` / `@vue/compiler-sfc` / `vue-tsc` / `vitest`）
  - `audit.ignore` 中 Taro 专属条目（以 security:reconcile 再生投影为准）
- （本条中的行号与包数为 2026-12-09 读数快照，随批次变动后不再维护；`@vue/compiler-sfc` 已在 Batch 5 随退场删除。）

## D4 · UI 组件库：Wot UI（`@wot-ui/ui`，钉 2.3.2；2026-12-10 升至 2.5.1，见 D22）

- 背景：用户倾向 Wot UI（更现代化），备选 Vant。
- 调研事实：
  - Wot UI v2（`@wot-ui/ui`）活跃（2026-12-02 发 2.5.1），weapp-vite 官方提供 `WotUiResolver` 集成页（vite.weapp.dev/integration/wot-ui.html），但**实验性且钉 `@wot-ui/ui@2.3.2`**（其他版本不承诺）。
  - Vant Weapp `@vant/weapp` 1.11.7 已 **26 个月无发版**（2024-10 至今），维护休眠，不建议新项目采用。
  - TDesign 为最稳备选（腾讯背书、月更），但无 Vue props 类型与原子 CSS 预设。
- 候选方向：Wot UI（用户倾向+官方适配）/ TDesign（稳定优先）/ Vant（否决）。
- 决策：**Wot UI，钉 2.3.2**。理由：用户明确倾向；官方 `WotUiResolver` + `weapp.uniApp.include` 兼容层文档齐全；组件量 80+；CSS 变量主题；`@wot-ui/unocss-preset` 的存在证明其原子 CSS 友好。
- 风险登记：① 兼容层锁 2.3.2，主线 2.5.1，升级需自行验收；② 只承诺微信 + Web 端；③ uni-app 方言转换属实验能力。缓解：业务代码集中封装 `wd-*` 的使用面，未来可替换。
- 注意（官方文档明确）：Wot UI 是 uni-app Vue SFC 组件库，经 `WotUiResolver` 自动按需注册 + `weapp.uniApp.include` 方言转换接入——**这是实验通道，与「原生小程序组件库直接进 miniprogram_npm」是两条不同的路**。若实施中发现兼容层不稳，降级备选为 TDesign（原生组件、`TDesignResolver`），届时更新本记录。

## D5 · CSS 方案：Tailwind CSS 4（官方内置），UnoCSS 不引入小程序端

- 背景：主仓 Web 端用 UnoCSS；weapp-vite **只内置 Tailwind 适配**（`weapp.tailwindcss` 配置段 + 内置 `weapp-tailwindcss`），官方明确「首期不内置 UnoCSS adapter」，仅预留 `weapp.compilerPlugins` 协议（自己写 provider 工作量大）。
- 候选方向：
  1. **Tailwind 4（官方内置）** ← 推荐
  2. 自研 UnoCSS compilerPlugin（1~2 天 spike，风险不可控）
  3. 纯手写 WXSS
- 决策：**方案 1**。理由：官方唯一内置路径、零适配成本；与 UnoCSS 同属原子 CSS 理念，写法相通（用户认可「底层是一样的」）。设计 token 用 CSS 变量承接，Tailwind `@theme` 可直接映射 Wot UI 的 `--wot-*` 变量，实现「组件库与原子类共享同一套变量」。主仓 Web 端 UnoCSS 不动，小程序端 Tailwind——按端分工，不追求统一。
- 备忘：若未来强烈要求 UnoCSS 统一，走 `weapp.compilerPlugins` 自研 provider 立项。

## D6 · 请求层：axios 复用，走官方 `@wevu/web-apis` 桥接

- 背景：用户要求复用主仓类型化请求层与 axios 生态；小程序原生无 XHR/fetch。
- 调研事实：weapp-vite 官方方案是 `@wevu/web-apis`（提供 fetch/XHR/AbortController/URL 等 polyfill）+ 编译期 `weapp.appPrelude.webRuntime` 注入（`mode: 'usage'`）；文档点名支持 axios / socket.io-client / graphql-request。**不需要**第三方 `axios-miniprogram-adapter`。
- 候选方向：
  1. **复用 `@walnut/http`**（packages/platform-web/http 的 Axios 类 + 拦截器 + cache/cancel/throttle adapters）
  2. miniapp 内实现同形 HttpClient 接缝（现状做法，Taro.request → 现换 axios）
  3. 抽共享 http-core 包
- 实测核查（主对话完成）：`@walnut/http` 源码直消费（exports `"./*": "./src/*.ts"`）、无 DOM 耦合（window/document/localStorage 仅测试文件命中）、crypto 相关只是类型声明字段。唯一阻碍是 turbo boundaries：它是 `platform-web` tag，miniapp 是 `platform-mini`。
- 决策（D6 改判，2026-12-09 大纲评审后定稿）：**本期 miniapp 直接使用 axios + `@wevu/web-apis`，不引入 `@walnut/http`**。
  - 论据（大纲评审复核确认）：① `@walnut/http` 是 `platform-web` tag，`platform-mini` allow 表只放 mini/any，直接依赖会被 `pnpm walnut boundaries` 判红；② 只改 tag 不可行——`check-turbo-cache.ts` 的 `platform-tag-matches-dir` 规则要求 `packages/platform-web/*` 必须声明 `platform-web`，改 tag 等价于把整包搬到 `packages/platform-any/http`，牵动 ADR 0017、check-cycles 路径映射、knip、docs，属独立架构批次；③ `@walnut/http` 的 Axios 类只是 `axios.create` + 拦截器挂载点，不含小程序需要的信封解包，旧 `http-client.ts` 已把信封逻辑做成纯函数，复用收益很小。
  - 落点：`src/http/http-client.ts` 保留纯逻辑接缝（HttpRequestFn 注入 + 信封解包）；新增 `src/http/axios-client.ts` 只做传输适配；`weapp.appPrelude.webRuntime`（mode: 'usage'）让 axios 拿到 fetch/XHR 注入。
  - 长期方向：若未来多个小程序端需要共享拦截器/adapter 链，或产品侧坚持统一请求层，另立 ADR 评估把 `@walnut/http` 搬到 `packages/platform-any/http`（或拆 http-core），独立批次执行；**不允许**用放宽 `platform-mini` allow 表的方式换取复用。
- 已知边界（登记给实施 Agent）：`onUploadProgress`/`responseType: 'arraybuffer'`/超时中断属「文档未承诺」项，demo 不依赖它们；`AbortController` 钩子注册必须在 setup 同步阶段。
- **2026-12-10 已上收（上面的「长期方向」执行完毕，用户拍板）**：`@walnut/http` 从 platform-web 搬到 `packages/platform-any/http`（tag 改为 `kind-lib` + `platform-any`，目录组与 tag 由 `platform-tag-matches-dir` 机械对齐），决策全文见 [ADR 0041](../../apps/docs/src/zh-CN/content/adr/0041-http-uplift-to-platform-any.md)。miniapp 因此新增 `@walnut/http: workspace:*` 依赖并**删除**本地 `src/http/axios-adapter.ts` 与 `src/http/url.ts`：
  - `src/http/axios-client.ts` 改为 `new Axios({ originalConfig: { baseURL: VITE_MINIAPP_API_BASE_URL, validateStatus: () => true }, transformers: { responseInterceptors } })`——实例与拦截器挂载点来自 `@walnut/http`，信封解包仍由本端注入；
  - `src/http/http-client.ts` 只保留 `MiniAppHttpError` / `HttpClient` 结构接口 / `unwrapEnvelope`（纯逻辑，单测不加载 axios 与微信全局）；
  - URL 拼接交给 axios 的 `baseURL` + 相对路径语义（原先 `joinApiUrl` 的职责），API 模块仍只产出 contract 相对路径。
  - 上面「直接使用 axios + 不引入 `@walnut/http`」的落点**已被本条取代**；`@wevu/web-apis` 的 Web Runtime 注入方式不变。

## D7 · Node/pnpm 版本：已满足，无需动作

- 调研 agent 初报 weapp-vite engines（`^22.23.4 || ^24.22.1 || >=26.12.1`）疑似与本仓冲突；**求证后推翻**：根 `package.json:66` 与 `apps/miniapp/package.json:59` 已是 `node >=24.22.1`，pnpm 12.26.0 >= 12.11（支持 `skills.dirs`），本地 Node v24.23.0。无冲突，无动作。
- 教训记录：调研报告曾引用 AGENTS.md 旧快照「Node >= 24.15.0」——已过时，非仓库现状，无需改文档。

## D8 · 保留 `@weapp-vite/miniprogram-automator`（现状已用）

- 仓库唯一在用的 weapp-vite 生态包就是它（catalog `pnpm-workspace.yaml:884` 1.5.8，e2e automator 冒烟），调研确认它不是 Taro 资产，且官方清单标注「迁移后保留」。用户印象中的「已在用 weapp-vite 生态的包」即此（注：它是自动化客户端，不是 auto-release——weapp-vite 生态**不存在** auto-release 包，发版走 `wv upload`）。

## D9 · Rust 工具链适配：延续 oxlint + oxfmt，WXML/WXSS 用官方补齐包试点

- 调研事实：上游 oxlint 不 lint Vue 模板、oxfmt 0.77+ 才原生格式化 .vue；weapp-vite 官方提供 `@weapp-vite/oxlint`（miniProgram/wevu 预设）与 `@weapp-vite/oxfmt`（WXML/WXSS/WXS 格式化 CLI `weapp-vite-format`）。
- 决策：
  - TS/Vue/JSON 的格式化与 lint 仍归仓库现有 oxlint + oxfmt + ESLint 链（纪律 12 不动）。
  - `.wxml/.wxss/.wxs` 的格式化交给 `@weapp-vite/oxfmt`（`weapp-vite-format --write`），lint 规则引 `@weapp-vite/oxlint` 的 `wevuRecommended` 预设。
  - `@weapp-vite/eslint` 的模板规则（`wevu/no-unsupported-template-feature` 等）视实施摩擦决定是否引入。
- 风险登记：`@weapp-vite/oxfmt` 文档对齐 oxfmt 0.73，本仓 oxfmt 版本更新，接入前先 `--check` 试跑对比，冲突则只让它管 WXML 家族。

## D10 · 验证策略（今晚无微信开发者工具）

- 分层（来自官方验收文档）：
  - L0（今晚可做，无需 DevTools）：`wv prepare` + 类型检查 + `wv build` + `wv analyze --budget-check` + vitest（含 `weapp-vite/test`/`@mpcore/vitest` headless 运行时测试，如可行）。
  - L1（明天，用户配好 DevTools 后）：`wv screenshot` / automator e2e 冒烟回归。
- 决策：今晚做到 L0 全绿；automator e2e 保留并适配新产物路径，明天回归。不给用户留下「未验证的运行时行为」的模糊表述，README 里明确标注哪些验证待 DevTools。

## D11 · 发版链路：不用 `--bump`，沿用仓库 fixed versioning

- 调研事实：`wv upload --bump` 走 `npm version --workspaces=false`，不同步 pnpm-lock，与本仓 `versioning.fixed` 组锁步纪律冲突。
- 决策：上传一律 `wv upload --uv <version> --desc <changelog>` 显式传版本；版本演进仍由 `pnpm release` 统一管。CI 上传（远期）需微信上传密钥 + IP 白名单，本期不配置。

## D12 · 工作流：主对话调度，每批「详细计划 → 实施 → review → 细粒度提交」

- 背景：迁移跨依赖、构建、UI、测试、清理五个面，单批改动量大，容易把「功能迁移」与「Taro 清理」混在同一提交。
- 决策：主对话只做调度 / 分发 / 总结 / 核验；探索、调研、实施、写批次明细全部派 Agent。能并行的 Agent 尽量并行，避免文件冲突。每个 Batch 结束跑该批验收 + `pnpm prepush`，按提交切分建议拆成细粒度 commit，保持工作区干净。
- 理由：细粒度提交让回退与 review 按面进行；批次验收保证任何时刻门禁不因 miniapp 变红。
- 决策原则：怎么现代化、怎么架构成熟、怎么贴合仓库既有设计就怎么选；所有决策记录到本文件，供用户早间 review。

## D13 · 包名与目录：不改名，保持 `apps/miniapp` / `@walnut/miniapp`

- 背景：迁移可以顺带改名（如 apps/mp），但牵连面调研显示改名会触发 commitlint scope、versioning.fixed 组成员（`pnpm-workspace.yaml:311`，有机械校验）、release 归属等多处联动，且 miniapp 内无业务内容、名称语义不受框架影响（miniapp 描述的是「应用形态」不是「构建器」）。
- 候选方向：保持 apps/miniapp（推荐）/ 改名 apps/mp 或 apps/weapp。
- 决策：**不改名**。理由：零联动收益、规避 versioning fixed 组与 scope 校验的机械红；weapp-vite 是构建器选择，不影响「微信小程序应用」这个语义。

## D14 · 共享包接入方式：删除 Taro 双层 hack，改用 Vite 原生 `resolve.conditions`

- 背景：Taro 不认 package.json `exports` 的 `source` 条件，现状用「`compile.include`(realpathSync) + webpackChain alias 到包内 src」两层 hack（`apps/miniapp/config/index.ts:26-141`）。weapp-vite 基于 Vite 8，resolver 支持 `resolve.conditions: ['source']`。
- 决策：迁移后删除 alias/include hack，配置 `resolve.conditions: ['source']` 直接消费 workspace 包源码（contract/types/utils/http 同一方式）。**P0 spike 验证**：主入口 + 子路径 export（`@walnut/utils/sign-raw`）都能解析到 src、产物无 TS 残留、pnpm symlink 下行为正确。失败降级：保留 alias 方案（在 weapp-vite 的 resolve.alias 里做）。

## D15 · CI 策略：CI 继续不构建 miniapp（保持现状）

- 调研事实：ci.yml 的 build job 只构建 server/admin，miniapp 质量门靠 turbo lint/types/test --affected 间接覆盖。迁移不改变这个格局。
- 决策：保持现状；`wv build` 作为本地 prepush/批次验收判据，不进 CI（避免 CI 需要装微信生态依赖与延长时长）。远期如需 CI 构建（如上传自动化）另立项。

## D16 · 大纲评审修订（2026-12-09 深夜，评审 Agent 结论：需修订后通过）

- 评审发现 1×P0 + 10×P1 + 12×P2，全部采纳修订（P2 择要）。关键项：
  - **P0 Babel override 冲突**：仓库全局 override `@babel/core: 7.29.17` 会把 weapp-vite 依赖的 Babel 8（^8.1.4）强制降级。决策：Batch 0 新增 S11 spike，把 override 改 scoped 写法（如 `@babel/core@^7`），让 compodoc 链保持 7.29.17、weapp-vite 链解析 8.x。这是仓库 workspace 配置的实质改动，已纳入 Batch 0 验收。
  - **ESLint 宏全局**：`defineAppJson`/`definePageJson` 等编译宏与 `wx` 全局会让现有 ESLint 报 no-undef。决策：`@weapp-vite/eslint` 的 wevu 预设从 P2 提前到 Batch 1 必装（D9 的 P2 定位只保留给 oxlint/oxfmt 补齐包）。
  - **本地组件注册**：小程序组件注册走 JSON `usingComponents`（`definePageJson` 宏），import 不生成注册。决策：`PageShell` 等本地组件用 `definePageJson({ usingComponents })` 注册——这与「显式 import」纪律不冲突（注册是构建期 JSON 行为）。
  - **minimumReleaseAge 闭包**：传递依赖（Babel 8 系、weapp-tailwindcss 等）也可能被 24h 龄期拦截。决策：被拦即停止并报告，不得自行加豁免。
  - **http 层改判**：见 D6 改判。
  - 其余：rimraf 显式声明、runtime 测试独立 vitest 配置、dev/prod 验收改环境变量驱动、prepush 门禁每批必跑、wevu 进 knip 临时 ignore、security:reconcile 在线核对标注凭据条件、P2-1/4/6/10/11 修正。
- 评审还确认了批次的依赖顺序、commit 切分、降级路径设计「基本正确」，Wot UI 兼容层仍是最高风险项（S3 spike 一票决定降级 TDesign 与否）。

## D17 · Batch 0 P0 spike 结论（2026-12-10，L0 无 DevTools）

- 环境：Node v24.23.0 / pnpm 12.26.0 / Windows 10 Git Bash。spike 工程在 `apps/miniapp/spike/`（整体 gitignored），独立 `spike/dist`、`spike/dist-s9`，未覆盖旧 Taro 的 `apps/miniapp/dist`；构建验证后随 Batch 1 删除。
- wv 7.13.0 的 CLI 实测：`build/prepare/analyze` 都支持 `-c/--config`；`--config` 相对**位置参数 root** 解析（不是相对 cwd）。在 `apps/miniapp` 下执行 `wv prepare spike --config spike/weapp-vite.config.ts` 会去找 `spike/spike/weapp-vite.config.ts` 并失败；正确是 `wv prepare spike --config weapp-vite.config.ts`，或 `cd spike` 后 `wv build --config weapp-vite.config.ts`。

| #   | 结论                      | 证据（命令 / 关键输出）                                                                                                                                                                                                                                                                       | 降级选择（未触发时记主路径）                                                                                                                                                                              |
| --- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | 通过                      | `wv build` exit 0；`grep -rn "@walnut/contract\|@walnut/utils" spike/dist --include=*.js` 无外部 require（仅一条 source 注释）；`spike/dist/pages/home/index.js` 含编译后的 `zh_CN` 与 `stripApiPrefix("/w/v1/locale", "w", 1)`，证明吃的是 `src` 而非 `dist`                                 | 主路径 `resolve.conditions: ['source', ...defaultClientConditions]` 成立，不启用 alias 折衷                                                                                                               |
| S2  | 通过                      | `wv prepare` + `vue-tsc --noEmit -p spike/tsconfig.json` exit 0；故意探针 `navigationBarTitleText: 123` 报 `TS2322`，宏类型未退化为 any                                                                                                                                                       | 手写 tsconfig 为类型入口；**不 adopt** 生成 solution（见 S5）。注意 `vueCompilerOptions.lib: "wevu"` 会让 `<view>` 报 `TS2339`，必须删掉，只留 `plugins: ['weapp-vite/volar']`                            |
| S3  | 通过                      | `wv build` exit 0；`dist/pages/components/index.json` 的 `usingComponents` 有 `"wd-button": "/weapp_vite_external/@wot-ui/ui/components/wd-button/wd-button"`；该目录含 js/json/wxml/wxss，`wd-button.json` 再登记 `wd-icon` / `wd-loading`                                                   | 保留 `@wot-ui/ui@2.3.2` + `WotUiResolver` + `weapp.uniApp.include`；不降级 TDesign                                                                                                                        |
| S4  | 通过                      | `dist/app.wxss` 有 `.p-4 { padding: calc(var(--spacing) * 4) }`、`.text-sm { font-size: var(--text-sm) }`，变量 `--spacing: 8rpx`、`--text-sm: 28rpx`                                                                                                                                         | Tailwind 4.3.5 + `rem2rpx` 保留；注意 `weapp.tailwindcss.cssEntries` 指定的 CSS 必须进了构建图（本 spike 在 `app.vue` 里 `import './app.css'`，否则报 `CSS entries must be imported by the build graph`） |
| S5  | 降级（保留手写 tsconfig） | 生成 `.weapp-vite/tsconfig.shared.json` 有 `strict` / `erasableSyntaxOnly`，但 `tsconfig.app.json` 把 `lib` 设为 `ES2023 + DOM`、`target: ES2023`，且没有 `noUncheckedIndexedAccess`；仓库 `@walnut/tsconfig/ts.json` 是 ESNext、无 DOM、含 `noUncheckedIndexedAccess` + `erasableSyntaxOnly` | 保留手写 `tsconfig.json`（extends 仓库预设，`include` 加 `.weapp-vite/**/*.d.ts`），不 adopt 生成的 solution                                                                                              |
| S6  | 通过（构建级）            | `wv build` exit 0；axios 打进 `dist/pages/home/index.js`（无 `require('axios')`）；`dist/weapp-vendors/common.js` 含 23 处 `XMLHttpRequest`、`fetch()`、`AbortController`、`ReadableStream`                                                                                                   | `weapp.appPrelude.mode: 'usage'` + `webRuntime: true` 保留；真实请求留 L1 DevTools 实测，失败再退 `wx.request` 薄 adapter                                                                                 |
| S7  | 通过                      | `wv prepare` / `wv build` / `wv analyze --budget-check` 全部 exit 0；`dist/app.json` + `dist/pages/**` 存在（主包 676 KB）；`wv build --mode staging` 产物为 `buildMode = "staging"` 且 `.env.staging` 的 `https://staging.example.com/w/v1` 进入产物                                         | `--mode` 确认透传；体积门禁继续用自有 `check-main-package-size.ts`，`analyze` 作为辅助判据                                                                                                                |
| S8  | 通过                      | `.weapp-vite/auto-import-components.json` 仅 `{"wd-button": "@wot-ui/ui/components/wd-button/wd-button.vue"}`；`components.d.ts` 仅注册 `WdButton`；无 API 自动导入生成物；页面 `ref` 与 `definePageJson` 全显式 import                                                                       | 保留 `autoImportComponents`（仅组件注册），不关闭                                                                                                                                                         |
| S9  | 通过                      | `vitest run --config vitest.s9.config.ts` 1/1 通过；`buildTestArtifact({ cwd, configFile, outDir: 'dist-s9' })` + `createTestProject` + `renderPage('/pages/home/index')` 找到 `spike home` / `zh_CN`                                                                                         | headless 可行，Batch 4 建 `vitest.runtime.config.ts`；必须从 `weapp-vite/test` 取 re-export（`@mpcore/test` 是传递依赖，`hoist: false` 下直 import 解析失败）                                             |
| S10 | 通过（静态判断）          | `ls spike/dist/project.config.json` 不存在（weapp-vite 不往产物复制 project.config）；`spike/project.config.json` 的 `miniprogramRoot: "dist/"`                                                                                                                                               | 新 e2e 必须打开项目根 `apps/miniapp`，由 DevTools 按 miniprogramRoot 找产物；现 `test/weapp.e2e.spec.ts` 的 `PROJECT_PATH`（旧 Taro 指向 dist）到 Batch 4 改                                              |
| S11 | 通过                      | `overrides` 改为 `'@babel/core@^7': 7.29.17`；lock 并存 `@babel/core@7.29.17` 与 `8.1.5`；`pnpm -C apps/miniapp why @babel/core` 显示 2 版本（7.29.17 = Taro/miniapp 直连，8.1.5 = weapp-vite 链）；`wv build` 与旧 `build:weapp` 均 exit 0                                                   | selector 按声明范围分域成立，不把 Babel 8 钉回 7.x                                                                                                                                                        |

S11 补充证据：pnpm 12 的 `pnpm -C apps/server why @babel/core` 是**全 workspace** 视角（会连带列出 miniapp 的 8.1.5），不能直接读成 server 闭包。用锁文件 importer 闭包遍历复核：从 `apps/server` 可达 1377 个 snapshot，`@babel/core` 可达 **0 个**（`@compodoc/compodoc@2.0.0` 已不依赖 Babel），server 侧不受这次分域影响；原 override 注释里“compodoc → preset-env”的链路描述已过时，随 Batch 5 清理。

**依赖实际解析版本**（`pnpm install` 后逐包读 `node_modules/*/package.json`）：`weapp-vite 7.13.0`、`wevu 7.13.0`、`@wot-ui/ui 2.3.2`、`@wevu/web-apis 1.6.0`、`tailwindcss 4.3.5`、`sass 1.108.2`、`miniprogram-api-typings 5.3.1`、`rimraf 6.1.4`、`@weapp-vite/eslint 0.3.8`；另补 `vite 8.4.0`（配置里 `import { defaultClientConditions } from 'vite'` 必须能直解析）与 `axios 1.21.1`（D6/S6）。全部目标版本发布均已超过 `minimumReleaseAge` 24h（weapp-vite / wevu / @wevu/web-apis / @weapp-vite/eslint 为 2026-12-02 发布）。

**本批新增的仓库级配置（请 review）**：

1. `trustPolicyExclude` 增 `'@vercel/detect-agent@1.2.7'`：weapp-vite 的传递依赖，1.2.3 及更早由 vercel-release-bot 发布且带 npm provenance，1.2.4 起改由 GitHub Actions OIDC 发布但 registry 无 attestations，pnpm `no-downgrade` 判成 possible package takeover。只豁免这一个精确版本，策略本身不关；它只在 weapp-vite CLI 构建期做环境探测，不进产物。
2. `publicHoistPattern` 增 `sass`：`@vue/compiler-sfc` 在 `<style lang="scss">` 分支从自己的 `.pnpm` 共享 store 位置 `require('sass')`，不会走到 `apps/miniapp/node_modules`；Wot UI 的 scss 组件构建报 `Cannot find module 'sass'`。公开提升只修解析位置，不放宽全局 hoisting。
3. `apps/miniapp/package.json` 比大纲多两条直接依赖：`vite`（配置导入 `vite` 的 `defaultClientConditions`；官方 manual-integration 也把它列为 -D 安装项）与 `axios`（D6/S6 要求）。其余新增按官方模板分置：`@wot-ui/ui` / `@wevu/web-apis` 进 dependencies，`weapp-vite` / `wevu` / `tailwindcss` / `sass` / `miniprogram-api-typings` / `rimraf` / `@weapp-vite/eslint` 进 devDependencies。
4. 大纲 §6.2 的 `vueCompilerOptions.lib: "wevu"` 实测会导致原生标签全部 `TS2339`，Batch 1 写 tsconfig 时删掉该项（只留 volar 插件）；§6.5 的 `app.vue` 需要显式 `import './app.css'`（或等价 style 引用），否则 `weapp.tailwindcss.cssEntries` 报“未进构建图”。
5. `format:check` 在**当时**的分支 HEAD 上曾因 `MIGRATION-PLAN.md` / `MIGRATION-DECISIONS.md` 未格式化而红（与本批依赖改动无关）；Batch 6 已统一格式化，当前 `format:check` / `pnpm prepush` 绿。
6. `pnpm dedupe` 被执行一次：weapp-vite 引入的 `rolldown@1.3.4` / `rollup@4.70.1` 等新解析让旧副本可去重，`dedupe:check` 由红转绿；这是新依赖的必要锁步，不是主动升级。

**遗留到后续批次**：S6 的真实请求（L1 DevTools）、S10 的 automator 路径改写（Batch 4）、Wot UI 兼容层的运行期验收（L1/Batch 3）。除此之外 S1-S11 均无阻塞项。

---

## D18 · Batch 1 实测行为约束与批注（2026-12-10，review 后补录）

Batch 1（weapp-vite 骨架）实施与评审期间实测出三条**非显然的框架 / 生命周期约束**，后续批次按此执行，不要再试错：

1. **组件 SFC `<style>` 不产出组件 wxss**：`PageShell` 的样式放同级 `index.wxss` 是必需写法。
   实测：组件 SFC 内写 `<style>` 时 `wv build` exit 0，但 `dist/components/PageShell/` 下没有任何
   `.wxss`，全产物也搜不到对应规则（样式被静默丢弃）；同级 `index.wxss` 会被正常发射（实测 5 条
   规则）。页面级 SFC `<style>` 不受影响（页面 wxss 正常产出）。
2. **barrel 导入组件会丢 slot 元数据**：页面必须直接 `import .../PageShell/index.vue`，**不要**
   改成 `import ... from '@/components/PageShell'`（barrel re-export）。实测：经 barrel 导入时
   页面 WXML 缺少 `vue-slots="{{ {default:true} }}"`；直接 `.vue` 导入时该属性存在。`vueSlots` 是
   wevu 运行时（`WEVU_SLOT_NAMES_PROP`）生成 slot 代理的依据，缺失后 `<slot />` 收不到页面内容；
   显式 `usingComponents` 不能补回该元数据。`PageShell/index.ts` 保留为纪律 8 的导出面，仅供类型 /
   公共面用途，页面不要消费它。
3. **`test:runtime` 与 `vitest.runtime.config.ts` 同生命周期**：Batch 1 不建脚本（已从
   `package.json` 移除）；Batch 4 建 headless 配置时一起加回。S9 已通过，Batch 4 按主路径落地；
   若届时失败，则两者都不建，避免门禁指向空配置。

**批注（不属于行为约束，但需在 review 时看得见）**：

- **docs-refs 豁免**：`tooling/scripts/src/ci/check-doc-refs.ts` 的 `ALLOWED_MISSING_PATHS` 新增的是
  「Batch 1 已删除的 Taro 路径」的机械登记（`apps/miniapp/config/`、`babel.config.json`、
  `src/app.ts`、`src/http/taro-client.ts`、`spike/` 等），理由写在条目里；`MIGRATION-PLAN.md` 按
  Batch 6 约定保留为历史大纲，不改写其「迁移前现状」叙述。
- **knip 整体红**：`pnpm walnut knip` 当前退出码 1，红项全部来自 `apps/admin` 的既存问题
  （`nanoid` / `@iconify/vue` / `@types/markdown-it` / `getDictTarget`）与仓库级 unlisted binaries，
  与本批无关；miniapp 段零发现（只有 `.css` / `.scss` / `.sass` 的 compiled-extension hints）。
  Batch 1 的 knip 验收按「miniapp 无新发现」判定。

---

## D19 · Batch 2 事实登记与评审修复（2026-12-10，实现后补录）

Batch 2（共享契约、请求层与构建期 env）落地与评审期间确认的**非显然事实**，后续批次按此执行：

1. **`wv build` 默认 production mode**：不带 `--mode` 时读取 `.env.production`（占位域名
   `https://<your-domain>/w/v1`），`.env` 的开发地址只在 `wv dev` / `--mode development` 下生效；
   构建命令上的同名环境变量优先级最高。因此本地在 DevTools 里联调有两种方式：`wv dev`，
   或 `VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3300/w/v1 pnpm build:weapp`。plain
   `build:weapp` 的产物带占位域名是**预期行为**，不是缺陷（README 在 Batch 6 写明）。
2. **axios-adapter 拆分的理由**：`toAxiosRequestConfig` / `parseResponseBody` /
   `toHttpResponseLike` 是不接触 axios 实例与任何运行期全局的纯映射，单独成模块后单测
   不加载 axios（也不加载微信全局），符合 D6 §1.4 第 4 条；`axios-client.ts` 是唯一 axios
   接触点，回退到 `wx.request` 薄 adapter 时只换这一个文件。
3. **`validateStatus` 语义修复（评审 P1）**：axios 默认只 resolve 2xx，4xx/5xx 会抛
   `AxiosError`，绕过 `http-client.ts` 的 `MiniAppHttpError` / 状态码兜底。axios 实例改为
   `validateStatus: () => true`，让非 2xx 也映射成 `HttpResponseLike`，错误码语义统一由
   纯逻辑层判定（与旧 `wx.request` 接缝一致）；新增 `src/http/axios-client.test.ts`
   （`vi.mock('axios')`）证明非 2xx 返回 `statusCode` 而非抛 `AxiosError`。
4. **knip 的 `ignoreDependencies` 与 import 边脱节，留 Batch 4 收口**：Batch 2 后
   `axios` / `@walnut/types` / `@walnut/utils` / `wevu` 都已有真实 import 边，`pnpm walnut knip`
   会输出「Remove from ignoreDependencies」配置提示（不是错误；退出码 1 仍来自 admin 的
   既存问题）。Batch 4 完整改写 miniapp 段时删除这些条目，并更新 `wevu` 的过时注释
   （它现在由首页静态 import，不再是「运行期注入、无静态边」）。
5. **本批顺手收口**：首页探针注释去掉 Taro 字样（Taro 零命中判据）；删除
   `check-doc-refs.ts` 中已随本批落地的 `apps/miniapp/.env` / `apps/miniapp/src/api/locale.ts`
   两条路径豁免；`url.test.ts` 首个用例标题改为与通用测试夹具一致的表述。

---

## D20 · Batch 3 偏差登记与评审修复（2026-12-10，实现后补录）

Batch 3（Wot UI、Tailwind 4 与 demo 页面）落地与评审期间确认的偏差与处理，后续批次按此执行：

1. **Wot UI 2.3.2 兼容层的对象 v-bind 限制**：`wd-button` / `wd-switch` 源码用
   `<wd-loading v-bind="customLoadingProps">`（`node_modules/@wot-ui/ui/components/wd-button/wd-button.vue:44`、
   `wd-switch/wd-switch.vue:14`）。weapp-vite 构建时明确警告「小程序暂不支持对象形式 v-bind，已忽略该对象绑定」，
   产物退化为无 props 的 `<wd-loading />`：`customSpinnerClass` / `inheritColor` / `type` 丢失，
   loading spinner 视觉降级（默认 28px、主色蓝、无按钮内边距），但按钮点击拦截与加载态文案不受影响。
   处理：demo 首页刷新按钮改用 `:disabled` + 「加载中…」文案，不再依赖 Wot UI 的 loading 视觉；
   `wd-switch` 演示未使用 loading。该 WARN 仍会因 Wot UI 组件源码存在，属于实验兼容层已知限制，
   不通过改页面消除；彻底修复需等上游或 Batch 5 评估 patch。
2. **contract 无版本常量**：`@walnut/contract` 没有导出的版本常量，`pages/profile` 改为展示实际导出的
   `SystemEndpointRoutes.LOCALE_MESSAGE` / `Locale` / `WalnutAdminConstAppResponseCode.SUCCESS`。
   计划里「版本常量」字面项不再追求，Batch 6 文档按此口径描述。
3. **主题 import 形态与 @theme 单 token**：Wot UI 主题从计划中的 `<style lang="scss">@use ...` 改为
   `src/app.vue` 的 script 侧 `import '@wot-ui/ui/styles/theme/index.scss'`。实测主题变量正常进入
   `app.wxss` 的 `page` / `.wot-theme-*` 选择器，且 scoped slot 组件为 `apply-shared`，不存在非 page
   选择器失效。`@theme` 只映射 demo 实际用到的 `--color-wot-text-secondary`，不复制整套 `--wot-*`。
4. **tabBar 纯文字**：Batch 3 决定保持纯文字三 tab，不引入图标二进制与 `weapp.copy` 配置（计划允许的降级路径）；
   README 的 tabBar 说明与整体重写留 Batch 6。
5. **README 重写留 Batch 6**：`apps/miniapp/README.md` 仍是迁移前 Taro 叙述（含旧路径），Batch 3 不逐段修补；
   Batch 6 与 MIGRATION 文档一起重写。另：Batch 1 起的 Taro 零命中判据
   （`! grep -RIn --exclude-dir=node_modules -E '@tarojs|Taro|taro' apps/miniapp/src apps/miniapp/types`）
   在 Batch 3 评审时被 profile 文案短暂破坏，已改为「旧框架」表述恢复零命中。

---

## D21 · Batch 4 偏差登记与评审修复（2026-12-10，实现后补录）

Batch 4（测试与门禁收口）落地与评审期间确认的 4 条偏差，后续批次按此执行：

1. **headless mock 用 JSON 字符串而不是对象**：`test/runtime/home.spec.ts` 的 `host.request`
   返回 `JSON.stringify(LOCALE_RESPONSE)`，不是对象字面量。原因是模拟器对 mock 响应体做一次
   JSON 深拷贝，`ArrayBuffer` 会退化成 `{}`；wevu 的 fetch shim 会把该文本包成 `Response`，
   页面侧再按 `text` 读取，所以字符串是唯一能走通「信封解包」全链路的形态。不要为了「看起来
   更自然」改回对象。
2. **e2e 不重复文本断言，文本覆盖归 headless**：automator e2e 只断言路由（`reLaunch` /
   `switchTab`）、`renderedNodes` 的组件挂载与页面 `data` 探针；`PageShell` 标题、语言包条数等
   文本断言由 `test/runtime/home.spec.ts` 的 `getByText` / `findByText` 精确覆盖。跨自定义组件
   的文本查找在 DevTools automator 下不稳定，两套测试按「headless 管文本、e2e 管真实运行时挂载」
   分工，不要在 e2e 里加回文本断言。
3. **`test:runtime` 与 `vitest.runtime.config.ts` 同生命周期**：Batch 1 按 D18 #3 从
   `package.json` 移除脚本；Batch 4 在 headless 主路径确认后与 `vitest.runtime.config.ts` 一起
   加回。脚本与配置必须同进同出；任一缺失都会让门禁指向空配置或悬空文件。
4. **knip 收口以静态 import 边为准**：Batch 4 重写 miniapp 段时删除了 `@walnut/{types,utils}` /
   `axios` / `wevu` / `vue` / `@wot-ui/ui` 等已有真实 import 边的登记；只保留静态图确实看不见的
   `@wevu/web-apis`（构建期注入）与 `tailwindcss`（CSS 入口 / 构建配置）。Taro 的

## D22 · Wot UI 升级：2.3.2 → 2.5.1（2026-12-10，用户拍板「尽量用最新版本」后实施）

- 版本线：2.3.2（2026-08-10）→ 2.4.0（2026-10-25）→ 2.5.0（2026-11-30）→ 2.5.1（2026-12-02）。
  三段 changelog 均无 breaking / 改名 / 样式入口变化；weapp-vite 官方兼容层文档仍只承诺 2.3.2
  （2026-12-10 复核，未跟进）。
- 升级判据（对本仓实际用面逐条核对）：`wd-button` / `wd-cell` / `wd-cell-group` / `wd-input` /
  `wd-switch` / `wd-tag` 六个组件 2.3.2→2.5.1 源码除 `wd-tag/index.scss` 一条 plain+dashed 边框
  修复外字节一致；`wd-loading` / `wd-icon`（前两者的依赖）同样未变；`styles/theme/*` 整目录未变，
  `styles/theme/index.scss` 入口仍在；包依赖未新增；新增组件只有 `wd-bar-code` / `wd-rich-text`
  （resolver 组件表来自 2.3.2 的 `global.d.ts`，不需要它们）。
- 决策：**升 2.5.1 并精确钉版**。D4 的「钉 2.3.2」由本条取代；降级路径（TDesign）不变。
- 验收（L0）：`types:check` / `lint` / `test`（10 用例）/ `build:weapp` / `check:size`（主包 880 KB）/
  `check:analyze` 全绿；`dist/pages/components/index.json` 的 6 个 `wd-*` 登记不变；`app.wxss` 的
  `--wot-*` 变量与 `--wot-text-secondary` 桥接不变；`wd-loading` 的 js/json/wxml/wxss 正常产出。
- **D20 未解决**：2.5.1 的 `wd-button.vue:44` / `wd-switch.vue:14` 仍是
  `<wd-loading v-bind="customLoadingProps">`，构建仍报 2 条「对象形式 v-bind」WARN，产物仍是
  无 props 的 `<wd-loading />`。页面侧「不依赖该视觉」的约定继续有效。

---

## D23 · 前端收口：主题 / i18n 接入与登录 blocker 登记（2026-12-10，三页面收口批次）

本批把并行 Agent 的 tabBar / 亮暗基础（A）与登录 / i18n / profile（B）叠加到同一工作区，并完成
首页 / 组件页的主题与文案接入、tabBar / 导航栏标题的运行期本地化、亮暗底色修复与全门禁回归。
以下只记非显然事实与未闭环项。

### 页面接入约定（已落地）

1. **themeClass 必须挂在页面根节点**：首页 / 组件页 / 登录 / 我的均 `<PageShell :class="themeClass">`，
   `themeClass` 来自 `@/i18n/theme` 的 `useTheme()`。`PageShell/index.wxss` 用 `var(--app-bg)` /
   `var(--app-text)` 铺满 `min-height: 100vh` 并给标题上色——只在子元素上用 `--app-*` 会出现
   「暗色卡片 + 亮色页面底 + 暗色标题字」的混色（本批截图复核时实际命中，已修）。
2. **文案统一走 computed**：`t(key, fallback)` 读 `messages` ref；页面把一组文案放进单个
   `labels = computed(() => ({...}))`，不要依赖模板内联 `t()`（wevu 非 vdom，新代码统一走响应式源）。
3. **chrome 运行期本地化**：`src/i18n/app-chrome.ts` 提供 `applyTabBarTexts()`（三格
   `wx.setTabBarItem`）、`applyNavigationBarTitle()` 与 `usePageTitle(key, fallback)`
   （`onShow` + `watch` 同步）。`app.vue` 在 `initI18n().then(applyTabBarTexts)` 与 `onShow`
   刷新；profile 切换语言后立即 `applyTabBarTexts()`。`definePageJson.navigationBarTitleText`
   只作为冷启动占位。
4. **fallback key 分组**（后端语言包当前没有，补词条后无需改码）：
   - `miniapp.tab.{home,components,profile}`（tabBar + 导航栏 + PageShell 标题共用）
   - `miniapp.home.*`（subtitle / loading / retry / probe / fnType / messageCount / messageUnit / sampleKeys）
   - `miniapp.components.*`（subtitle / 各控件标签 / current / on / off 等）
   - `miniapp.login.title`、`miniapp.auth.*`、`miniapp.profile.*`
     真实命中的 key 示例：`dict.app_cache_type.locales`、`app.base.{refresh,failure,success,warning}`、
     `sys.menu.account`、`form.app.auth.tab.account`、`app.base.{language,dark}` 等。
5. 主题 / 语言偏好仍是本机 storage（`WALNUT_MINI_THEME` / `WALNUT_MINI_LOCALE`），登录 token 键用
   contract 的 `WalnutAdminConstAppTokenKey.ACCESS`（wire 语义与 admin 一致）。

### 登录 blocker 登记（待用户拍板）

1. **OPAQUE 在小程序运行期不可用**：`@serenity-kit/opaque@1.1.0` 加载器直接调用标准
   `WebAssembly.compile` + `crypto.getRandomValues`；微信 AppService 里 `WebAssembly` 为
   undefined（只有 `WXWebAssembly`，API 不吃 bytes），crypto 也没有原生实现。
   `isOpaqueRuntimeSupported()` 恒 false，登录页显式提示；**不降级成明文口令协议**（那会新造
   协议并破坏 OPAQUE 的安全前提）。完整 4 步实现保留，运行期探测通过即可用。
2. **服务端安全门槛未对小程序开放**：登录链不在 `@WalnutAdminGuardSignFree` /
   `@WalnutAdminGuardCapFree` 名单，默认要求 CAP 人机验证 + RSA/HMAC 请求签名；小程序侧尚无
   这套链路。
3. **刷新令牌依赖 HttpOnly cookie**：server 把 `RT_JTI` 放 `Set-Cookie`，小程序没有浏览器
   cookie jar；`refreshTokenAPI` / `signoutAPI` 的服务端语义当前不可用，signout 只保证本地清态。
4. **登录路线 A–E 待用户拍板**：前序登录实施报告给出候选（非 OPAQUE 专用通道 / 服务端放行
   小程序安全链 / web-view 宿主登录等方向）；本记录只登记阻塞事实，不替用户选型。
5. **记住我只存用户名**：小程序 storage 没有 admin 的加密口令方案，存明文口令不可接受；
   `REMEMBER_USERNAME_KEY` 只落用户名，token 落 `AuthSession`（accessToken / sessionKey / userName）。
6. **e2e / 截图用 stub token**：automator 里真实 OPAQUE 无法完成，`weapp.e2e.spec.ts` 向
   `WalnutAdminConstAppTokenKey.ACCESS` 种 JSON 会话；登录页本身由未种 token 的用例覆盖。

### 自动化观察（后续截图 / e2e 复用）

- DevTools 已打开项目时，automator `launch()` 会复用运行中的 app，**不会再跑 onLaunch**；改 storage
  后要靠页面暴露的方法或 `mp.evaluate` 生效，不能假定冷启动。
- `Page.callMethod()` 对 wevu setup 方法不可用（报 `this.xxx is not a function`）；改用
  `mp.evaluate(() => getCurrentPages().at(-1).<method>())`——profile 页的
  `setTheme` / `performSignout` / `switchLocale` 都可这样调用；`getApp()` 暴露 app.vue 的
  `initTheme` / `applyTabBarTexts` / `handleSystemThemeChange`。
- 截图目录：`C:\Users\tron\AppData\Local\Temp\miniapp-shots\final-2026-12-10\`
  （01 登录亮 / 02 首页亮 / 03 我的亮 / 04 我的暗 / 05 首页暗 / 06 组件暗）。

### 验收（2026-12-10，工作区未提交）

- `pnpm --filter @walnut/miniapp lint`、`test`（31）、`test:runtime`（4 spec / 7）、
  `test:weapp`（3）、`types:check`、`build:weapp`
  （`VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3300/w/v1`）、`check:size`（主包 1377.0 KB /
  上限 2048 KB）、`check:analyze`、`pnpm walnut format:check`、`pnpm walnut boundaries` 全绿。
- 主包从 D22 的 880 KB 涨到 1377.0 KB：增量主要来自登录依赖 `@serenity-kit/opaque` 的内联 WASM
  （`dist/esm.js` ≈ 430 KB）。仍在上限内；若后续要压体积，优先评估该依赖的裁剪 / 异步分包。

---

## D24 · 登录路线调研存档与候选排序（2026-12-10，调研 Agent；决策权在用户）

D23 的「登录路线 A–E 待拍板」已有完整调研支撑，报告落在文档站（与既有跨端选型调研同目录）：
[`miniapp-login-research.md`](../docs/src/zh-CN/content/industry-research/miniapp-login-research.md)
（640 行；已在 `industry-research/index.md` 与 VitePress 侧边栏登记，死链 / doc-ts / doc-budget / 渲染门禁全绿）。

### 报告里改变判断的实测结论

1. **登录不是唯一阻塞，SignGuard 是全站门**：小程序要么整体移植 RSA 握手 + HMAC + HKDF，要么
   后端为小程序开签名通道；只做登录等于没做。D23-2 的登记需要按这条修正预期。
2. **`@wevu/web-apis` 不是万能兼容层**：有 `atob`/`btoa`/`TextEncoder`/`TextDecoder`/`fetch`/XHR，
   但**没有标准 `WebAssembly`**，`crypto` fallback 不可用于认证 —— D23-1 的 OPAQUE 运行期不可用
   结论被独立复核确认。
3. **WXWebAssembly 承载 OPAQUE「有条件可行」**：opaque glue 只依赖 `compile`/`instantiate`/
   `Instance` 三个入口，Node 模拟已跑通注册 + 登录；但 `Table.set/grow` 对 externref 的支持必须
   真机验证，1-2 天 spike 失败即止损（报告 §1.6 有判据）。
4. **安全随机源够用**：一次登录仅需 288 字节，`wx.getRandomValues`（异步、安全）+ 4KB 池方案
   实测可行（报告 §2.3）。
5. **微信一键登录 / 手机号快速验证是投入产出比最高的部分**：`wx.login` 无主体门槛、免费；手机号
   组件要求非个人主体 + 认证（0.03 元/次，1000 次体验额度）。两者都不依赖 OPAQUE。

### 候选排序（报告 §8，待用户选型）

| 排名 | 方案                                                                                                      | 总工期              | 主要代价                                           |
| ---: | --------------------------------------------------------------------------------------------------------- | ------------------- | -------------------------------------------------- |
|    1 | 原生混合：微信一键 + 手机号 + 小程序独立密码（微信安全键盘 SM2 + 服务端 Argon2id）+ cookie 桥 + sign 通道 | 约 3-4 周           | 第二套凭证，需产品接受「首次设置」                 |
|    2 | 原生微信/手机 + H5 账号密码桥（web-view 复用 admin OPAQUE/CAP/sign + handoff）                            | 约 2-3 周           | 个人主体不可用；登录后原生 API 仍要 D3/D4 通道     |
|    3 | 纯 H5（不推荐）                                                                                           | 6-10 人日（仅登录） | 个人主体不可用；原生页面仍不能调受 sign 保护的 API |
|    4 | OPAQUE-on-WXWebAssembly 全原生                                                                            | 约 3-5 周           | Table.set/grow 真机风险；opaque 升级维护           |

**Agent 倾向**：若接受「第二套凭证」的产品代价选 1；若要保留同一套 OPAQUE 口令且主体资质满足，
选 2。两条路都包含相同的后端前置（微信/手机号 + D3/D4 小程序签名通道），可以先把这块当公共
前置立项。**本记录不替用户拍板**；用户选定后在此追加 A–E 与报告排名的映射及最终决定。

---

## D25 · token 路由拦截缺口修复（2026-12-10，用户实测「退出登录仍能回首页」）

### 根因（automator 实测复现，四条叠加）

1. **token 读取有模块级会话 memo**：`createAuthTokenStore` 里 `let memory` + `get()` 命中即返回。
   任何绕过 store 的清态（e2e `removeStorageSync` / DevTools 清缓存 / 多入口登出）后，
   `getAccessToken()` 仍返回旧会话，三层守卫全部误判为已登录。
2. **只有 app 级 `onShow` 守卫，没有页面级守卫**：小程序切 tab **不触发** `App.onShow`，
   已打开的页面实例也不重建 —— 退出登录后 `switchTab` 回首页仍显示主体内容。
3. **退出登录不是「立即」清态**：`performSignout` 先 `await signout()` 再 `reLaunch`，
   服务端往返慢/挂起时 token 仍在，登录页 `onLoad` 的 `shouldLeaveLogin` 甚至会把用户折返首页。
4. **迟到 401 竞态**：退出后立即重新登录，上一轮 signout 的迟到 401 / 刷新失败会无条件
   `clearAuthSession()`，把新会话清掉（e2e 实测命中）。

### 修复（未动 `apps/server`）

- `src/api/auth-token.ts`：**storage 成为唯一真源**，`get()` 每次读 storage，删除会话 memo；
  只保留「`wx.setStorageSync` 写失败」时的内存兜底（`AuthStorage.setItem` 改为返回 boolean）。
- `src/pages/login/guard.ts`：新增 `guardProtectedPageOnShow()`（无 token 即 `reLaunchToLogin`），
  文件头重写为三层守卫（app onShow / 页面 onShow / 请求层 401）；首页、组件、我的三页在
  `onShow` 注册。这是补 tab 切换缺口的必要层。
- `src/pages/profile/index.vue`：`performSignout` 改为同步 `clearAuthSession()` →
  `reLaunchToLogin()` → `void signout()`（服务端撤 RT 降级为 best-effort，与 D23 cookie 事实一致）。
- `src/http/axios-client.ts`：`isAuthFailureForCurrentSession()` —— 失败请求携带的 AT 仍是
  当前 AT 才允许刷新/清态；`refreshAccessToken` 也做 AT 快照比对，防止冲掉新会话。

### 测试与证据

- 单测：`guard.test.ts` 10、`auth-token.test.ts` 9、`axios-client.test.ts` 8（新增守卫 /
  外部清 storage / 写失败兜底 / 迟到 401 共 9 条）。
- automator `test:weapp` 5/5：新增「外部清 token 后切 tab 被弹回登录页」「我的页退出登录后
  立即回登录页，再回主包页面仍被拦截」。
- 修复前截图 `C:\Users\tron\AppData\Local\Temp\miniapp-guard-repro\01/02-*.png`（显示主体页），
  修复后 `03/05/06-*.png`（均为登录页）；退出后路由 `pages/login/index`、storage 为空。
- `types:check` / `lint` / `oxfmt --check` / `test`（32）/ `test:runtime`（7）/ `build:weapp` /
  `check:size`（主包 1421.1 KB / 2048 KB）全绿。

---

## D26 · 动态菜单 / tab / 路由由接口构建：调研结论（2026-12-10，调研 Agent）

完整报告（1047 行，含官方证据与实测 spike）：
[`miniapp-dynamic-menu-research.md`](../docs/src/zh-CN/content/industry-research/miniapp-dynamic-menu-research.md)
（已在 `industry-research/index.md` 与 VitePress 侧边栏登记；文档门禁全绿）。

### 硬约束（官方 + 本机 spike 实测）

1. **页面集合构建期固定**：`app.json.pages` 必须编译期声明，运行期没有注册页面的 API；
   分包 `subPackages` 同理（`preloadSubpackage` 只能预下载已声明分包，tabBar 页必须在主包）。
2. **tabBar 页集合固定**：`tabBar.list` 2–5 项，`pagePath` 必须先在 `pages` 里；`wx.setTabBarItem`
   只有 `index/text/iconPath/selectedIconPath`（**没有 pagePath**），不能增删/重排 tab。
3. **custom-tab-bar 只能换渲染**：`custom: true` 时 `list` 仍需完整声明并决定哪些页是 tab 页；
   可重排/改文案/图标/隐藏，但不能把非 tab 页变成 tab，也不能加第 6 个 tab。
4. 因此「接口构建路由」的可行边界 = 投影 tab 顺序/文案/图标/选中态/可见性/徽标 + 二级入口树 +
   `permissionStrings` + 默认首页；**成员资格必须构建期固定**。

### 方案选择：C 混合（推荐）

- **registry 定 tab 成员**（构建期兜底，服务端误配不会打空底栏），菜单只做重排/改文案/图标/
  隐藏与二级入口；`custom-tab-bar` 渲染。方案 A（菜单决定 tab 成员）留作 R2/R3 多租户升级；
  方案 B（固定 3 tab + 动态二级）作为时间盒不足时的降级。成本：客户端 5–7 人日 + R2 15–21 人日。
- R1 零后端代码：只向 `sys_menu` 插 demo 行（SQL 见报告 §5，**不写进 seed JSON**；demo 行会进
  root 的 web 侧栏，属预期副作用）；客户端用抓取响应 fixture 验证投影形状。
- **真实菜单接口直连被登录链阻塞**：`/auth/permissions` 受全局 `Device → CAP → JWT → Sign` 保护，
  小程序暂无 token/sign/cookie 通道；直连要等 D24 路线落地（M4）。R1 的验收口径是 fixture 投影，
  不要把 M3 误报成「已通真实接口」。
- 实测细节：`defineAppJson` 的 `pages` / `tabBar.list` 可由 registry 生成；`custom-tab-bar/index.vue`
  自动产出 4 件套产物；但**宏求值阶段 `@/` 别名会 `UNRESOLVED_IMPORT`，registry 必须用相对导入**。

### R2 方向（只设计，未实施）

新增 `libs/miniapp` + API module；表 `sys_miniapp_nav`（只存 pageKey）、`sys_miniapp_release`（版本/
灰度）+ 角色关联；接口 `GET /miniapp/navigation`；contract 新增 `MiniAppNavKind` /
`IMiniAppNavigationPayload` / `MiniAppRoutes.NAVIGATION`；迁移按 `component LIKE 'miniapp/%'` 双读。
先拍板 tab 成员资格归 registry（C）还是归菜单（A）；若选 A，服务端强制 2–5 个可见 tab 校验。

---

## D27 · 页面动画 / 骨架屏 / keep-alive / transition 复用（2026-12-10，实施 Agent）

### 页面切换动画（PageShell 内容级）

- `src/transitions/page-transition.ts` 提供**可注入配置**：`configurePageTransition({ enabled,
  defaultName, routeNames })`，`routeNames` 以 app.json 页面路径为 key；未命中/非法值回退 `fade`。
  配置挂 AppService 全局对象（避免菜单接口写配置、PageShell 读配置落在不同 chunk）。
- `PageShell` 根节点挂 `page-shell--{name}`；WXSS 实现 `fade` / `slide-left` / `slide-right`
  三套 keyframes（240ms，header 立即、body 延迟 40ms），只动 header/body、不动承载 `--app-bg`
  的根节点，避免底色闪烁；`prefers-reduced-motion: reduce` 显式 `animation: none`。
- 原生语义：**tabBar 切换不重新挂载页面实例，二次切回不重播**；首次进入 / reLaunch（含登录页
  →首页）播放。`page-container` 评估后不采用（浮层/半屏容器，不适合页面进场）。

### 骨架屏

- **Wot UI 2.5.1 自带 `wd-skeleton`**（`WotUiResolver` 已登记），直接采用，不自研。
- 首页语言包卡片在 `loading` 态渲染两行 skeleton（`gradient`，`--wot-filled-strong` 自动适配
  亮暗）；组件页新增演示卡片（无真实请求，不伪造加载）。体积代价约 32KB JS + 4.7KB WXSS，
  主包 1377 → **1434.4 KB / 2048 KB**。

### 懒加载 / subPackages 决策：不拆

- 三个 tabBar 页必须留主包；唯一候选登录页仅 18.1 KB，而真正占体积的是 `dist/esm.js`
  421.3 KB（`@serenity-kit/opaque` 内联 WASM，由 `common.js` 动态 require），拆登录页不会把它
  移出主包；登录页是未登录用户首个可达页，分包仍要在 UI 前下载，首启无收益。
- 页面无 `<image>`（仅 10KB 原生 tabBar 图标），加载/错误/成功分支已用 `wx:if`/`v-else`，
  无需追加 lazy-load。

### keep-alive：原生给的 vs 我们补的

| 语义                                                                    | 来源             |
| ----------------------------------------------------------------------- | ---------------- |
| tabBar 页 switchTab 常驻，只走 onHide/onShow，onLoad 只一次             | 小程序原生       |
| navigateTo 入栈 / navigateBack 销毁栈顶 / reLaunch 清栈                 | 小程序原生       |
| 页面实例即缓存；wevu 无 `<keep-alive>` 组件                             | 原生 + wevu 现状 |
| 首次/再次区分、跨实例数据恢复、后台静默刷新、key 化、失效、迟到写入丢弃 | 我们补的         |

- `src/composables/keep-alive.ts`：进程内缓存，key 形如 `home:locale-messages:zh_CN`；挂在
  AppService 全局对象（避免小模块在不同 chunk 内联导致模块级 Map 不是单例）；`clearKeepAlive()`
  推进「会话代数」，旧页面 onUnload / 在途请求的迟到写入被丢弃。
- `useKeepAliveData` / `useKeepAliveRefs` / `useKeepAliveValue`：有缓存直接 success（不闪骨架）、
  再次 onShow 后台静默刷新（`refreshing`，不阻塞首屏）；无缓存失败才 error。首页 / 组件 / 我的
  三页接入；会话边界统一走 `clearAuthSession()` / `reLaunchToLogin()`（两者都会清
  keep-alive），页面级 token 守卫原样保留、不重复 reLaunch。复审修正：原实现只在 profile
  退出路径显式 `clearKeepAlive()`，40102 / 刷新失败 / 外部清 storage 后重登会读到上一个
  账号的 `profile:auth-session` 缓存，现已收口到清会话入口。
- 实测（DevTools 延迟代理 5s）：首次 loading→success 948；切走切回 success + refreshing；
  reLaunch 后新实例仍走缓存；退出重登后缓存已清、回到 loading。

### transition 命名上收

- `transitionNames` + `ValueOfAppConstTransitionName` 移到
  `packages/platform-any/utils-core/src/transition-names.ts`（`@walnut/utils/transition-names`）；
  `@walnut/ui-motion` 改为 re-export，admin import 路径/类型名/值全部不变。
- 小程序只实现 fade / slide-left / slide-right 子集，`PAGE_TRANSITION_SUBSET` 引用共享常量；
  默认 fade；D28 起 about 页由菜单投影注入 `slide-left`，其余页面仍走默认。

### 验收

- `test` 48（7 files，新增 keep-alive 6 / ref 快照 3 / transition 7）、`test:runtime` 7、
  `test:weapp`（automator）5、`types:check`（miniapp/ui-motion/admin）、`lint`、`build:weapp`、
  `check:size` 1434.4 KB、`check:analyze`、`boundaries`、`@walnut/utils` 68、`ui-motion` 3 全绿。
- 截图：骨架/最终态、动画运行帧见 `C:\Users\tron\AppData\Local\Temp\miniapp-shots\`。

---

## D28 · R1 动态菜单 Demo 落地（2026-12-10，实施 Agent，方案 C）

### 落地形态

- **registry 是成员权威**：`src/app-page-registry.ts` 登记 `pageKey/route/kind/fallbackTitle/
  requiresAuth/titleKey/tab{order,iconPath,selectedIconPath}/keepAlive/transition`；`app.vue` 的
  `defineAppJson.pages` 与 `tabBar.list` 由 registry 生成（**必须相对导入**，宏求值不认 `@/`）。
- **菜单只做投影**：`src/navigation/menu-projection.ts` 的 `projectMenu()` 处理排序 / 文案 / 图标 /
  徽标 / 可见性、二级入口分组、权限语义（`permissionStrings=null` 只看 show；`[]` 时按
  `meta.permission` 隐藏；有串按 includes）、未知 `component` 丢弃并告警、可见 tab `<2` 整组回落
  registry、`>5` 截断。`element` 只贡献权限串，`hidden` 永不渲染；catalog 的 `meta.show=false`
  连子项一起隐藏（与 admin 侧栏子菜单同语义，复审补）。
- **注入**：启动 `initNavigation()` → `configurePageTransition({ routeNames })`（about 页
  `slide-left`，其余默认 fade）+ custom-tab-bar 数据（页面上下文解析 i18n 后经
  `getTabBar()?.setData` 推送，`wx.nextTick` + 50ms 重试覆盖 glass-easel 时序）。
- **custom-tab-bar 成功，未降级**：`tabBar.custom: true`，weapp-vite 自动产出 4 件套；automator
  实测 tab 顺序 home/components/profile、selected 0/1/2 跟随页面 onShow；点击走 `wx.switchTab`。
- **二级入口**：新增 `pages/about/index`，首页投影入口卡片 `navigateTo` 可达；about 页摘要展示投影结果。
- 首页入口**非响应式**（setup 读一次）：M4 登录后若原地刷新，需要把 projection 改成 wevu ref/store
  （代码已标 TODO）。

### demo 数据与 fixture

- 本地 demo 库按调研 §5 幂等插入 8 行（`MiniApp` catalog、`MiniAppHome/Components/Profile/About`、
  `MiniAppSettings` catalog、`MiniAppSettingsTheme`（故意不登记页面，验证未知项丢弃）、
  `MiniAppHome` 下 element `system:locale:list`）；**未写 seed JSON、未绑非 root 角色**。
- fixture `src/navigation/permissions.demo.ts` 从插入后的 `sys_menu` 导出行构造（字段映射按
  `menu.entity.ts` / `assembleSysMenuMeta`），只截取 MiniApp 子树，文件头注明来源与差异。
- 已知副作用：root 的 admin 侧栏出现 MiniApp demo 组；清理按 `MiniApp*` 前缀自叶子向上删。
- **真实接口直连仍待 M4**：`loadNavigation()` 已留接缝，后续换成 `GET AuthRoutes.PERMISSIONS`
  （带 token/device/sign），失败回落 `[] + null`（registry 默认 tab）；登录/切角色后调
  `refreshNavigation()` 重新投影。

### 验证

- `test` 76（10 files；D28 落地时 70，复审补 6 条：catalog 隐藏、会话边界、40101 三分支）、
  `test:runtime` 9（5 files）、`test:weapp` 9（1 file，含 about 可达 / tab 顺序 / 选中态）、
  `types:check`、`lint`、`build:weapp`、`check:size` 1481.1 KB（复审复跑 1482.7 KB，±1KB
  属构建波动）、`boundaries`、`oxfmt` 全绿。
- 遗留：隐藏 tab 仍可被 `switchTab`/深链打开（当前守卫仍 token-only，R2/M4 应加投影 allowlist）；
  custom-tab-bar 只在 DevTools 验证，正式发布前需真机补验；菜单 icon 目前是白名单映射，R2 建议
  服务端存 icon key。

---

## D29 · 微信登录接入：手机号为主凭证 + per-session signKey（2026-12-12，Batch B，未提交）

- **登录入口**：登录页并列入「微信一键登录」（`wx.login` → `/auth/wechat/login`）与
  「手机号快速验证」原生按钮（`open-type="getPhoneNumber"`）。未绑定 openid 时服务端只回
  `phone_required + bindTicket`；ticket 只存页面 ref（**不落 storage、不进日志**），成功后清空，
  40131/40133/40135 按文案清空并重走 `/login`。OPAQUE 表单与运行期不支持提示保留（D23/D24）。
- **凭证存储**：AT（contract `ACCESS`）/ RT jti（contract `REFRESH`）/ signKey（新键
  `WALNUT_MINI_SIGN_KEY`，JSON `{signKey,signKeyId,expiresAt}`）三者分键；`clearAuthSession`
  一起清 AT/RT/signKey，deviceId 跨会话保留。登录响应经 `applyAuthTokenPayload` 落盘；
  `clientType` 非 `miniapp` 或缺 `accessToken` 时拒绝，不伪造登录态。
- **签名**：`src/api/wechat-sign.ts` 生成 `X-Sign-Mode/X-Sign-Key-Id/X-Sign/X-Nonce/X-Timestamp`，
  raw 用 `buildSignRaw` + `MINIAPP_SIGN_UA`（**不用网络 UA**）；HMAC-SHA256 是本地纯函数
  （Round 3 起默认改为最小三头 `X-Sign: v1.<kid>.<hmac>` / `X-Nonce` / `X-Timestamp`，不再发
  `X-Sign-Mode` / `X-Sign-Key-Id`；旧头常量保留导出，服务端兼容旧五头）
  （`src/utils/hmac-sha256.ts`，无新依赖，RFC 4231 + Node 向量交叉验证）。nonce 不要求保密，
  用时间戳+自增+随机尾（`wx.getRandomValues` 是异步 API，塞进同步签名路径无收益）。
- **拦截器**：已登录业务请求自动签名；登录/手机号/刷新/登出/设备登记/signKey 签发/OPAQUE
  登录端点跳过。signKey 缺失/临近过期先单飞 `POST /security/sign/miniapp/key`；40112 清
  signKey 重签后重放一次、40113 重放一次，第二次仍失败清会话回登录；签发端点自身 40112
  不重试（防单飞 Promise 自锁）。
- **错误映射**：40131-40136 各有页面文案/动作（40131/40135 重取码、40134 拉起手机号、
  40133/40136 引导换绑/管理端）；40120 刷新、40121-40124 终态清态沿用既有拦截器。
  `miniapp.auth.wechat*` 词条仍走 `t(key, fallback)`（后端语言包暂无，同 D23 口径）。
- **未做**：真实凭证 smoke / 真机 / 手机号组件扣费与主体资质（Batch C）；profile 绑定状态 UI；
  按单个 openid 精确解绑。测试全部 mock（`wx.login` / 手机号 detail / storage / adapter），
  不依赖真实微信。

---

## D30 · 真实权限投影 / 40122 能力拒绝对齐（2026-12-15，Auth 模块审计 R1-E）

- **真实权限接口**：`navigation/loadNavigation()` 改为已登录时调 `GET /auth/permissions`
  （`api/permissions.ts` 复用 `httpClient` 的 AT / Device / signKey 拦截器）；响应按不可信输入
  逐字段收敛（深度封顶、坏值置 null、未知节点丢弃），未登录 / 请求失败 / 畸形回落 registry
  默认 tab + 空入口，不用 fixture 顶替。`permissions.demo.ts` 仅保留为投影形状测试夹具。
- **权限语义**：导航 / 页面权限统一走 `@walnut/contract` 的 `matchesWalnutAdminPermission(List)`
  （授予侧边界通配、反向不匹配、`*` 仅 root、数组缺省 AND、显式 OR）；`permissionStrings=null`
  视为数据未到不拦截。
- **刷新触发**：`auth-token.ts` 在登录 / 刷新 / 角色或 `av` 变化 / 登出时发会话事件
  （`session-events.ts`），导航层自动重拉或重置；登录页 / MFA 验证成功显式触发一次；迟到响应
  按会话代数丢弃；首页 / about / custom-tab-bar 经投影订阅响应式更新。
- **访问守卫（W-01）**：投影记录隐藏普通页 `blockedPageKeys`；页面 `onShow` 守卫在 token
  检查后复核投影（隐藏 tab / 隐藏菜单页拒绝直达并回落默认首页），registry 页面权限同口径。
- **40122 对齐 mobile-app**：`UNAUTHORIZED_CLIENT_NOT_ALLOWED` 从终态集合移出；业务请求、
  refresh 与 signKey 签发（包装为 `MiniAppSignChannelUnavailableError`）遇到 40122 均保留
  AT/RT/signKey 并抛出明确能力错误，不再清会话 / reLaunch / 撤 RT（D29 的「40121-40124 终态」
  表述按此收窄为 40121/40123/40124）。
- **遗留**：小程序凭据（AT/RT/signKey/sessionKey）仍是 wx storage 明文（CL-12 / W-23）；
  MFA 页 `trusted` 恒 false 无设备信任 UI、登录协议 URL 仍为空占位（CL-13）；真机 / DevTools
  验收由主流程另行补录。

---

## 附：调研期纠正的事实清单（供 review）

1. 「WEVU 是与 Vue3 并列的模式」→ 不准确；wevu 是运行时，SFC 是编写格式，二者搭配即 WEVU 实践。
2. 「仓库已在用 weapp-vite 生态的 auto-release 包」→ 实际是 `@weapp-vite/miniprogram-automator`（e2e 自动化客户端）；生态内无 auto-release 包。
3. 「weapp-vite Node 要求与仓库冲突」→ 不冲突（仓库 engines 已是 >=24.22.1，本地 24.23.0）。
4. 「主仓 UnoCSS 可平移到小程序」→ 无官方适配；改用 Tailwind 4（同为原子 CSS），token 用 CSS 变量桥接。
5. 「axios 需要专门的小程序适配器」→ 不需要；官方 `@wevu/web-apis` + `appPrelude.webRuntime` 即可，且不要引入 `axios-miniprogram-adapter`。
6. 「AGENTS.md 写 Node >= 24.15.0」→ 会话快照过时；仓库现状已是 24.22.1。
