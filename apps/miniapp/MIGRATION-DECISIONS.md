# Mini App 迁移决策记录（Taro → weapp-vite）

> 本文件由主对话（Agent 调度者）维护，记录迁移过程中的每一个决策点：背景、候选方向、最终选择、理由。
> 供人工 morning review 用。随迁移批次滚动更新，最后一条之后的都是最新状态。

- 日期基线：2026-12-09 深夜（全自主模式）
- 分支：`feat/weapp-vite-migration`（自 main@0fa15e9f 切出）
- 目标：`apps/miniapp` 从 Taro 4.3 全量迁移到 weapp-vite（wevu / Vue SFC 模式）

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

- 用户在开工问卷中选择「验证通过后统一移除（推荐）」。
- 决策：新 weapp-vite 骨架构建/类型/测试跑绿后，在收官批次按 `dependency-security-longterm-plan.md` §4.3 清单统一删除 Taro 依赖、catalog/overrides/publicHoistPattern/allowBuilds/audit.ignore 等全部适配痕迹；投影文件（osv-scanner.toml / audit-baseline.json / dependabot-triage-rule.txt）用 `pnpm walnut security:reconcile` 再生，不手改。
- 注意：期间新旧短暂并存时，仓库门禁（audit:check、dedupe:check、prepush）必须始终可过。
- 主对话核对过的待删面（pnpm-workspace.yaml 实测行号，供实施批次引用）：
  - `minimumReleaseAgeExclude` Babel 批次 `:15-31`（建 miniapp 时的临时豁免，整段删）
  - `trustPolicyExclude` `detect-port` `:57` 附近、`rollup` `:62` 附近（Taro 链专属）
  - `publicHoistPattern` `'@tarojs/taro-loader'` `:94`
  - overrides：`adm-zip` / `decode-uri-component` / `glob@10.2.6` / `html-minifier` / `serialize-javascript` / `swiper` / `postcss` / `launch-editor` / `shell-quote` / `websocket-driver` / `webpack`（后五个需先确认无其他消费者再删）
  - `allowBuilds`：`'@tarojs/binding': false` / `'@tarojs/cli': false`
  - catalog：`@tarojs/*` 10 键 + `babel-preset-taro` + `css-loader` / `style-loader` / `tsconfig-paths-webpack-plugin` / `vue-loader`（保留 `vue` / `@vue/compiler-sfc` / `vue-tsc` / `vitest`）
  - `audit.ignore` 中 Taro 专属条目（以 security:reconcile 再生投影为准）

## D4 · UI 组件库：Wot UI（`@wot-ui/ui`，钉 2.3.2）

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
- 决策：**优先复用 `@walnut/http`**——将其 tag 评估改为 `platform-any`（或按 boundaries 规则的其他合规方式），miniapp 侧只做 runtime 装配（axios 实例构造参数、baseURL 来自 env）。若实施中发现实质耦合或 tag 改动牵连过大，降级为方案 2（miniapp 薄 adapter，保住现有 `http-client.ts` 纯逻辑接缝与单测）。无论哪种，`@walnut/contract`（纯常量/类型）的消费方式不变。
- 已知边界（登记给实施 Agent）：`onUploadProgress`/`responseType: 'arraybuffer'`/超时中断属「文档未承诺」项，demo 不依赖它们；`AbortController` 钩子注册必须在 setup 同步阶段。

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



- 主对话只做调度/分发/总结/核验；探索、调研、实施、写计划全部派 Agent。
- 流程：现状调研（并行多路）→ 大纲 → 大纲评审 → 分批实施（每批：详细计划 → 实施 → review，问题闭环）→ 每批细粒度 commit、保持工作区干净 → 全部完成后多路收官审计 → 文档与注释更新。
- 能并行的 Agent 尽量并行，避免文件冲突。
- 所有决策记录到本文件，供用户早间 review。
- 决策原则：怎么现代化、怎么架构成熟、怎么贴合仓库既有设计就怎么选。

---

## 附：调研期纠正的事实清单（供 review）

1. 「WEVU 是与 Vue3 并列的模式」→ 不准确；wevu 是运行时，SFC 是编写格式，二者搭配即 WEVU 实践。
2. 「仓库已在用 weapp-vite 生态的 auto-release 包」→ 实际是 `@weapp-vite/miniprogram-automator`（e2e 自动化客户端）；生态内无 auto-release 包。
3. 「weapp-vite Node 要求与仓库冲突」→ 不冲突（仓库 engines 已是 >=24.22.1，本地 24.23.0）。
4. 「主仓 UnoCSS 可平移到小程序」→ 无官方适配；改用 Tailwind 4（同为原子 CSS），token 用 CSS 变量桥接。
5. 「axios 需要专门的小程序适配器」→ 不需要；官方 `@wevu/web-apis` + `appPrelude.webRuntime` 即可，且不要引入 `axios-miniprogram-adapter`。
6. 「AGENTS.md 写 Node >= 24.15.0」→ 会话快照过时；仓库现状已是 24.22.1。
