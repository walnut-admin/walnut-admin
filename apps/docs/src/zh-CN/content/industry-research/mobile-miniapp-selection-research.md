# mobile-app / miniapp 跨端选型调研（2026-12）

> **状态：调研 · 2026-12-03 定版（as-of 快照，不随代码维护；见文末 2026-12-03 追记定案）**
>
> **定位**：industry-research 栏目的专项调研——给「mobile-app + miniapp 新端专项」提供事实基线与
> 外部对照。配套实施计划见 [mobile-miniapp-plan.md](../plans/mobile-miniapp-plan.md)，它负责「怎么落、怎么验」；本篇只回答「现状是什么、业界怎么做、据此该往哪走」——
> 不写实施步骤，目标拓扑草案归计划篇。架构侧现状见同目录
> [package-extraction-research.md](package-extraction-research.md)（共享层形态与 platform-any
> 纯度纪律的真源，本篇不重复）。
>
> **读者**：评审与执行「mobile-app + miniapp 新端专项」的仓库所有者与 agent。
>
> **证据口径**：所有数字与结论带 **2026-12-03 检索口径**——官方文档页面更新日期在 2026 年 8–12 月，
> 已逐条核对；npm 元数据为同日查询。严格区分「DCloud / 官方声明」与「第三方 / 社区证据」：
> 前者一律标注来源并点明是官方自测 / 自报，后者能核到原文的给链接与日期，核不到原文的一律进 §7。
> 本篇是决策输入而非长期事实库，引用前请按链接重核。
>
> **姊妹篇**：实施计划（目标拓扑草案、P0 验证批门禁、批次与验收判据）——本篇不重复，也不替它
> 做决定；两篇冲突时，事实与口径以本篇（及其日期）为准，执行细节以计划为准。

## 0. 结论先行

**一句话：在「微信小程序 + iOS/Android App + H5」这个目标端组合上，没有「一栈通吃」的成熟答案。
uni-app x 的 Vapor 只覆盖 App 端，小程序与 H5 仍走传统 VDOM 路线；Capacitor + Taro 是两栈各管
一端。后者在长期维护与标准生态上明显更优，前者必须用同页面 / 同设备 / 同业务数据的实测自证
——而这份证据目前不存在。**

八条硬结论：

1. **Vapor 只覆盖 App 端，这是双轨验证的第一道分水岭。** 微信小程序「没有蒸汽模式的概念」，Web
   蒸汽仍在 2026 路线图未上线；小程序与 H5 在 uni-app x 里走的仍是 VDOM 编译为 JS 的传统路线。
   DCloud 宣传的「反超原生」性能只发生在 App 端，对小程序 / H5 无意义。【官方 app-vapor 文档，
   2026-12-03 更新；51CTO 第三方分析，2026-09-03】
2. **uni-app x 处于「能上线、快速补洞」阶段，不是稳态。** 蒸汽模式 2026 年内分端上线（鸿蒙 5.0 →
   iOS 5.11 → Android 5.21），主线 5.38（2026-11-30），仅 5.38 一版蒸汽相关修复就超过 50 条；
   字节码编译规则半年内从 1 升到 2，含「旧 wgt 不进旧基座」的破坏性变更。官方自称质量达到商用
   标准——这是**官方声明**，没有第三方结论背书。【官方更新日志，至 5.38.2026113003】
3. **性能证据全部是官方自测，零第三方复现。** 4050 元素渲染与「死亡长列表」两组 benchmark 的
   方法、设备、控温写得细，测试代码开源（GitCode），但检索范围内没有任何独立复现或反驳报告。
   因此所有者要求的同页面 / 同设备 / 同业务数据实测，无法被任何现成数据替代——这是选型前的硬性
   工作量，不能省略。【官方 benchmark 页，2026-12-01 / 2026-08-27 更新】
4. **语言路线掉头是重大利好，但 UTS 的尾巴还在。** Vapor 改用普通 JS/TS（逻辑层跑 JS 引擎），
   官方动机包含 npm 生态、TypeScript、迁移成本；但 UTS 的强类型子集限制（不支持 `undefined`、
   条件 / 映射类型、全部 utility 类型、index signature、`Symbol` 等 50+ 项）仍作用于 VDOM 模式
   与 uts 原生插件路径。共享代码一旦被这两条路径引用，限制立刻生效。【官方 uts_diff_ts，2026-03-02】
5. **工程化绑定是 DCloud 路线最硬的短板。** uni-app x 不支持 CLI 创建项目、不支持 eslint 相关
   插件，创建与打包绑定 HBuilderX，HBuilderV 又只支持蒸汽模式项目。它与现有 pnpm + Vite 8 +
   Turbo + ESLint + oxfmt 的 monorepo 是**两条并行维护的工具链**：能共享的只有纯 TS 逻辑包，
   共享 tsconfig / ESLint 配置 / CI 流水线无法按常规方式套用。【官方 worktile 文档，2026-01-08】
6. **传统 uni-app 出局（但仅在含 App 端的场景）。** 官方明确 2027 年初停止「老 uni-app 的 App
   平台」与「uni-app x VDOM App 平台」维护（Web 与小程序不受影响）；nvue 与 5+ Runtime 2024 年
   已停维。传统版 CLI 体验更贴近本仓，但工程体验救不了停维时间表。【官方文档；知乎解读 2026-11-26】
7. **Capacitor + Taro 与「长期维护 + 标准 Vue 生态」的权重最匹配。** Capacitor 9（2026-11-30
   GA）框架无关、CLI engines 要求 Node >= 24（与本仓一致）；Taro 4.3.3（2026-11-13）Vue 3 一等
   支持、月更节奏、调研日仓库仍有提交。两栈互不耦合，靠 workspace 共享纯 TS 层：无 UTS 语言分叉、
   无单一厂商全链锁定。代价是 miniapp 必须独立工具链（Taro 的 Vite 编译器锁 `^4`，生产建议
   Webpack5）与 monorepo 编译配置的显式处理。
8. **「组合无网红案例但模式成熟」是定性判断，必须配 PoC 门禁。** 未检索到「Capacitor App +
   Taro 小程序」同名组合的公开完整案例；有共识的是「两栈拆分（App 一栈、小程序一栈、逻辑层
   共享）」这一模式。因此主案只是**假设**：进入实施要过 P0 双轨 PoC，验收以同页面 / 同设备 /
   同业务数据实测为准。

## 1. 需求与约束

选型判据来自仓库现状加上所有者的三条输入：① uni-app x Vapor 是否成熟到能承担完整多端开发；
② Capacitor + Taro Vue 标准生态组合是否更适合长期维护；③ uni-app x 的性能优势主要来自 DCloud
自述，必须同页面 / 同设备 / 同业务数据实测才能作数。

下表是判据的**输入**，不是结论（数字为 2026-12-03 读仓所得）：

| 输入       | 现状                                                                                                                                                                                 | 对选型的约束                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| 桌面前端   | `apps/admin`：Vue 3.5.46 + Vite 8.4.0 + Naive UI 2.45.3（SPA，端口 3100）                                                                                                            | 新端落在同一 Vue 3 心智内成本最低；UI 层仍按端各写，不追求跨端 UI 复用        |
| 运行时基线 | 根 `engines`：Node >= 24.15.0、pnpm >= 12；Node 24 原生类型剥离执行 `.ts`（无 tsx）                                                                                                  | 新端工具的 engines 必须兼容（Capacitor CLI 恰好要求 Node >= 24）              |
| 共享层     | `@walnut/contract`（双模构建）、`@walnut/types`（纯类型）、`@walnut/utils`（platform-any）、`@walnut/client` / `@walnut/http`（platform-web）、`@walnut/api-types`（OpenAPI 生成物） | 可共享的只有逻辑 / 类型 / 契约 / schema；新端不得把平台 API 拖进 platform-any |
| 纯度纪律   | platform-any 准入 = 零平台 API 依赖 + ≥1 真实消费者（package-extraction 决策 5）                                                                                                     | 小程序 / App 共享包必须纯 TS、零 Node API；HTTP 层靠注入 adapter，不绑死实现  |
| 目标端     | 微信小程序（一等）+ iOS/Android App + H5（顺带覆盖）                                                                                                                                 | 覆盖判定以微信小程序为一等公民，不能拿「App 单端能跑」代表全案                |
| 维护权重   | 所有者明确「长期维护」权重高于短期性能宣传                                                                                                                                           | 厂商锁定、工具链绑定、周边服务退场都算重罚项                                  |

两点约束补充：

- **新端是两个独立 app，不是一个万能 app**：`apps/mobile-app`（Vue 3 + Vite + Capacitor 原生壳）与
  `apps/miniapp`（Taro Vue 3 微信小程序）。目标拓扑草案（目录、共享层边界、构建与 CI 接线）归
  实施计划篇，本篇不展开。
- **不许为选型改写共享层的纯度判据**：本篇的共享层结论都以「packages 保持纯 TS」为前提；任何
  「为了让某个框架吃得下而在共享包里注入平台 API」的方案，直接违反决策 5。

## 2. 候选方案全景

### 2.1 uni-app 系的三代关系

| 代际                   | 形态                                                                 | App 端渲染                     | 语言                                     | 状态                                                           |
| ---------------------- | -------------------------------------------------------------------- | ------------------------------ | ---------------------------------------- | -------------------------------------------------------------- |
| 传统 uni-app           | Vue 3 + 内置固定版本 Vite 编译；App 端 WebView / JS 引擎             | WebView                        | JS / TS                                  | 仍维护；**App 平台 2027 年初停止维护**（Web / 小程序不受影响） |
| uni-app x · VDOM 模式  | 并行新框架（不是版本升级）                                           | 原生渲染（Kotlin/Swift/ArkTS） | UTS（基于 TS 语法的强类型语言）          | 与蒸汽模式并存；VDOM App 平台同样在 2027 年初停维表内          |
| uni-app x · 蒸汽 Vapor | Vue Vapor 无 VDOM 编译 + DCloud 自研 UI Framework + 系统原生渲染管线 | 原生渲染                       | 普通 JS/TS + Vue 3 组合式 API + CSS 子集 | 2026 年分端上线，主线开发中，修复密集                          |

三代是**并列的三种工程形态**，不是同一条升级线：组件、API、CSS、原生插件体系互不相同，官方另给
迁移指南（`uniapptox`）。「uni-app x 是传统版的升级」是常见误读。

### 2.2 Capacitor + Taro 两栈

- `apps/mobile-app` = Vue 3 + Vite + Capacitor：Capacitor 是「原生运行时 + WebView 壳」，只消费
  `webDir` 构建产物，与 Vue / Vite 版本**零耦合**，可独立选 Vite 版本。
- `apps/miniapp` = Taro Vue 3：编译到微信小程序，自带 Webpack5（默认）/ Vite 4 两条编译链。
- 两栈互不耦合；共享的是 workspace 里的纯 TS 包（类型、契约、工具、schema、埋点协议）。
- 与桌面 `apps/admin` 的关系：不改其工具链；共享包按现有 `exports` 形态被三端消费（Compiled 包
  运行时走 dist、JIT 包走 src），不新增包形态。

### 2.3 其他候选（一句话带过）

| 候选            | 判定                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| mpx（滴滴）     | 活跃维护、编译增强路线与运行时体积优秀，但以小程序原生 DSL 为心智，不是标准 Vue SFC，与「贴合标准 Vue 生态」的目标相悖（[mpxjs.cn](http://mpxjs.cn)）              |
| Rax / Remax     | 基本停止维护 / 长期不活跃（Weex 已于 2021 年 Apache 退役），新项目不建议                                                                                           |
| 原生 + web-view | `postMessage` 仅在回退 / 销毁 / 分享等时机触发、无法实时通信；个人主体不支持、需配业务域名；登录态与支付要跳回原生——只适合存量 H5 复用与活动页，不适合做主业务载体 |
| Ionic Vue       | Ionic 是 UI 框架（`ion-*` + 自研路由 / 转场），Capacitor 只是运行时；已有设计语言与 UI 分包策略时引入是 bundle 与双路由体系的负担——「裸 Capacitor + Vue」即可      |
| Flutter / RN    | 跨端 UI 全部重写、不消费 Vue 资产；本仓无此诉求，只有重度原生能力 / 复杂动画成为主矛盾时才需要同场对比                                                             |

## 3. uni-app x（含 Vapor）深查

### 3.1 端支持矩阵（2026-12-03 时点）

| 端                       | 支持方式             | Vapor                                           | 备注                                                                                              |
| ------------------------ | -------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Android / iOS / 鸿蒙 App | 原生渲染             | **是**（Android 5.21 / iOS 5.11 / 鸿蒙 5.0 起） | CSS 仅子集（flex 默认竖向、文字须在 `text` 内、样式不继承）；最低 Android 6 / iOS 15 / 鸿蒙 API20 |
| 微信小程序               | 编译为 JS，VDOM 模式 | **无蒸汽概念**                                  | 更新日志中微信小程序条目占比不到 5%；支付宝小程序 5.33（2026-10）刚加入，抖音小程序在 2026 路线图 |
| Web / H5                 | VDOM 模式            | **蒸汽未上线**（2026 路线图）                   | 未来蒸汽要求浏览器支持 CSS `:where()`（Chrome 88+ / Safari 14+）                                  |

这张矩阵是整篇调研的枢纽：**「一套代码三端」的形态收益，在当前目标端组合下只剩 App 一端**。
小程序与 H5 走的是 uni-app x 里的 VDOM 传统路线——能跑，但拿不到蒸汽模式的任何性能叙事，还要
承担框架切换成本。

### 3.2 语言路线掉头：UTS → 普通 JS/TS

- **第一代（VDOM 模式）**：主打 UTS——基于 TS 语法的强类型语言，App 端编译为 Kotlin/Swift/ArkTS。
- **蒸汽（Vapor）模式（2026）**：改用**普通 JS/TS + Vue 3 组合式 API + CSS 子集**；逻辑层跑 JS
  引擎，模板 / 样式编译为字节码 / 机器码直出原生渲染管线。官方称跨语言通信损耗控制在 5% 内。
  若仍写 UTS，会经 uts2js 跑在 JS 引擎上；UTS 现在的主要用途是写原生插件（utssdk）。
- 技术构成（第三方分析，2026-09-03）：蒸汽 = Vue Vapor（无 VDOM 编译模式）+ DCloud 自研 UI
  Framework（`view` / `text` / `list` / `swiper` 等核心组件重新实现）+ 系统原生渲染管线。
- Vue 3 支持度：**仅组合式 API**，不支持选项式 API、不再支持 mixin；页面文件为 `.uvue`，不支持
  uvue / vue 页面混写；响应式不用 Proxy（引入 `@dcloudio/uni-vapor-reactivity`，App 端经 C++ 层
  直连）；5.26 起支持 Teleport 与 devTools 审查。
- 官方回归 JS/TS 的动机（51CTO 转述）：npm 生态、TypeScript、迁移成本、AI Coding。

### 3.3 UTS 类型子集限制（仍真实存在）

官方 `uts_diff_ts` 文档列了 50+ 项差异，挑与本仓共享层直接相关的：

- 不支持 `undefined`；不支持条件类型、映射类型、全部 utility 类型（`Partial` / `Readonly` /
  `Pick` / `Omit` / `Record`）；不支持结构化类型（名义类型系统）；不支持 index signature、
  `Symbol`、生成器、声明合并、`export =`、`call` / `apply` / `bind`、`delete`、truthy 隐式转换。
- 官方 npm 说明以 **lodash** 为例：依赖 JS 原型链判断对象的库，编译原生后行为不符预期；
  「大多数 npm 库是 for web 的」，无法跨端。

对共享层的含义（2026-12-03 判断）：

- `@walnut/types`（纯类型）、`@walnut/utils`（纯逻辑）在**蒸汽 App + 小程序 + Web** 三条路径上
  大概率可继续消费——前提是不被 uvue / uts 原生路径引用。
- 一旦共享代码被 VDOM 模式或 uts 插件路径引用，上述限制立刻生效；重度依赖类型体操或运行时动态
  特性的库在该路径基本不可用，在 JS 引擎路径也需实测对象模型假设。
- 因此若要保留 uni-app x 的可能，schema / 校验层应留好替换缝（接口化，移动端可降级为轻校验）——
  这是一条设计约束，不是本篇的决策。

### 3.4 工程化绑定 HBuilderX

- **不支持 CLI 创建项目**：只能 HBuilderX 创建 + HBuilderX cli 打包。
- **不支持 eslint 相关插件**（官方 worktile 文档，2026-01-08）。
- 缓解项：2026 年推出 HBuilderV（VSCode 二开 IDE，内置 uni-agent AI），但**仅支持蒸汽模式项目**；
  另有可装进 VS Code / Cursor 的语言服务插件。
- 后果：共享 tsconfig、ESLint 预设、Turbo 任务图、prepush 门禁都无法按常规 CLI 方式套用；若要
  接入本仓 CI，只能走 HBuilderX cli 打包 + 自建旁路检查。**这是「两条并行工具链」的准确含义。**

### 3.5 生态与组件库

- **组件库是新生态**：官方 uni-ui x 与旧 uni-ui 不兼容（5.34+ 起新组件不再在 VDOM 模式测试）；
  第三方有 TMUI4x / xUI（95+ 组件）、Wot UI（80+）、WXUI；插件市场约 3 千款（官方口径，且以
  `uni_modules` / uts 插件为主）。传统 uni-app 的海量 npm / 插件生态**不能直接搬过来**。
- npm 兼容性：纯 JS 逻辑库（pinia、day.js）可用；lodash 类有坑（见 §3.3）。

### 3.6 案例规模：官方自报，无独立可验证大型案例

- 官方案例页（2026-12-01 更新）共 200+ 案例：蒸汽模式约 130 个——千万级下载 1 个、百万级 5 个、
  十万级 13 个；VDOM 模式约 85 个。页面自述「uni-app x 无运行时数据采集，欢迎开发者提 PR」。
- **第三方可验证案例：未检索到**。典型反例：掘金《用 uni-app x 重构我们的 App》（2026-03-13）
  宣称人力降 60%、包体积 45–52MB→28MB，经核查无公司名、无 App 名、无截图无仓库、数据与官方
  宣传口径雷同、典型导流文结构——判定为**疑似营销软文**，其数字不可作为证据（见 §7）。
- 结论：案例只能证明「有生产使用」，不能证明「大型复杂产品已验证」。

### 3.7 性能声明 vs 独立验证

| 场景                                                            | 官方自测数据                                                                                                                                     | 环境                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| 4050 个 view/text 同屏渲染                                      | Android 273ms vs 原生 View 505ms vs Compose 625.8ms（AOT 拍平后 229.2 / 461.8 / 625.8）；iOS 160.6ms vs UIKit 328.75ms；鸿蒙 267ms vs 原生 804ms | 小米 Fold4 / 骁龙 8Gen3（release 包、控温、Perfetto 校验）；iPhone SE2 |
| 「死亡长列表」（4000 行 / 7.4MB JSON / 2 万元素 / 嵌套 10+ 层） | Android 109fps vs 原生 View 45.35fps、Compose 51.09fps；iPhone 16 Pro Max 111fps vs SwiftUI 49fps                                                | 同上                                                                   |

性质判定：

- **纯官方自测**，无第三方机构参与。可取之处是方法、设备、环境控制写得细，测试代码全部开源
  （`gitcode.com/dcloud/test4050-android`、`test4050-ios`、`AndroidDeadlyList`、
  `iOSDeadlyList-SwiftUI`），官方声明「未对测试例做定向优化」、欢迎他人优化原生写法再对比。
- **独立第三方 benchmark：未检索到任何复现或反驳**（检索范围：GitHub、CSDN、掘金、知乎、OSCHINA、
  51CTO）。目前最高质量的第三方分析是 51CTO 转载的技术评论（2026-09-03），两句结论值得原样引用：
  - 「准确来说应该是：**跨平台 UI Framework，在官方 Benchmark 中跑赢了部分系统原生 UI Framework**」；
  - 「这些都是 DCloud 官方 Benchmark，代表特定测试环境下的结果，**不能理解成所有 App 都能稳定快
    2~3 倍**」。
- **对决策的直接含义**：所有者「必须同页面、同设备、同业务数据实测」的要求，目前没有任何第三方
  数据可以替代或预支。官方开源的对照组代码可作为**方法校准**的起点（先复现 4050 / 死列表，确认
  自己的测试环境没有系统性偏差），但业务页面的列表 / 表单 / 首屏指标必须用自己的页面测。

### 3.8 版本节奏与停维时间表

- 当前版本 **5.38.2026113003**（2026-11-30 发布）；2026 年约 10 个版本，**3–5 周一个**。蒸汽是
  绝对主线：5.26（路由监听、Teleport、devTools、离线 SDK）、5.33（**wgt 热更新支持**、uvue
  script 默认 TS、支付宝小程序）、5.38（蓝牙 API、暗黑模式、大量键盘 / 滚动 / 崩溃修复，
  **字节码编译规则 1→2，含破坏性变更**）。
- 解读：迭代快、修复密是双刃剑——说明核心组件（input / 键盘、list-view、canvas、CSS 一致性）仍在
  密集修补期；字节码规则半年升一个大版本，意味着**锁基座 / 热更新链路有破坏性变更风险**。
- **传统 uni-app 的 App 平台 2027 年初停止维护**（官方文档；DCloud 澄清停更范围不含 Web 和
  小程序，[OSCHINA 报道](https://www.oschina.net/news/503976)）；nvue 与 5+ Runtime 2024 年已停。
- 传统 uni-app 的工程体验其实更贴近本仓：支持 CLI 创建（`npx degit dcloudio/uni-preset-vue#vite-ts`）、
  可在 VSCode + pnpm 下工程化。但它的「Vite」是 uni 内置的固定版本编译链，与桌面 Vite 8 并非同一
  套依赖，两边工具链仍需并行维护；且工程体验不能抵消 App 端停维时间表。

## 4. Capacitor + Taro 深查

### 4.1 Capacitor 9（2026-11-30 GA）

- **版本与维护线**：`latest = 9.0.0`；同时维护 `latest-8 = 8.6.3`、`latest-7 = 7.6.11`；9 Beta
  发布于 2026-10-28。月下载量 2025-12 约 400 万 → 2026-11 约 3300 万（官方博客）。
- **框架无关**：只消费 `webDir` 构建产物，与 Vue / Vite 版本零耦合；官方有专门的 Vue 集成页。
  含义：`apps/mobile-app` 独立配置 Vite + `npx cap add android/ios` 即可接入，不影响桌面工具链。
- **环境要求**：CLI engines 要求 **Node >= 24**（npm 元数据，2026-12-03）——与本仓 `engines`
  一致；npm 12 默认阻止 install scripts，`cap doctor` / `cap migrate` 会提示。
- **9.0 关键变更**：

  | 变更              | 内容                                                                                                                  |
  | ----------------- | --------------------------------------------------------------------------------------------------------------------- |
  | Cordova 兼容层    | 改为可选                                                                                                              |
  | iOS 分发          | Swift Package Manager 成为**唯一**机制（CocoaPods trunk 2026-12-02 起只读，未来弃用）                                 |
  | iOS 入口          | SwiftUI 入口替代 AppDelegate                                                                                          |
  | Android           | 默认开启 R8；支持 Android 17 / iOS 27                                                                                 |
  | Android safe-area | `insetsHandling` 默认 `native`：不再注入 `--safe-area-inset-*` CSS 变量，需改用 `env(safe-area-inset-*)` 或设回 `css` |

- **插件生态**：官方覆盖 Push Notifications、Camera、Filesystem、Preferences（存储）、Geolocation
  等；`@capacitor-community/*` 社区维护线（如 media，已适配 Capacitor 8）。推送的标准做法是官方
  Push Notifications + FCM。
- **热更新在换血期**：Ionic Appflow 2027-12-31 EOL，官方宣布与 **Capawesome** 合作并推荐其为迁移
  对象；**Capgo**（capacitor-updater）是社区最活跃的 OTA 方案（有 2025 年 Apple 审核个例，见 §7）。
  Capacitor 官方明确表示自建 OTA 无技术限制（issue #7088）。
- **已知坑**：键盘弹出时底部 safe-area 膨胀为键盘高度的活跃 issue（#8329，8.0.2 起）；9.0
  `insetsHandling` 升级需自查；WebView 内页面 origin 与 API 域名不同带来的 CORS（`allowNavigation` /
  CapacitorHttp / 服务端 CORS）；iOS 上图片 / 路由 hang 的个案；Quasar 维护的排错清单可当 checklist。
- **CI**：GitHub Actions + Fastlane（Match 管证书）是主流路径；**iOS 构建需 macOS runner 或云构建**
  （Capgo / Capawesome 提供），这是要预留的成本点。

### 4.2 Taro 4.3.x

- **版本与节奏**：4.3.3（2026-11-13）；近一年 4.1.9（2025-11）→ 4.2.0（2026-04）→ 4.3.0
  （2026-09）→ 4.3.3（2026-11），约月更或双月更，`4.3.4-beta.2` 已在跑。
- **活跃度**（2026-12-03 查询）：GitHub 37,768 stars / 1,503 open issues / `pushed_at` 当天。
  鸿蒙侧 Taro on Harmony 已从 ArkTS 升级到 C-API 方案，适配 HarmonyOS NEXT。
- **Vue 3 一等支持**：`@tarojs/plugin-framework-vue3`，peer 为 `vue ^3` / `vite ^4` / `webpack ^5`
  / `vue-loader ^17`；Vue 3.5.47 落在范围内（3.6.0 尚在 RC，暂不建议追新）。
- **Vue3 已知坑**：`<script setup>` 下 Taro 组件事件（如 Button `onClick`）编译到小程序端失效
  （taro#15489）；Vue3 JSX 编译问题；页面中 HTML 标签（`div` 等）不被小程序识别需替换或加插件。
- **定性**：Vue3「成熟可用」，但**不如 React 生态在 Taro 内被验证得充分**——Taro 主力用户与文档
  示例以 React 居多，Vue3 特有 issue 出现频率更高。选型时需接受「遇到问题自己读编译产物」的预期。
- **编译链**：Webpack5（默认）与 Vite（锁 `^4`）双链路。社区共识：Vite 对 **H5 端提速明显，对小
  程序编译提速有限**（小程序是全量编译产物，与 Vite 按需加载机制不合）；实战中有 4.2.1 + Vite
  出现 `common.js` 近 855KiB 的体积问题，以及 NutUI + Vite 编译小程序样式异常的 issue。
  **建议 `apps/miniapp` 生产用 Webpack5**，不追 Vite；这与桌面用 Vite 8 不冲突（各 app 独立工具链）。
- **样式 / 分包 / 调试坑**：`designWidth 750` 与 rpx 转换、大写 `PX` 跳过转换、组件样式隔离需
  `styleIsolation` / `addGlobalClass`、通配符选择器不支持；分包样式覆盖规则、`preloadRule` 仅真机
  生效；开发者工具与真机行为差异常见（分包预下载、部分 API）。

### 4.3 monorepo 共享层的硬约束

1. **Taro 默认不编译 `node_modules` 内代码**，而 pnpm workspace 共享包是符号链接进 `node_modules`
   的。两条解法：① 在 Taro `compile.include` 显式加入共享包路径强制编译；② 共享包 `main` /
   `exports` 指向预编译产物（tsc / jsi 产物）而非 TS 源码。**这是本仓接入 Taro 的第一号坑**，
   P0 PoC 必须先验证。
2. **`@tarojs/*` 全家桶版本必须一致**，建议用根 `pnpm.overrides` 或 catalog 锁定 4.3.x；与
   「新依赖一律走 catalog」的纪律同向。
3. **小程序运行环境无 Node 内置物**：微信小程序 npm 是「构建期静态打包」，运行时没有
   `process` / `Buffer` / `fs` / `crypto`。共享包必须保持纯 TS、零 Node API；主包 2MB 限制要求用
   产物分析确认共享层没把大依赖拖进主包。
4. **HTTP 层注入 adapter**：共享 API 层不要绑死 axios / 浏览器 API——App 端可用 CapacitorHttp 绕
   CORS，小程序端用 `Taro.request`，同一接口两份 adapter 在 PoC 里各调通一次。
5. **zod 的技术可行性**：zod 是纯 JS、零依赖、不用 Node API，可直接在 Taro 小程序运行。口径澄清：
   本仓 `zod 4.6.7` 目前只在 `tooling/vite-config` 的 env schema 使用；ADR 0016 已否决「Zod 作
   前后端统一校验层」，**本篇不重开该决策**，只记「若新端需要本地 schema 校验，技术可行，且可
   作为共享层的一部分」。

### 4.4 「两栈拆分」的行业实践

- 最贴近的公开材料是掘金《多端跨端技术选型：小程序 + H5 + App 的两栈拆分落地》（2025–2026）：
  核心思路即「App 一栈、小程序一栈、逻辑层共享」，与本仓目标结构同构。
- **未检索到名称上完全对口的「Capacitor + Taro」组合完整案例**。当前状态是：**模式有共识、组合
  无网红案例**——模式风险低，但细节（共享包编译、UI 分包边界、CI 双栈编排）必须靠 PoC 自证。
- 社区一致做法：**逻辑层共享、UI 层分治**（`ui-web` / `ui-mini`）；跨端只抽逻辑、类型、schema、
  埋点协议，不抽「跨端 UI 组件」。

## 5. 对比矩阵

评分口径：**强** = 有直接证据支持且无需额外 PoC；**中** = 可行但需要显式配置 / 额外工作，或证据
只到定性；**弱** = 有明确官方限制或证据缺口。评分是 2026-12-03 的定性判断，「依据」列指向本篇
章节，不是新证据。

| #   | 判据                                     | uni-app x（含 Vapor）                                                                        | Capacitor + Taro                                                                                         | 依据               |
| --- | ---------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------ |
| 1   | 目标端覆盖（小程序 + iOS/Android + H5）  | **弱**：Vapor 只覆盖 App 端；小程序无蒸汽概念、Web 蒸汽未上线，两端走 VDOM                   | **强**：App 用 Capacitor、小程序用 Taro、H5 两栈都能出                                                   | §3.1 / §2.2        |
| 2   | Vue 生态贴合与 UI 复用                   | **中**：仅组合式 API、无 mixin，`.uvue` 页面 + CSS 子集；uni-ui x 是新生态，桌面 UI 不可复用 | **强**：标准 Vue 3 SFC；Capacitor 与框架零耦合；Taro Vue3 一等支持（但不如 React 验证充分）              | §3.2 / §4.1 / §4.2 |
| 3   | 共享层复用度（types / utils / contract） | **中**：App 蒸汽端 JS 引擎可跑纯 JS/TS；小程序 / Web 的 VDOM 与 uts 路径受 UTS 子集限制      | **强**：纯 TS、零 Node API 即可；共享包需 `compile.include` 或产物入口                                   | §3.3 / §4.3        |
| 4   | 工具链治理与 CI                          | **弱**：无 CLI 创建、无 eslint 插件、绑定 HBuilderX / HBuilderV，与 pnpm / Turbo 双链并行    | **中**：Capacitor CLI 对齐 Node 24；Taro 工具链独立（Vite 锁 `^4`），需 catalog 分名与独立 CI 任务       | §3.4 / §4.1 / §4.2 |
| 5   | 性能证据强度                             | **弱**：官方自测数据亮眼、代码开源，但零第三方复现；业务页面未验                             | **中**：无「反超原生」类声明，属「不承诺」而非「已证明」；以 PoC 同页面实测为准                          | §3.7               |
| 6   | 生态与组件供给                           | **中**：uni-ui x 新生态 + 第三方组件（95+/80+）+ 插件市场约 3 千款（官方口径）；旧生态不能搬 | **强**：npm 标准生态；Capacitor 官方 / 社区插件覆盖核心能力                                              | §3.5 / §4.1 / §4.2 |
| 7   | 厂商锁定 / 治理风险                      | **弱**：DCloud 单一厂商覆盖语言、IDE、打包、基座、热更新全链；字节码规则已有破坏性变更       | **中**：两个独立上游（Ionic / NervJS），各自可替换；Capacitor 可换壳、Taro 可换小程序框架                | §3.4 / §3.8 / §4.1 |
| 8   | 长期维护风险                             | **中**：蒸汽 2026 才分端上线、核心组件密集修补；DCloud 有主动停平台的历史（2027 时间表）     | **中**：Taro 月更活跃；Capacitor 一年一大版 + 两条维护线；Appflow 退场说明周边服务会退，核心开源不受影响 | §3.8 / §4.1 / §4.2 |
| 9   | 热更新与发版可控性                       | **中**：wgt 热更新 5.33 起支持，但字节码规则 1→2 演示过破坏性变更，鸿蒙 WGT 有配置坑         | **中**：Capacitor OTA 换血期（Appflow EOL → Capawesome / Capgo / 自建）；小程序发版走微信审核            | §3.8 / §4.1        |
| 10  | 学习曲线与人才面                         | **中**：Vue 语法，但 UTS / `.uvue` / CSS 子集 / HBuilderX 都是新知识                         | **强**：标准 Vue 3 + TS + Vite / Webpack，与桌面同心智                                                   | §3.2 / §4.2        |

**读法**：10 条判据里 Capacitor + Taro **8 条领先、2 条打平、0 条落后**（打平的是长期维护风险与
热更新可控性——两案都不是零风险，只是风险来源不同）。uni-app x 唯一可能占优的「一套代码三端」
形态收益，在当前目标端组合下不成立：Vapor 只覆盖一端。注意第 5 条是**证据缺口**而非性能结论，
矩阵不替 PoC 作答。

## 6. 选型建议

### 6.1 主案假设：Capacitor + Taro Vue（两栈）

- 依据：矩阵第 1 / 2 / 3 / 4 / 6 / 10 条；核心是三条——目标端覆盖完整、共享层可原样复用、工具链
  可纳入现有 CI 治理。
- 性质：**假设**，不是已证结论。进入实施需过实施计划里的 **P0 双轨 PoC 门禁**；门禁内容（共享包
  编译、双 adapter、safe-area、端到端一致性、CI 冒烟）由计划篇定义，本篇只给验收方向。
- 形态：`apps/mobile-app`（Capacitor 壳）+ `apps/miniapp`（Taro）两个独立 app；目标拓扑草案归
  计划篇，本篇不展开。

### 6.2 对照轨：uni-app x Vapor PoC

- 目的：把「DCloud 性能优势」从官方声明变成本仓可判定的数据。它不是主案的备胎，而是对「性能是否
  值得换掉标准生态」这个问题的可证伪回答。
- 验收 = **同页面 / 同设备 / 同业务数据实测**，外加共享包编译通过、热更新与发版流程演练。
- 口径提前写死（避免 PoC 变成各说各话）：

  | 维度     | 要求                                                                                             |
  | -------- | ------------------------------------------------------------------------------------------------ |
  | 页面     | 2–3 个真实业务页：复杂表单、长列表、首屏（用本仓 admin 的同类页面改写，不用官方 demo）           |
  | 设备     | 同一台 Android + 同一台 iPhone；release 包、控温；记录机型 / 系统版本                            |
  | 数据     | 同一份业务数据（同规模列表、同字段表单），接口指向同一后端                                       |
  | 指标     | 首屏时间、列表滚动帧率、内存占用、包体积；方法先用官方开源的 4050 / 死列表对照组校准             |
  | 附加门槛 | 共享 `@walnut/types` / `@walnut/utils` 编译通过；zod 若引入需在小程序与 App 两端各跑一次失败路径 |

- 推翻主案的条件：uni-app x 在三端覆盖与共享层复用上同时满足，且性能优势被实测复现。**单端性能
  领先不足以改选型**——因为微信小程序端拿不到蒸汽模式。

### 6.3 传统 uni-app 出局

- 官方时间表：2027 年初停止「老 uni-app 的 App 平台」维护；nvue 与 5+ Runtime 已于 2024 年停维。
- 它的 CLI / VSCode / pnpm 工程体验确实更贴近本仓，但本专项要的是 App 端长期可维护——工程体验
  不能抵消官方停维。
- 传统版仅剩「小程序 + H5」场景仍稳妥；那种场景不在本专项的目标端内。

### 6.4 明确不做

- **不抽跨端 UI 组件**：逻辑层共享、UI 层分治（`ui-web` / `ui-mini`），跨端只抽逻辑、类型、schema、
  埋点协议。
- **不让 `apps/miniapp` 共享桌面 Vite 8**：Taro 编译器 peer 锁 Vite `^4`，生产建议 Webpack5。
- **不把 UTS 引入共享层**，也不为兼容某个框架改写共享包的 TS 类型 / 纯度判据。

## 7. 未核实 / 存疑

| #   | 条目                                              | 证据状态                                                                                                 | 处理                                                                                                                          |
| --- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1   | Capgo OTA 与 Apple 审核的个例                     | Reddit 2025 年报告，经检索摘要转引，未拿到原帖全文；属个例                                               | 记为「合规风险待评估」，不当作 Capgo 不可用的证据；上线前定 OTA 方案时保留自建后手（Capacitor 官方 issue #7088 称无技术限制） |
| 2   | CSDN《为什么我禁止使用 UniAppX》（2025-04-10）    | 正文付费墙，无法完整核实；「插件类型缺失率 60%」为作者自报实测；写作时点在蒸汽模式发布前                 | 只作痛点索引，不作事实来源；其对 UTS 时期的批评部分已被 2026 年回归 JS/TS 间接回应                                            |
| 3   | 疑似营销软文样本（已剔除）                        | 掘金《用 uni-app x 重构我们的 App》（2026-03-13）：无公司名、无 App 名、无截图无仓库，数据与官方口径雷同 | 判定不可采信，已从证据面剔除；「省 60% 人力」「包体积减半」类数字不进本篇                                                     |
| 4   | 官方案例规模                                      | uni-app x 无运行时采集（官方案例页自述），130 个蒸汽案例全部为开发者自报                                 | 只作「有生产使用」的存在性证据，不作采用率或质量证据                                                                          |
| 5   | DCloud 性能 benchmark 的可复现性                  | 测试代码开源、对照组与设备写明，但本次调研未实际跑过                                                     | 状态是「可复现」而非「已复现」；PoC 必须自己跑，且先用官方对照组校准方法                                                      |
| 6   | 鸿蒙侧踩坑（onLaunch 准同步、WGT 热更新配置深坑） | 个人博客（CSDN / 博客园），未在官方文档找到对应条目                                                      | 记为样本外的实现细节，不作选型判据                                                                                            |
| 7   | 「Taro Vue3 不如 React 验证充分」                 | 来自 issue 频率与文档示例分布的观察，非量化统计                                                          | 作为风险提示写进 PoC 清单（taro#15489 等具体场景），不作结论                                                                  |
| 8   | 「两栈拆分」案例                                  | 掘金文（2025–2026）是模式描述，不是同构工程复盘                                                          | 只支撑「模式有共识」，不支撑「组合已有人跑通」                                                                                |
| 9   | 同页面 / 同设备性能实测（原对照实验）             | 2026-12-03 定案 uni-app 出局，对照实验未做                                                               | **2026-12-03 起不再计划实测（出局定案）**；文献口径保留在 §3.7，未来若翻案须另做实测                                          |

## 追记（2026-12-03）：选型定案

> 本节**只追加**：前文 §0–§7 的调研内容与结论按 as-of 快照保留、不改写；本节记录所有者 2026-12-03
> 的定案与边界，覆盖前文的「待验证」口径。

**定案一：uni-app 彻底出局，App 端走 Vue 3 + Vite + Capacitor，小程序走 Taro Vue 3。** 理由（所有者
原话口径）：Vapor 只覆盖 App 端（小程序无收益），App 端直接用 Vue 原生 H5 + Capacitor，选型就此
定案。**不做对照实验**——原计划的 UTS spike 与性能实测全部取消（原实验四）；性能与社区证据的文献
口径不变（仍是官方自测、零第三方复现），未来若翻案须另做实测。

**定案二：「三端同页面打通」实验取消（原实验二）。** miniapp 是独立的一套 UI，不可能复用 web /
mobile-app（H5）的 UI，复用的只有逻辑层；整页三端实验没有必要。边界结论直接成立：**UI 按端独立、
逻辑层共享**，不再作为待验证项。原实验要暴露的小程序坑不丢——`<script setup>` 组件事件绑定、
rpx / 样式隔离、分包 `preloadRule` 真机验证并入实施计划的 miniapp 开发批次注意点与验收项。

**定案三：验证实验收敛为两项。** ①「共享层接入小程序」必做、第一件事：临时 Taro demo 接入既有
共享包（contract / types / utils 等纯 TS 包），验证 `compile.include` / 符号链接包编译、HTTP 注入
`Taro.request` 调通后端、主包 ≤ 2MB；不过关则两端共享逻辑层架构重设计。②「真机与分发链」（原
实验三）：Capacitor 出 Android 真机包（相机拍照上传 + 本地存储登录态两个原生能力，记录键盘 /
safe-area 表现）；iOS 仅要求 CI 能出安装包（真机测试等苹果账号 / macOS 构建资源到位再补）；小程序
分包 `preloadRule` 真机验证一次。

**与实施计划的关系**：批次骨架、P0 验证批与验收项以
[mobile-miniapp-plan.md](../plans/mobile-miniapp-plan.md) 的 2026-12-03 版为准；本篇只保留文献与
定案依据。

## 相关文档

- [mobile-app / miniapp 实施计划](../plans/mobile-miniapp-plan.md) —— 目标拓扑草案、P0 验证批
  门禁、批次与验收
- [i18n 跨端调研](./i18n-cross-end-research.md) —— i18n 拆包方向与 core + adapter 推荐案（实施
  计划的 D9 依据）
- [package 抽离调研](./package-extraction-research.md) —— 共享层形态、platform-any 纯度判据、
  `exports` 与构建形态的真源
- [monorepo 架构地图](/content/monorepo/architecture) —— 「我要加 X 放哪」判据
- [ADR 0016 校验策略](/content/adr/0016-validation-strategy) —— zod 口径的决策来源

## 引用来源

### DCloud（官方）

| 主题                          | 来源                                                                       | 日期            |
| ----------------------------- | -------------------------------------------------------------------------- | --------------- |
| uni-app x 总览                | https://doc.dcloud.net.cn/uni-app-x/                                       | 2026-12-03 更新 |
| 蒸汽模式文档                  | https://doc.dcloud.net.cn/uni-app-x/app-vapor.html                         | 2026-12-03 更新 |
| Android benchmark             | https://doc.dcloud.net.cn/uni-app-x/benchmark/vapor-benchmark-android.html | 2026-12-01 更新 |
| iOS benchmark                 | https://doc.dcloud.net.cn/uni-app-x/benchmark/vapor-benchmark-ios.html     | 2026-08-27 更新 |
| 更新日志（至 5.38）           | https://doc.dcloud.net.cn/uni-app-x/release.html                           | 2026-11-30      |
| UTS 与 TS 差异（50+ 项）      | https://doc.dcloud.net.cn/uni-app-x/uts/uts_diff_ts.html                   | 2026-03-02 更新 |
| 工程化限制（无 CLI / eslint） | https://doc.dcloud.net.cn/uni-app-x/worktile                               | 2026-01-08 更新 |
| 案例页                        | https://doc.dcloud.net.cn/uni-app-x/sample.html                            | 2026-12-01 更新 |
| HBuilderV                     | https://doc.dcloud.net.cn/hbuilderv                                        | 2026            |
| 迁移指南                      | https://doc.dcloud.net.cn/uni-app-x/uniapptox.html                         | —               |

### Capacitor / Taro（官方 + npm 元数据）

| 主题                      | 来源                                                                                           | 日期            |
| ------------------------- | ---------------------------------------------------------------------------------------------- | --------------- |
| Capacitor 9 GA            | https://ionic.io/blog/capacitor-9-now-generally-available                                      | 2026-11-30      |
| Capacitor Vue 集成        | https://capacitorjs.com/solution/vue                                                           | —               |
| Capacitor 插件列表        | https://capacitorjs.com/docs/apis                                                              | —               |
| Appflow EOL 与 Capawesome | https://ionic.zendesk.com/hc/en-us/articles/29907381079831-Native-Builds-and-Live-Updates      | —               |
| 自建 OTA 无技术限制       | https://github.com/ionic-team/capacitor/issues/7088                                            | —               |
| Taro 文档 / 编译配置      | https://docs.taro.zone/docs ；https://docs.taro.zone/docs/config-detail                        | —               |
| Taro 博客（鸿蒙 C-API）   | https://docs.taro.zone/blog                                                                    | —               |
| 微信 npm 支持             | https://developers.weixin.qq.com/miniprogram/dev/devtools/npm.html                             | —               |
| 微信 web-view             | https://developers.weixin.qq.com/miniprogram/dev/component/web-view.html                       | —               |
| npm 元数据（版本 / peer） | `@capacitor/*` 9.0.0、`@tarojs/taro` 4.3.3、`vue` 3.5.47、`@tarojs/plugin-framework-vue3` peer | 2026-12-03 查询 |

### 第三方 / 社区

| 主题                            | 来源                                                                                                                                                    | 日期       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 蒸汽模式技术分析（两句原话）    | https://www.51cto.com/article/854813.html                                                                                                               | 2026-09-03 |
| 2027 停维解读                   | https://zhuanlan.zhihu.com/p/2109296132669052500                                                                                                        | 2026-11-26 |
| DCloud 澄清停更范围             | https://www.oschina.net/news/503976                                                                                                                     | 2026-11    |
| CSDN 批评文（付费墙，谨慎采信） | https://blog.csdn.net/qq_23949975/article/details/147044717                                                                                             | 2025-04-10 |
| 鸿蒙踩坑                        | https://www.csdn.net/detail/webblog_38271298/111201 ；https://www.cnblogs.com/xyyt/p/23512721                                                           | 2026       |
| 组件库                          | https://xui.tmui.design ；https://wot-ui.cn ；https://wxui.cn                                                                                           | —          |
| 跨端选型对照                    | https://cloud.tencent.com/developer/article/2651555                                                                                                     | 2026       |
| 键盘 + safe-area issue          | https://github.com/ionic-team/capacitor/issues/8329                                                                                                     | 8.0.2 起   |
| 无 Ionic 时的 iOS safe-area     | https://forum.ionicframework.com/t/vue3-capacitor-without-ionic-ios-safe-area-issue/250250                                                              | —          |
| Taro Vue3 `script setup` 事件   | https://github.com/NervJS/taro/issues/15489                                                                                                             | —          |
| Taro Vite 分析                  | https://juejin.cn/post/7387793923526524980                                                                                                              | —          |
| Taro `common.js` 体积           | https://nenufm.com/posts/taro-4-2-1-vite-weapp-common-js-size                                                                                           | —          |
| NutUI + Vite 样式异常           | https://github.com/jd-opensource/nutui/issues/3265                                                                                                      | —          |
| Taro monorepo（pnpm workspace） | https://www.csdn.net/detail/weixin_29967445/196240 ；https://my.oschina.net/emacs_7987368/blog/19404410                                                 | —          |
| 两栈拆分选型                    | https://juejin.cn/post/7660185186227339318                                                                                                              | 2025–2026  |
| CI/CD（Fastlane Match）         | https://capgo.app/zh/blog/automatic-capacitor-ios-build-github-action-with-match ；https://github.com/ForkbombEu/ship-capacitor-apps                    | —          |
| Ionic 定位（UI 框架非必需）     | https://capacitorjs.com/docs/getting-started/ui ；https://forum.ionicframework.com/t/ionic-vs-capacitor-where-most-of-the-components-are-bespoke/226450 | —          |
