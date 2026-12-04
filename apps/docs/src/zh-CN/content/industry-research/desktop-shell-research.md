# 桌面端壳选型调研（2026-12）

> **状态：调研 · 2026-12-03 定版（as-of 快照，不随代码维护；2026-12-03 追记定案）**
>
> **定位**：industry-research 栏目的专项调研——给「桌面端壳」第一批次提供事实基线与外部对照。
> 配套实施计划见 [desktop-app-plan.md](../plans/desktop-app-plan.md)（与本篇同期创建），它负责「怎么落、
> 怎么验」；本篇只回答「现状是什么、业界怎么做、据此该往哪走」——不写实施步骤。架构侧现状见同目录
> [package-extraction-research.md](package-extraction-research.md)（共享层形态与 platform-any 纯度
> 纪律的真源，本篇不重复）。执行顺序上，桌面端是**所有新端的第一批次**（所有者 2026-12-03 拍板，
> 见 [mobile-miniapp-plan.md](../plans/mobile-miniapp-plan.md) D11）。
>
> **读者**：评审与执行「桌面端壳」第一批次的仓库所有者与 agent。
>
> **证据口径**：所有数字与结论带 **2026-12-03 检索口径**——官方文档页面更新日期在 2026 年 8–12 月，
> npm 元数据为同日查询。严格区分「官方」与「社区」：上游官方文档 / 仓库标【官方】，博客 / 讨论 /
> 第三方汇总标【社区】；核不到原文的条目一律进 §8。本篇是决策输入而非长期事实库，引用前请按链接
> 重核。
>
> **姊妹篇**：[mobile-app / miniapp 跨端选型调研](mobile-miniapp-selection-research.md)（mobile 批次的
> 选型与定案）与 [mobile-miniapp-plan.md](../plans/mobile-miniapp-plan.md)（其执行计划）。

**关于「建议，非决定」**：壳选型本身**未定案**。§0 第 5 条与 §7 出现的 Electron 主案是**建议**，
不是决定；终审归实施计划篇的验证批与所有者拍板。正文中每处建议都显式标注，事实陈述不带「建议」
字样。

## 0. 结论先行

**一句话：2026 年 AI / 开发工具桌面客户端的主流壳仍是 Electron，Tauri 是有明确期权的轻量挑战者；
两个壳对本仓的技术形态都成立，差别主要在组织成本与移动端期权。**

1. **同类主流 = Electron**：2026 年 AI/开发工具桌面客户端的主流壳仍然是 Electron，Tauri 是明确的
   「轻量挑战者」。本次核查的 8 个点名产品中：Electron 系（ZCode 桌面端、OpenAI Codex App、
   Cursor、VS Code、Cherry Studio、LobeChat）6 个，Tauri 系（ChatWise）1 个，自研 / WebView2
   混合（New Teams）1 个。没有发现 2025–2026 年出现「Electron 大规模向 Tauri 迁移」的行业拐点
   （见 §3 案例表）。
2. **两个壳都成立**：两个壳对本仓的技术形态都成立——Electron 45（2026-10-20 发布）内置 Node 24，
   与仓库 Node >= 24 的要求天然对齐；Tauri 2.x 官方模板含 `vue-ts`，Vite 8（Rolldown 版，
   2026-03-12 发布）已被 `electron-vite` v6（peerDeps `^6 \|\| ^7 \|\| ^8`）和
   `vite-plugin-electron` 明确支持。
3. **套在线站点时 Electron 阻力最小**：若第一批要「快速上市 + kiosk 式套现有在线站点」，Electron 的
   `loadURL` + 成熟 session / 更新体系是阻力最小的路径；Tauri 也能加载远程 URL（capability
   `remote.urls`），但其安全模型默认「只有本地打包代码能调 API」，远程站点模式下壳能力面更受限
   （这既是约束也是安全优势）。
4. **看重体积与移动端时 Tauri 有期权**：若更看重包体积 / 内存 / 移动端复用（mobile 批次在桌面之后），
   Tauri 2 的移动端（iOS / Android）自 2024-10 起随 2.0 GA 稳定，桌面代码可向 mobile 复用，这是
   Electron（需另起 Native / Capacitor 方案）不具备的战略期权。
5. **建议（非决定）**：默认推荐 **Electron（+ electron-vite + electron-builder）作为第一批主案**，
   理由是 TS-only 团队成本最低、同类 AI 产品证据最厚、更新 / 签名工具链最成熟；把 **Tauri 作为
   mobile 批次启动时再评估的方案**（届时「一套 Web 前端 + Tauri 桌面/移动」的期权才真正兑现）。
   若产品形态永远是「套在线站点」，两者都可行，Electron 的远程内容安全文档与案例积累更完整。

## 1. 需求与约束

选型判据来自仓库现状加上所有者的输入。下表是**输入**，不是结论。

仓库侧约束（2026-12-03 读仓口径）：

| 输入          | 现状                                                                                                           | 对选型的约束                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 主产品        | `apps/admin`：Vue 3.5.46 + Vite 8.4.0（Rolldown）SPA                                                           | 壳只消费其构建产物，不重写 UI；渲染层与现有 Vue 心智一致                          |
| 运行时基线    | 根 `engines`：Node >= 24.15.0；pnpm 12                                                                         | 壳工具链的 engines 必须兼容；Electron 45 内置 Node 24 与之一致（版本号本身见 §8） |
| 包管理治理    | catalog strict、`hoist: false`、`minimumReleaseAge: 1440`、`trustPolicy: no-downgrade`、`allowBuilds` 逐条批准 | 新依赖一律走 catalog；`electron` 的 postinstall 需要一次显式的供应链批准          |
| monorepo 编排 | Turbo 三轴 tags（kind / platform / layer）+ boundaries；单包单 platform tag                                    | 壳横跨 web 渲染层与 Node 主进程，现有 platform 取值表达不了（见 §6.5）            |
| CI 与开发机   | GitHub Actions；开发机 Windows                                                                                 | Windows 原生签名 / 打包路径优先；macOS 构建只能靠托管 runner                      |
| 版本管理      | `versioning.fixed` 单一组 + `versioning-config.test.ts` 机械门禁                                               | 壳 app 必须登记进 fixed 组、与全仓同版本；壳独立版本号是一次专项拆组              |
| 共享层        | `platform-any` / `platform-web` / `platform-node` 三值；`platform-any` 准入 = 零平台 API 依赖 + ≥1 真实消费者  | 主进程若要消费 workspace 包，只能在两条 platform 路线中选一条（见 §6.5）          |

所有者输入（分界按 2026-12-03 状态）：

| 输入       | 状态                                                                                   | 对选型的约束                                                                |
| ---------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 执行顺序   | **已拍板**（mobile-miniapp-plan D11）：桌面端壳为第一批次先行，mobile / miniapp 在其后 | 本篇只服务桌面壳；Tauri 的移动端期权留到 mobile 批次真正立项时再评估        |
| 壳的定位   | **已拍板**：更贴近现有 web 生态，「无非就是套壳的选型」                                | 判据以「加载 / 打包现有 web 产物 + 壳能力」为主，不以重写 UI 或换框架为前提 |
| 壳选型     | **未定案**：Electron / Tauri 等同场比较，§7 只是建议                                   | 终审归实施计划篇的验证批与所有者拍板                                        |
| 平台与更新 | 诉求：跨 Windows / macOS / Linux，需要自动更新                                         | 壳必须有更新通道、签名与分发链；三平台可分阶段落地                          |

两点约束补充：

- **「套壳」不等于「只做窗口」**：壳一旦承载登录态、通知、托盘、协议跳转与自动更新，它就是一条
  独立分发通道，更新与签名是硬成本，不是可选装饰。
- **不为桌面壳改写主产品**：`apps/admin` 的工具链与行为保持不变；壳侧的新依赖、新构建配置、
  新 app 包都只加在壳自己身上。

## 2. 候选壳全景

版本快照（npm registry 实查，2026-12-03）：

| 包                    | 最新版  | 备注                                                         |
| --------------------- | ------- | ------------------------------------------------------------ |
| `electron`            | 45.6.0  | Chromium + Node 内置运行时                                   |
| `electron-vite`       | 6.0.0   | 2026-10-14 发布；peer `vite: ^6.0.0 \|\| ^7.0.0 \|\| ^8.0.0` |
| `electron-builder`    | 26.18.0 | 文档站 v26 当前线、next v27                                  |
| `@electron-forge/cli` | 8.0.1   | Electron 官方组织维护                                        |
| `@tauri-apps/cli`     | 2.13.0  | `tauri-plugin-updater` 2.14.1                                |
| `@sentry/electron`    | 8.5.0   | peer `@sentry/node-native` 11.16.0                           |

### 2.1 Electron

- **版本线与节奏**【官方】：Electron 45 于 2026-10-20 发布（Chromium M156 / Node 24），支持最新
  3 个大版本（45 / 44 / 43），43 将于 2027-01-05 停止支持；每 8 周一个大版本，Chromium 通常在新
  稳定版后 1–2 周内跟进。npm 侧 2026-12-03 为 45.6.0。
- **安全更新**：Chromium CVE 节奏回灌到 3 条支持线；Snyk 会追踪其 CVE【社区】。
- **内存 / 包体积口碑**【社区】：空闲内存常被引为 200–400MB（对比 Tauri 30–40MB，或 172 vs
  409MB 两套口径），安装包 150–200MB；但也有实测显示差距因应用而异（一个对比测得 Tauri 仅省约
  5% 私有内存）。
- **安全模型**【官方】：`nodeIntegration` 自 v5 起默认关闭、`contextIsolation` 自 v12 起默认开启、
  `sandbox` 自 v20 起默认开启；加载远程内容时官方要求用 `<webview>` / `WebContentsView` 承载远程
  页面、限制导航与新窗口、设 CSP、校验 IPC sender、启用 Fuses，并坦言「如果你只是要展示一个网站，
  普通浏览器更安全」。
- **Node 能力面**：主进程全量 Node，可写原生模块、消费任意 npm 生态【官方文档体系】。
- **工程生态**：npm + electron-builder 覆盖打包、发布、自动更新与云签名，案例最多。Electron 的
  主进程 Node 版本跟 Electron 发行版走，**不是本仓的 Node 24**——主进程代码不能用「本地能跑」当
  判据。

### 2.2 Tauri 2.x

- **稳定度与节奏**【官方】：Tauri 2.0 于 2024-10-02 GA（含移动端）；2026-09-26 发布 2.12（官方称
  「最大的 2.x 更新」，放弃 Windows 7）；npm 侧 JS API 已至 2.13（Android 返回键回调默认开启等）。
  另有 2025-03-17 的 **Verso（Servo 内核）实验性集成**——指向「WebView 一致性」问题的官方解法
  探索，尚未成为默认。
- **WebView 依赖**：Windows 用系统 WebView2（Evergreen 随系统更新）、macOS WKWebView、Linux
  WebKitGTK——不随应用分发浏览器内核，渲染差异需自担；这正是 Verso / Servo 实验要解决的问题
  【官方 / 社区共识】。
- **Rust 工具链对 TS 团队的成本**【社区 / 分析】：日常业务若纯用前端 + 官方插件可避开写 Rust，但
  一旦需要自定义 Rust 命令（capability 里自定义命令默认全放开，需在 `build.rs` 的
  `AppManifest::commands` 收紧），团队需具备 Rust 能力。
- **插件生态**：官方 plugins-workspace 覆盖托盘 / 通知 / 深链 / 自启 / 更新等高频需求；第三方生态
  明显小于 Electron npm 生态（社区口径，未做定量核实）。
- **移动端现状**【官方】：iOS / Android 属 2.0 GA 的一部分，生产可用；API 并非 100% 平台对齐
  （如部分 badge API 在 Android 是 no-op）。
- **远程 URL 支持**【官方】：capability 支持 `"remote": {"urls": [...]}` 给远程源授权，但文档
  警告 Linux / Android 上无法区分 iframe 请求与窗口本身；默认仅本地打包代码可调 API → kiosk 模式
  下壳能力面天然更保守。
- **更新器**【官方】：v2 updater 强制签名（minisign，「cannot be disabled」）、生产强制 TLS、支持
  静态 JSON（`platforms` 表 + `signature` 字段）或动态服务（无更新返 204）；Windows 复用 NSIS / MSI
  作为更新包，安装时应用自动退出（有 `on_before_exit` 钩子）；桌面 + 移动均支持（Rust >= 1.94）。

### 2.3 NW.js（简查）

- **现状**【官方】：v0.121.0（2026-11-28，Chromium 158），2026 年每月 1–3 个发布，节奏与 Electron
  相当，维护非常活跃。
- **为何不作为主案**：与 Electron 同为「捆绑 Chromium + Node」的重量级路线，但生态规模、工具链
  （官方脚手架 / 更新器 / 文档）、社区案例都显著小于 Electron（社区口径，未定量核实）；其对外
  优势主要是比 Electron 更多的浏览器级 API 自由度，对 admin 场景无增量价值。

### 2.4 Neutralino.js（简查）

- **现状**【官方仓库】：8.7k stars、活跃（2025 roadmap、CI、Discord）；**不捆绑 Chromium**，用系统
  WebView（WebView2 / WKWebView / WebKitGTK），二进制极小、构建秒级；有托盘（zserge/tray）、
  文件系统 / 剪贴板等基础 API；原生操作走 WebSocket + 内置静态服务器架构。
- **为何不作为主案**：无内置自动更新（README 未提及，需自建）；签名 / 分发 DIY；插件 / 深链 /
  多窗口等系统能力面远小于 Electron / Tauri；对需要自动更新 + 三平台 + 后续 mobile 的 admin
  桌面端，能力缺口太大【社区 / 分析】。

### 2.5 Wails（简查）

- **现状**【官方仓库】：**v3.0.0 于 2026-10-26 首个稳定版**（距 2023-01 首个 alpha 近四年），
  v3.1.0（2026-11-01）为当前 latest，周更节奏；需要 **Go 1.26+**；多窗口 / 托盘 / 服务 / 静态分析
  绑定 / 实验性 iOS / Android；v2 仍收关键修复（v2.17.1，2026-11-01，Linux iframe IPC 安全补丁）。
- **远程 URL**【官方】：v3 支持窗口 `URL` 选项 / `SetURL("https://...")` 直接加载外部站点，但
  外部站点拿不到 Wails 运行时绑定（前端桥失效），新窗口请求需监听 WebView2 的
  `NewWindowRequested` 处理。
- **为何不作为主案**：TS-only 团队引入 Go 工具链；v3 稳定版仅 1 个多月，生态 / 最佳实践仍在
  沉淀；移动端仍是实验性【分析】。

**候选小结**：

| 候选       | 判定                                                       |
| ---------- | ---------------------------------------------------------- |
| Electron   | 主案建议（见 §7，建议非决定）                              |
| Tauri 2.x  | 备选；mobile 批次启动时再评估其桌面 + 移动同构期权         |
| NW.js      | 不作为主案：与 Electron 同质，生态 / 工具链 / 案例全面更小 |
| Neutralino | 不作为主案：无内置自动更新，签名 / 分发 / 系统能力缺口大   |
| Wails      | 不作为主案：引入 Go 工具链，v3 稳定期太短，移动端仍实验性  |

## 3. AI 桌面客户端行业案例

| 产品                         | 壳                                                                                       | 证据                                                                                                                                                           | 证据类型                                                                                                                                               | 置信度                                                                  |
| ---------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| **ZCode 桌面端**（Z.ai）     | **Electron 44**（Chromium 152，要求 macOS 13+）                                          | 官方安装文档明文 "ZCode is built on Electron 44"；分发 dmg/exe/AppImage/deb/rpm                                                                                | 官方文档 https://zcode.z.ai/en/docs/install                                                                                                            | 高                                                                      |
| **OpenAI Codex 桌面 App**    | **Electron**（macOS 上还叠加了平台原生 App Sandbox）                                     | OpenAI 成员在 HN："The team actually built the app in Electron specifically so we can support Windows and Linux"；技术博客确认用原生沙箱替代 Electron 默认沙箱 | 官方成员发言（社区帖）https://news.ycombinator.com/item?id=46859673 ；https://ayoalfonso.com                                                           | 高（壳）/ 中（ChatGPT macOS 由原生 Swift 迁至 Electron 一说仅社区报道） |
| **Cursor**                   | **Electron**（VS Code fork）                                                             | DataCamp / Contrary Research 等多方："a fork of VS Code… runs on the Electron framework"                                                                       | 社区（多方一致）                                                                                                                                       | 高                                                                      |
| **VS Code**                  | **Electron**                                                                             | 官方 FAQ 提及 "The Electron shell used by Visual Studio Code"，并持续更新 Electron                                                                             | 官方 FAQ（侧证）https://code.visualstudio.com/docs/supporting/FAQ                                                                                      | 高                                                                      |
| **Cherry Studio**            | **Electron**                                                                             | 官方仓库含 electron-builder.yml；HarmonyOS 变体同栈                                                                                                            | 官方仓库 https://github.com/CherryHQ/cherry-studio                                                                                                     | 高                                                                      |
| **LobeChat 桌面端**          | **Electron**（electron 44.5.1 + electron-builder 26.18 + electron-updater + Vite 8.3.2） | `apps/desktop/package.json` 直接可见；桌面端 2025-05-08 发布                                                                                                   | 官方仓库源码 https://raw.githubusercontent.com/lobehub/lobe-chat/main/apps/desktop/package.json ；https://lobehub.com/changelog/2025-05-08-desktop-app | 高                                                                      |
| **ChatWise**                 | **Tauri**（闭源）                                                                        | 官方 releases 仓库 issue 中出现 "Tauri process"、"tauri://localhost"；Theo 称 "most impressive Tauri app"；其作者自述部分 bug 归因 Tauri 甚至考虑改回 Electron | 官方仓库 artifacts https://github.com/egoist/chatwise-releases/issues/481 ；https://x.com/theo/status/1921863769254219868                              | 高（闭源，但运行时证据确凿；官网不公开技术栈）                          |
| **New Microsoft Teams**      | **放弃 Electron → Edge WebView2 + React**                                                | Neowin 报道微软官方披露 WebView2 安全特性；HN 讨论（内存统计计入 Edge 进程名）                                                                                 | 官方披露的媒体转述 https://www.neowin.net/news/microsoft-has-revealed-more-info-on-the-security-features-in-the-new-teams-app                          | 中高                                                                    |
| （补充）**Ferdium / Rambox** | **Electron**（webview 装载多站点）                                                       | Flathub 页面与仓库 issue 直接可见                                                                                                                              | 官方仓库 https://github.com/ferdium/ferdium-app/issues/1413                                                                                            | 高                                                                      |

**本节结论**：2025–2026 仍被点名的 AI 客户端新品（Codex App、ZCode）选择 Electron 且明确以
「跨 Win/Linux」为由；Tauri 在个人开发者精品（ChatWise）中有成功案例，但作者本人也暴露了 Tauri
的工程摩擦（CPU 占用、开窗速度）。**「同类主流 = Electron」成立，且没有重量级产品从 Electron
迁往 Tauri 的公开案例。**

## 4. 对比矩阵

| 判据                                           | Electron                                                                                                                                                                         | Tauri 2.x                                                                                        | 备注                                                                   |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| 包体积                                         | 安装包 150–200MB【社区】                                                                                                                                                         | 小于 10MB 常见（3.8–5.6MB 案例）【社区】                                                         | Tauri 压倒性；来源：gethopp.app、Medium@haul                           |
| 内存                                           | 空闲 200–400MB 典型                                                                                                                                                              | 30–40MB / 172 vs 409MB 两套口径；有反例仅省 5%                                                   | Tauri 总体占优，幅度因应用而异【社区】                                 |
| 启动速度                                       | 基准线                                                                                                                                                                           | 数倍于 Electron 的冷启动（newstack.dev）【社区】                                                 | —                                                                      |
| 安全模型                                       | `contextIsolation`（v12 默认）+ 沙箱（v20 默认）+ Fuses + checklist【官方】                                                                                                      | capability / ACL：窗口 × 权限 × 远程源，默认仅本地代码可用 API；自定义命令默认放开需收紧【官方】 | 两者都「默认较安全」；Tauri 权限面更细，Electron 文档 checklist 更成熟 |
| Node 能力面                                    | 主进程全量 Node 24（与仓库 Node >= 24 对齐）                                                                                                                                     | Rust 命令 / sidecar 进程；TS 侧仅 IPC                                                            | TS-only 团队：Electron 零新语言；Tauri 深定制需 Rust                   |
| 插件生态（托盘 / 通知 / 深链 / 自启 / 多窗口） | npm + electron-builder 全覆盖，案例最多                                                                                                                                          | 官方 plugins-workspace 覆盖高频项，第三方生态较小【社区口径】                                    | —                                                                      |
| 自动更新                                       | 官方 autoUpdater / Squirrel + electron-updater（generic provider 吃 latest.yml）；Hazel / Nuts / electron-release-server / Nucleus / update.electronjs.org【官方】               | v2 updater：强制 minisign 签名 + 静态 JSON / 动态服务，TLS 强制，桌面 + 移动【官方】             | 双方均可「纯静态托管」；Electron 的生态选项更多                        |
| 签名与分发                                     | electron-builder 集成 Win / macOS 签名公证                                                                                                                                       | tauri CLI 集成签名，公证流程同样要走 Apple / Windows 流程（与壳无关）                            | 签名成本主要由 OS 决定（见 §6.4）                                      |
| 团队技能匹配（TS-only）                        | 最佳：全程 TS                                                                                                                                                                    | 前端 TS；打包 / 插件问题排查常需读 Rust                                                          | 关键软性判据【分析】                                                   |
| Vite 8 + Vue 3 + pnpm 集成摩擦                 | `electron-vite` v6（2026-10）peerDeps `^6 \|\| ^7 \|\| ^8`；`vite-plugin-electron` 适配 Vite 8 的 rolldownOptions【官方仓库】；生产先例：LobeChat 桌面端 = Electron + Vite 8.3.2 | `create-tauri-app` 官方模板含 `vue-ts`；Vite 只是前端构建层，Rust 侧无耦合【官方仓库】           | 双方摩擦都低；Vite 8.0 于 2026-03-12 发布、Rolldown 为默认 bundler     |
| 移动端战略期权                                 | 无（mobile 批次需另选栈）                                                                                                                                                        | iOS / Android 已随 2.0 GA，桌面代码可复用【官方】                                                | 对第二批次的权重                                                       |

## 5. 「套在线站点 vs 打包本地」模式专节

桌面壳有两种基本形态，能力面与风险完全不同；选型前必须先决定形态，否则「选 Electron 还是
Tauri」会被形态差异污染。

| 维度       | loadURL 远程站点（kiosk）                      | 打包本地 dist                                 |
| ---------- | ---------------------------------------------- | --------------------------------------------- |
| 上市速度   | 极快：壳只做窗口 + session + 更新              | 需接入构建流水线                              |
| 内容热更   | 天然（站点即热更，壳更新只管壳本身）           | 走 electron-updater / Tauri updater，受控发布 |
| 离线可用   | 否（除壳 UI）                                  | 是                                            |
| 版本一致性 | 壳与站点版本解耦（需兼容窗口：老壳访问新站点） | 壳 / 内容同版本，无兼容窗口问题               |
| 安全默认   | 需按「不可信内容」加固（见下）                 | 自有代码，风险面小                            |

**Electron 官方对「壳内加载远程内容」的安全要求要点**【官方，2026-12-03 抓取】：

- 远程内容禁用 Node 集成（v5 起默认关）、开 `contextIsolation`（v12 起默认）、开沙箱（v20 起
  默认）——壳要做的不是「开」，而是**别关**。
- `setPermissionRequestHandler`：Electron 默认**自动批准所有权限请求**，壳必须按 origin 校验后
  放行——加载远程站点时这条是必做项。
- CSP：远程 URL 型壳的 CSP 由站点响应头决定（admin 侧已有 `vite-plugin-csp-guard`），壳侧要做的是
  `onHeadersReceived` 层兜底与证书错误拒绝（`certificate-error` 事件不放行）。
- `will-navigate` 校验 + `setWindowOpenHandler` 默认拒绝：远程站点触发的跳转 / 弹窗必须过白名单；
  URL 校验须用 URL 解析器（`startsWith` 会被 `https://example.com.attacker.com` 绕过——官方原文
  警告）。
- `shell.openExternal` 白名单（可致任意命令执行）；IPC 消息校验 `event.senderFrame` 的 **origin
  而非 URL**。
- 避免用 `file://` 加载任何本地资源，改自定义协议（XSS 可借 `file://` 读全盘）。
- **@electron/fuses**：关闭 `runAsNode`、`nodeCliInspect` 等可被外部脚本翻转为 RCE 的开关——远程壳
  的打包步骤应加 fuse 烧制。
- 不向不受信内容裸暴露 IPC（不要传原始 `ipcRenderer.on` / `IpcRendererEvent`，包装回调只出值）。
- 远程站点给独立 `partition`，避免壳级 cookie / storage 混用。
- 官方直言：若目的只是展示网站，普通浏览器更安全——即「kiosk 套壳」必须给出超出浏览器的增量价值
  （单点登录态、通知、托盘、协议跳转、自启等）才值得做。

**Tauri 的对应做法**【官方】：远程源默认无任何 API，需在 capability 显式
`"remote": {"urls": [...]}` 逐项授权；Linux / Android 无法区分 iframe 与窗口来源，需谨慎。→
kiosk 模式下 Tauri 的壳能力面比 Electron 更「锁死」，安全上更保守，功能上更受限。**Wails** 可
`SetURL` 加载远程站，但运行时绑定不注入外部站点——远程模式下基本等于「裸 WebView」。

**session / cookie / 登录态**：Electron 用 `session` 模块（自定义 partition 持久化 cookie，配合
`setPermissionRequestHandler` / 权限事件）是行业成熟做法；Tauri 2 的 WebView 隔离更彻底
（capability 系统），远程站 cookie 交由系统 WebView session 管理。聚合类产品的教训：
Ferdium / Rambox 这类 Electron webview 套壳长期存在「上游站点改版 → 服务损坏 → 用户需重登」的
维护成本（如 Messenger 在 Win11 上损坏的案例）【社区】。

**业界案例**：

- 站点聚合套壳（Ferdium、Rambox）= Electron 主流；专用工具 Nativefier 于 2023 年归档停维护
  （社区报道，本次未能现场核实，见 §8）——纯「套网站」工具的生存状态不佳。
- 混合模式的大厂案例：**New Teams = 本地壳 + 远程 / 受控内容**，但微软选择的是 WebView2 而非
  Electron（Neowin 报道官方披露）。
- AI 客户端（Codex、ZCode、Cherry Studio、LobeChat）普遍是**本地打包 + 云端 API**，而非 loadURL
  远程站点——说明「远程站点套壳」在 AI 类产品中并非主流形态，主流是内容本地渲染。

**本仓含义**（建议，非决定，终审归计划篇）：

- admin 有版本概念、需要离线 / 内网可用性，且 AI 客户端行业主流是本地渲染 → **先以「打包本地
  dist」为主形态**；`loadURL` 远程站作为灰度 / 热修发布通道或演示模式保留。
- 若保留远程形态，必须按上面的 Electron checklist 加固（无 Node 集成、限导航、session 权限白名单、
  CSP、Fuses），并给远程站点独立 partition。
- 两种形态并存时，壳与站点必须做**版本协商**：站点启动时读壳版本（如 `desktop.getVersion()`），
  低于最低要求时降级提示「请更新客户端」，壳与站点才能解耦发版。
- 登录态归属随形态走：远程形态的 cookie 归站点，壳只做 session 容器；本地形态的 origin 由壳固定，
  不能因为换协议 / 换域名导致登录态漂移。

## 6. 工程化要点摘要

本节只摘与选型相关的工程事实；落位、批次与验收细节归实施计划篇。

### 6.1 构建链：electron-vite 6 已支持 Vite 8

- `electron-vite` 6.0.0（2026-10-14）的 peerDeps 为 `vite: ^6.0.0 \|\| ^7.0.0 \|\| ^8.0.0`，与本仓
  catalog 的 `vite: 8.4.0` 兼容（npm registry 实查）。
- 它只是「构建抽象」：main / preload / renderer 三份 Vite 配置 + dev server 编排，**不负责打包
  安装器**，需配 electron-builder 或 Forge。
- 生产先例：LobeChat 桌面端 = Electron 44.5.1 + electron-builder 26.18 + electron-updater + Vite
  8.3.2，2025-05-08 发布。
- **存疑**：electron-vite 6 × Vite 8.4.0（Rolldown）的实跑未见大规模验证，PoC 必做（§8）。

### 6.2 打包器：electron-builder 而非 Forge

- Electron Forge 是 Electron 官方维护，但其 **Vite 插件自 v7.5.0 起标注 experimental**，官方文档
  原文「minor versions may include breaking changes」（2026-12-03 抓取）；主进程 / preload /
  renderer 各一个独立 Vite 构建，`concurrent` 选项（v7.9.0+）用于缓解多构建 OOM。选它 = 接受
  实验性 Vite 集成 + 自建更新（Forge 的 update server 生态弱于 electron-updater）。
- `electron-builder` 26.18.0 是社区维护，但安装器（NSIS / MSI / DMG / AppImage / deb / rpm）、
  发布（GitHub / S3 / R2 / Spaces / Keygen）、自动更新（electron-updater）、Windows 云签名
  （`win.azureSignOptions`）成熟度高。
- 社区共识：「Forge 更顺滑但 Vite 集成有 bug；electron-builder 更成熟但配置重」【社区】。
- **建议（非决定）**：`electron-vite + electron-builder` 是当前 Vite 8 兼容面上摩擦最小的组合。

### 6.3 自动更新：最小形态是静态托管

- **electron-updater（6.8.11）**【官方】：provider 覆盖 generic（唯一需手工上传产物与元数据的）、
  GitHub Releases、S3、DigitalOcean Spaces、Cloudflare R2、Keygen、Bitbucket、GitLab；私有 GitHub
  仓库的 token 会明文写进 `app-update.yml`，官方标注该形态「only for very special cases」。
- 通道文件为 `latest.yml` / `latest-mac.yml` / `latest-linux.yml`，beta / alpha 即 `beta.yml` /
  `alpha.yml`；`allowDowngrade` 控制降级，回滚坏版本必须发更高版本号。
- 差异下载：每个产物附 `<artifact>.blockmap`，按 HTTP Range 只拉变化字节；v3 格式（要求
  electron-updater >= 7）配合 `nsis.differentialPackage: "store-asar"` +
  `asar.contentAlignment: 512` 可把「改一行代码」的传输量压到约 10KB；blockmap 超过更新体积
  1/16 则退全量。
- 2026 年新形态（v27 线）：更新清单默认要求 **Ed25519 签名**（无内嵌公钥则跳过并警告，
  `updateManifest: false` 显式豁免）；Windows NSIS 更新内置 Authenticode 验证；
  `allowInsecureFeed` 默认 false（强制 https，回环地址例外）；灰度走清单内 `stagingPercentage`。
  这些是新版行为，落 26.x 还是 27.x 需按锁定版本核对（§8）。
- 平台限制：macOS 自动更新**必须已签名**（Squirrel.Mac），且 zip 产物是必需目标；Windows 只支持
  NSIS；Linux 支持 AppImage / deb / rpm / pacman，其中 deb / rpm / pacman 无包签名校验。
- **Tauri updater（2.14.1）**【官方】：静态 JSON 端点（`latest.json`，键为 `version`、
  `platforms."OS-ARCH".{url,signature}`）；签名强制、不可关闭（`tauri signer generate`，公钥写进
  `pubkey`，CI 注入 `TAURI_SIGNING_PRIVATE_KEY`），**私钥丢失则无法向存量用户发更新**；生产强制
  TLS；Windows 安装时应用自动退出，需 `on_before_exit` 钩子收尾。
- **远程壳的更新语义收窄**：业务迭代全在服务端，壳的更新只剩三类——Chromium / Node 安全补丁、
  壳原生能力变更（IPC API 面、协议注册）、依赖 CVE。**壳更新通道必须建，但可慢节奏（安全补丁
  季度级）**；站点侧永远不需要等壳发版。
- 两边都能「自建极简」：electron-builder 的 generic provider = 静态托管 `latest.yml` + 安装包；
  Tauri updater = 静态 `latest.json` + `.sig`。**托管差异不构成选型权重**。

### 6.4 签名资源是最大现实门槛

| 项           | 门槛                                                                                                                        | 量级 / 成本                                                                                | 性质                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------- |
| Windows 签名 | Azure Artifact Signing（原 Trusted Signing，2025 更名）：组织身份验证；个人开发者目前限美国 / 加拿大；Basic 5000 签名 / 月  | 社区报道 Basic $9.99 / 月、Premium $99.99 / 月（官方定价页未直接核实）；身份验证数天至数周 | 半硬资源                      |
| macOS 分发   | Apple Developer Program（Developer ID）+ 签名 + 公证（notarization）+ staple                                                | 99 美元 / 年                                                                               | 硬资源，无则 macOS 分发不可行 |
| macOS CI     | 托管 runner $0.062 / 分钟，约为标准 Linux（$0.006）的 10.3 倍；免费额度 2025 起改按美元计（Free $12 ≈ 190 分钟 macOS 构建） | 双架构一轮发布矩阵约 30–60 分钟 runner 时间                                                | 硬资源                        |
| Linux        | 无强制代码签名机制                                                                                                          | 0                                                                                          | 可控                          |

补充事实【官方】：

- 2023-06 起 CA/Browser Forum 要求 OV / EV 私钥落硬件令牌 / HSM；2024 年起 Microsoft 从 Trusted
  Root Program 移除了 EV 的 SmartScreen 特殊待遇，「EV and OV certificates now build SmartScreen
  reputation the same way」——EV「立即过 SmartScreen」的旧红利已不存在。
- Win11 开启 Smart App Control 时未签名应用直接阻断且无法逐应用放行；未签名应用下载与首启双警告。
- macOS Sequoia（2024-10）起移除「右键打开」绕过 Gatekeeper，未公证 App 只能走「系统设置 →
  隐私与安全性 → 仍要打开」；Apple Silicon 上从网络下载的未签名 app 直接报「已损坏」。
- Electron 侧额外约束：Squirrel.Mac 自动更新、`safeStorage`（Keychain）、
  `app.setLoginItemSettings` 在未签名 / 未公证时都会异常或静默失败。
- **建议（非决定）**：签名预算先行——Windows 走 Azure Artifact Signing，macOS 上 Apple Developer
  与公证在第一批就立项；若两者短期都不落地，第一版只做 **Windows 未签名分发 + SmartScreen 放行
  指引**，macOS 矩阵等资源到位再开。

### 6.5 进程模型与 platform 轴矛盾

- **Electron**：主进程 = 全量 Node（fs / net / child_process / native addons 皆可用），但其 Node
  版本跟 Electron 发行版走，不是本仓的 Node 24；渲染进程 = 沙箱 Chromium，官方模式是 preload +
  contextBridge + IPC（`remote` 模块已移除多年）。
- **对 monorepo 共享包的意义**：桌面端是唯一能同时消费 `platform-node` 能力（主进程）与
  `platform-web` 能力（渲染层）的端；但 turbo boundaries 是**包粒度**的，壳 app 内部的
  main / renderer 划分 boundaries 看不见——「渲染层不得触 Node」要靠 Electron 自身的
  contextIsolation / sandbox 保证，不能指望 turbo。
- **platform 轴取值矛盾**：现有规则 `platform-web: allow [platform-web, platform-any]`（前端不得
  消费 Node 包）与 `platform-node: allow [platform-node, platform-any]` 意味着**单 tag 的 app 包
  不可能同时合法依赖 `@walnut/ui`（platform-web）与任何 platform-node 共享包**。

两条落位路线（建议，非决定，终审归计划篇）：

| 路线                     | tags 与 boundary 变更                                                                                                                                          | 成立前提                                                                                                       | 代价                                                                                                |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A：零改动                | `tags: ["kind-app", "platform-web"]`，与 admin 同构                                                                                                            | 主进程不依赖任何 workspace 的 platform-node 共享包；壳需要的 Node 能力全部由 npm 外部依赖（electron 生态）提供 | 主进程与共享逻辑的复用只能靠复制，或把共享包上收为 platform-any（纯 TS、无 Node API）               |
| B：新增 platform-desktop | `tags: ["kind-app", "platform-desktop"]`；boundaries 加 `platform-desktop: allow [platform-web, platform-node, platform-any]`；`tag-axis-value` 白名单加一个值 | 壳主进程确定要消费 workspace 内 platform-node 包（如复用 contract 的 Node 侧传输、桌面专属 backend 桥）        | 改 `check-turbo-cache.ts` + 根 `turbo.json` + 反向断言；与 mobile-miniapp-plan P0-B 第 4 步先例一致 |

- 不建议给 desktop 用 `platform-node`（会断掉 `@walnut/ui` 等 web 库）；也不建议复用
  `platform-web` 却偷偷依赖 node 包（boundaries 立即判红）。
- layer 轴：壳不属于 infra，建议不声明（三轴允许 0..1 个 layer-\*）。

### 6.6 pnpm / Turbo 接线纪律

- **allowBuilds 是一次供应链批准**：`electron` 包的 postinstall（下载 Electron 二进制）在 pnpm 10+
  默认被拒；本仓「依赖构建脚本逐条列出」的纪律要求把 `electron`（及 electron-builder 若有脚本）
  加进 `allowBuilds` 白名单——这是有意的批准动作，不是顺手 install。
- **minimumReleaseAge 同样生效**：`minimumReleaseAge: 1440` + `trustPolicy: no-downgrade` 对
  electron / electron-builder 同样适用，新版本要放满 1 天才能装，CI 与本地天然一致。
- **缓存取舍**：安装器打包（electron-builder / tauri build）产物几十 MB、输入含版本号与图标等，
  进 turbo 缓存收益低且会吃满 5GB `cacheMaxSize`——打包任务建议 `cache: false`；`build` 的
  `dist/**` 进缓存，inputs 需带 `env-local/**`（与 admin 同款）。
- **Tauri 的额外项**：`src-tauri/target/**` 必须排除在 turbo inputs 之外，否则 Rust 增量产物会让
  每次哈希全变。
- **versioning.fixed 登记是硬性**：壳 app 必须追加进 `pnpm-workspace.yaml` 的 fixed 单一组；
  `versioning-config.test.ts` 与 `pnpm change check` 都按「组成员数 == 有 version 的 workspace 包数」
  机械拦。壳与全仓同版本的冲突解法：**安装器只在 tag 发布时构建，日常 bump 不产安装器**；壳要
  独立版本号是一次专项拆组，不建议现在做。
- **@walnut/vite-config 复用面**：只复用 `useBuildEnv` 与 env schema；`createVitePlugins` 的插件表
  （cdn-import / obfuscator / compression / analytics / legacy）是 admin 站点特化，远程壳 renderer
  极薄，整表复用只会把无关插件拖进壳构建链。

### 6.7 CI 门禁取舍

- **PR 门禁（ci.yml）**：零新增 job。新包进 workspace 后自动被
  `turbo run lint / types:check / test --affected` 与 `pnpm walnut lint:turbo-cache` 覆盖（后者会
  强制补三轴 tags 与反向断言）。门禁口径 = `build`（electron-vite 产物，**不打包安装器**）：打包
  依赖下载 Electron 二进制（首次数百 MB）且分钟级，放 PR 会拖垮门禁时长。
- **发布门禁（release.yml 或新 desktop-release.yml）**：tag 触发、`windows-latest` 起
  （electron-builder NSIS 在 windows runner 开箱即用），`dist:pack` + 签名 + 产物上传 GitHub
  Releases；macOS 矩阵**等签名资源到位再开**。
- **冒烟**（建议，非决定）：现有 `pnpm walnut smoke:dist` 的静态 API 负对照机制可平移为「壳加载
  dist-staging 站点 + 断言错误屏」的 Playwright 用例，挂进 e2e nightly，不进 PR 门禁。
- **门禁三表同步纪律**：新增任何 `walnut` 命令要同时改 `prepush.ts` / `local-ci.ts` /
  `release/steps.ts` 三张表并补钉死测试（Rust 工具链评估 §2 风险 3 的原文提醒，同样适用于桌面
  批次）。

## 7. 选型建议（建议，非决定）

> **本节全部是建议，不是决定。** 事实依据见 §2–§6；终审归实施计划篇的验证批与所有者拍板。
> 任何一条在验证批被推翻都不影响前文的事实陈述。

### 7.1 主案建议：Electron + electron-vite + electron-builder（建议，非决定）

三条理由：

1. **同类证据最厚**：本次 8 个案例中 6 个 Electron，且最新 AI 产品（Codex App、ZCode）以 Electron
   换取 Win/Linux 覆盖，与「跨三平台 + 自动更新」的诉求同构；没有重量级产品从 Electron 迁往
   Tauri 的公开案例。
2. **TS-only 团队零新语言**：Electron 45 内置 Node 24 与仓库 Node >= 24 直接对齐；主进程可直接
   消费 Node 生态，不需要 Rust 工具链（CI + 开发机双份成本），也没有 serde / 错误类型 / async
   所有权的额外心智。
3. **Vite 8 集成已被官方支持且有生产先例**：`electron-vite` v6 peerDeps 放行 `^8`，LobeChat 桌面端
   已在生产跑 Electron + Vite 8.3.2；自动更新 / 签名 / CI 的文档与踩坑积累是所有壳中最全的。

代价：包体积 150–200MB、内存 200MB 级——对内部 admin 工具通常可接受。若安装器体积成为产品级
约束（面向公众分发、弱网下载），再回到 Tauri 同场对比；那是另一个决策点，不是本批次的阻塞项。

### 7.2 Tauri 留给 mobile 批次（建议，非决定）

- Tauri 2 的「桌面 + 移动同构」期权只有在 mobile 真正立项时才兑现；现在选 Tauri，等于为尚未启动
  的批次先付 Rust 工具链与团队能力成本。
- 届时若前端已按「壳无关」方式组织（通信走抽象层，而不是直接依赖 electron API），从 Electron
  迁 Tauri 的窗口仍然存在；反之，壳 API 散落在业务代码里，任何迁移都会变成重写。
- 因此本条建议的实质不是「永远不用 Tauri」，而是**把 Tauri 的比较时点推到 mobile 批次启动时**，
  与 mobile-miniapp-plan 的 D11 执行顺序一致。

### 7.3 架构红线：桌面壳 API 收敛在 shim 模块（建议，非决定）

- 所有壳能力调用（窗口控制、托盘、深链、更新器、版本查询）**必须收敛在一个 shim 模块里**（典型
  形态是 preload + 一层 `desktop` API 模块），业务与渲染层不得直接 `import electron`。
- preload 暴露面就是壳对站点的**对外契约**：必须版本化，站点启动时探测（如
  `desktop.getVersion()`），低于最低版本时降级提示。这样壳与站点才能解耦发版。
- 这条红线是路线 A 的复用前提，也是未来 Tauri 迁移的唯一低成本路径；它比「现在选哪个壳」更
  难事后补救。

### 7.4 与建议配套的两个前置（建议，非决定）

- **形态**：先以「打包本地 dist」为主形态，`loadURL` 远程站作为灰度 / 热修 / 演示通道；远程形态
  必须按 §5 的 Electron checklist 加固。
- **预算**：Windows 签名（Azure Artifact Signing）与 macOS（Apple Developer + 公证）在第一批就
  立项；资源不到位时第一版只做 Windows 未签名分发 + SmartScreen 放行指引。

## 8. 未核实 / 存疑

两份报告的存疑清单合并去重后如下；「处理」列是引用本篇时的口径。

| #   | 条目                                               | 证据状态                                                                                                                                     | 处理                                                         |
| --- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 1   | Azure Artifact Signing 定价与组织资格              | 官方定价页动态渲染（抓到 "$-" 占位），$9.99 / $99.99 来自社区；组织可用国家清单、「3 年税史组织」门槛未复核；个人限美 / 加有官方 Q&A 佐证    | 立项前按官方定价页与资格页重核；预算按社区数字上限预留       |
| 2   | GitHub Actions 计费口径                            | 价格为第三方博客汇总（含 2026-03 自托管平台费）；官方 2025 起改美元额度（$12 / $18 / $300），旧「2000 分钟」口径已过时；M1 runner 费率未给出 | 以 docs.github.com billing 为准；CI 预算按 macOS 10× 估算    |
| 3   | electron-updater「签名清单强制」所属版本线         | Ed25519 清单签名、`allowInsecureFeed`、`onNextLaunch` 等属新版行为；落 electron-builder 26.x 还是 next 27 未定                               | 锁定 electron-builder 版本后按该版本文档核对；PoC 验证更新链 |
| 4   | Tauri deep-link 插件的 Windows 支持                | 插件总览页摘要称「不含 Windows」，与插件文档惯例（桌面三平台含 Windows 注册表方案）冲突，疑为抓取摘要误读                                    | 到插件页核实；不影响桌面主案，mobile 批次评估前必须有结论    |
| 5   | Electron 45 内置 Node 版本                         | 未核实（影响主进程 API 使用判据）                                                                                                            | PoC 时以 `process.versions.node` 实测，并写进 CI 冒烟        |
| 6   | electron-vite 6 × Vite 8.4.0（Rolldown）实跑兼容性 | peer 范围兼容，但缺实测证据；Rolldown 形态下 main / preload 双格式产物组合未见大规模验证                                                     | PoC 必做；不通过则重评构建链                                 |
| 7   | Electron 45 = Chromium M156                        | 来自 endoflife.date 第三方汇总，未在 electronjs.org 官方页面复核                                                                             | 引用时标第三方；以 Electron 官方发布说明为准                 |
| 8   | Tauri 版本口径                                     | 官方博客 2.12（2026-09-26）vs Wikipedia / npm 的 2.13（JS API）；core crate 与 npm 包版本号不完全同步                                        | 引用时注明是 core 还是 npm 包                                |
| 9   | tauri-action 的 action 主版本                      | 官方 pipeline 页写 `@v1`（2026-12-03 抓取），与历史 `@v0` 惯例不一致                                                                         | mobile 批次接线时按 action 仓库 README 核实                  |
| 10  | tauri-plugin-sentry 的维护归属                     | getsentry/sentry-tauri 与 crates.io 的 tauri-plugin-sentry 0.7.0 的官方 / 社区界线未厘清                                                     | 若采用，先核维护方与发布节奏                                 |
| 11  | Forge Vite 插件是否已脱离 experimental             | 2026-12-03 抓取的官方配置页仍为 experimental                                                                                                 | 每季度复查；不因「官方」标签选它                             |
| 12  | ChatWise 闭源证据口径                              | 官方从未公开技术栈；Tauri 结论来自 releases 仓库运行时痕迹与社区评价                                                                         | 高置信但非官方声明；案例表已标「闭源」                       |
| 13  | ChatGPT macOS 从原生 Swift 迁至 Electron           | 仅社区技术博客链条 + HN 讨论，无 OpenAI 官方声明                                                                                             | 不作事实引用，只作传闻                                       |
| 14  | Codex App 的 Windows / Linux 发布现状              | HN 评论称「coming very soon」（2026），是否已发布未核实                                                                                      | 案例表只引用「Electron 换跨平台」的官方成员发言              |
| 15  | ZCode「开源 + SourceForge 镜像」之说               | 来自搜索摘要，未在官方渠道确认其源码可得性                                                                                                   | 不写入正文事实；只保留「Electron 44」的官方安装文档证据      |
| 16  | Nativefier 归档状态                                | 2023 归档、推荐替代品之说未现场核实 GitHub 页面                                                                                              | 只作「纯套网站工具生存状态不佳」的旁证                       |
| 17  | NW.js 社区规模 / Neutralino 无内置更新器           | 为定性结论，未做定量 / 文档级核实                                                                                                            | 作为「不作为主案」的辅助理由，不作硬判据                     |
| 18  | Cherry Studio / Tauri 官方插件的数量级对比         | 生态规模未做定量统计                                                                                                                         | 只写「第三方生态较小」，不写倍数                             |
| 19  | 检索限流影响                                       | 部分搜索曾受 429 限流，Wails 文档细节、Ferdium 定位依赖单次抓取                                                                              | 引用前重核；不影响主结论                                     |

## 追记（2026-12-03）：选型定案

> 本节**只追加**：前文 §0–§8 的调研内容、建议与存疑表按 as-of 快照保留、不改写；§0 第 5 条与 §7
> 的「建议」由本节升级为定案记录；§8 中 Azure 定价等因本次搁置而失效的口径，以本节为准。

**定案一：壳 = Electron（electron-vite + electron-builder）。** 依据：所有者拍板 + 行业证据补强——
DeepSeek Harness 官方桌面端亦为 Electron（薄 Electron 层包 Web UI、内置 Node 运行时；2026-09 报道，
非官方技术文档：
[Binance Square 报道](https://www.binance.com/en/square/post/09-15-2026-deepseek-harness-desktop-app-appears-in-official-repository-366805153281047) 与
[OrcaRouter 报道](https://orcarouter.ai/blog/deepseek-harness-desktop-app)；其签名做法未核实，不采信）。
所有者口径「这赛道没有别的太好竞品」。**Tauri 对照 spike 取消**（原 §7.2 的「推到 mobile 批次」不再
作为实施动作）；Tauri 期权仅靠 §7.3 的 shim 架构红线保留——壳 API 收敛单模块，未来换壳只重写壳层。

**定案二：主形态 = 打包本地 dist。** loadURL 远程站仅作演示 / 灰度模式保留（§5 的形态判断转为定案）。

**定案三：签名 = 第一版不签名。** 不引入云端签名服务（Azure Artifact Signing 搁置 / 否决）与密钥
管理；Windows 产物走内网 / 可信渠道分发，随包交付 SmartScreen / Smart App Control 放行指引。未来
出现真实对外分发需求时，优先评估**本地离线路径**（OV 证书硬件 token、开发机手工签）；云签名服务
不是默认选项。§6.4 的签名资源清单保留作触发时的评估底稿。

**定案四：macOS = Windows-first 分期。** Apple Developer 账号与 macOS CI 等真实 mac 用户 / 需求
出现再启动（§1 的「三平台可分阶段」按此执行）。

**定案五：tags = 路线 A。** 桌面壳 tags = kind-app + platform-web（与 admin 同构）；配套红线「主
进程不依赖 workspace 内 platform-node 共享包」（Node 能力来自 electron 生态 npm 外部依赖）；不新增
platform-desktop。与 mobile 篇 miniapp 的 platform-mini 取值互不牵连。

**批内默认值（按建议落地）**：桌面 tsconfig = `ts.json`（主进程 Node TS；renderer 若长出 SFC 局部
覆写 vue.json）；electron-builder 26.x 稳定线起步，27 线（Ed25519 清单签名等新行为）在 P4 前评估；
Linux 维持不做（红线）。实施接线见 [desktop-app-plan.md](../plans/desktop-app-plan.md) 的 D3–D6 与
§5。

## 相关文档

- [desktop-app-plan.md](../plans/desktop-app-plan.md) —— 配套实施计划：壳落位、P0 验证批、批次与
  验收
- [mobile-app / miniapp 实施计划](../plans/mobile-miniapp-plan.md) —— 新端执行顺序的 D11 来源；
  mobile / miniapp 批次的目标拓扑与验收
- [mobile-app / miniapp 跨端选型调研](./mobile-miniapp-selection-research.md) —— 姊妹篇，mobile 批次
  的选型与定案
- [package 抽离调研](./package-extraction-research.md) —— 共享层形态、platform-any 纯度判据、
  `exports` 与构建形态的真源
- [Rust 化工具链迁移评估](./rust-toolchain-migration-assessment.md) —— Rust 工具链的团队成本口径
  （Tauri 评估的依据）

## 引用来源

### 官方

| 主题                                 | 来源                                                                                                      | 日期            |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------- | --------------- |
| Electron 版本线与支持窗口            | https://electronjs.org/docs/latest/tutorial/electron-timelines ；https://releases.electronjs.org/schedule | 2026-12-03 抓取 |
| Electron 安全清单                    | https://electronjs.org/docs/latest/tutorial/security                                                      | 2026-12-03 抓取 |
| Electron 自动更新                    | https://electronjs.org/docs/latest/tutorial/updates                                                       | 2026-12-03 抓取 |
| Electron 代码签名                    | https://electronjs.org/docs/latest/tutorial/code-signing                                                  | 2026-12-03 抓取 |
| Electron deep link                   | https://www.electronjs.org/docs/latest/tutorial/launch-app-from-url-in-another-app                        | 2026-12-03 抓取 |
| WebContentsView 迁移                 | https://electronjs.org/blog/migrate-to-webcontentsview                                                    | —               |
| Forge Vite 插件（experimental 原文） | https://www.electronforge.io/config/plugins/vite.md                                                       | 2026-12-03 抓取 |
| electron-builder 自动更新            | https://www.electron.build/docs/features/auto-update                                                      | 2026-12-03 抓取 |
| electron-builder Windows 签名        | https://www.electron.build/docs/features/code-signing/code-signing-win                                    | —               |
| Tauri 博客与 2.12                    | https://tauri.app/blog/ ；https://v2.tauri.app/blog/tauri-2.12                                            | 2026-09-26      |
| Tauri 2.13 发布                      | https://tauri.app/release/tauri/v2.13.0                                                                   | —               |
| Tauri capabilities                   | https://v2.tauri.app/security/capabilities/                                                               | 2026-12-03 抓取 |
| Tauri updater                        | https://v2.tauri.app/plugin/updater/                                                                      | 2026-11-25 更新 |
| Tauri Windows 安装器                 | https://v2.tauri.app/distribute/windows-installer/                                                        | 2026-12-03 抓取 |
| Tauri Windows 签名                   | https://v2.tauri.app/distribute/sign/windows/                                                             | 2026-12-03 抓取 |
| Tauri macOS 签名                     | https://v2.tauri.app/distribute/sign/macos/                                                               | 2026-12-03 抓取 |
| Tauri 命令模型                       | https://v2.tauri.app/develop/calling-rust/                                                                | 2026-12-03 抓取 |
| Tauri 前置依赖                       | https://v2.tauri.app/start/prerequisites/                                                                 | 2026-12-03 抓取 |
| Tauri GitHub 流水线                  | https://v2.tauri.app/distribute/pipelines/github/                                                         | 2026-12-03 抓取 |
| NW.js 发布                           | https://nwjs.io/blog/                                                                                     | 2026-11-28      |
| Neutralino 仓库                      | https://github.com/neutralinojs/neutralinojs                                                              | 2026-12-03 抓取 |
| Wails releases                       | https://github.com/wailsapp/wails/releases                                                                | 2026-12-03 抓取 |
| Wails 窗口选项                       | https://wails.io/features/windows/options                                                                 | —               |
| Azure Artifact Signing 总览          | https://learn.microsoft.com/azure/artifact-signing/overview                                               | 2026-08-03 更新 |
| Azure Artifact Signing 定价          | https://azure.microsoft.com/en-us/pricing/details/artifact-signing                                        | 2026-12-03 抓取 |
| Azure 个人开发者资格（Q&A）          | https://learn.microsoft.com/en-au/answers/questions/6034844/                                              | 2025            |
| GitHub Actions 计费                  | https://docs.github.com/en/billing/concepts/product-billing/github-actions                                | 2026-12-03 抓取 |
| Apple 公证 / Gatekeeper              | https://support.apple.com/en-us/102445                                                                    | —               |
| Vite 8 发布                          | https://vite.dev/blog/announcing-vite8                                                                    | 2026-03-12      |
| electron-vite npm 元数据             | https://registry.npmjs.org/electron-vite/latest                                                           | 2026-12-03 查询 |
| create-tauri-app                     | https://github.com/tauri-apps/create-tauri-app                                                            | —               |
| Sentry Electron                      | https://docs.sentry.io/platforms/javascript/guides/electron/features/native-crash-reporting               | —               |
| VS Code FAQ（Electron 侧证）         | https://code.visualstudio.com/docs/supporting/FAQ                                                         | —               |
| ZCode 安装文档（Electron 44）        | https://zcode.z.ai/en/docs/install                                                                        | —               |
| Cherry Studio 仓库                   | https://github.com/CherryHQ/cherry-studio                                                                 | —               |
| LobeChat 桌面端 package.json         | https://raw.githubusercontent.com/lobehub/lobe-chat/main/apps/desktop/package.json                        | —               |
| LobeChat 桌面端发布记录              | https://lobehub.com/changelog/2025-05-08-desktop-app                                                      | 2025-05-08      |
| ChatWise releases 仓库               | https://github.com/egoist/chatwise-releases/issues/481                                                    | —               |
| Wails issue #1516                    | https://github.com/wailsapp/wails/issues/1516                                                             | —               |
| Ferdium issue #1413                  | https://github.com/ferdium/ferdium-app/issues/1413                                                        | —               |

### 社区 / 第三方

| 主题                            | 来源                                                                                                                                        | 日期            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Electron 生命周期（第三方汇总） | https://endoflife.date/electron                                                                                                             | 2026-11-25 数据 |
| Electron CVE 追踪               | https://security.snyk.io/package/npm/electron                                                                                               | —               |
| Tauri vs Electron 体积 / 内存   | https://www.gethopp.app/blog/tauri-vs-electron                                                                                              | —               |
| 反例 benchmark（仅省约 5%）     | https://dawloom.com/blog/tauri-vs-electron-vs-wpf-benchmark                                                                                 | —               |
| Tauri 版本记录（Wikipedia）     | https://en.wikipedia.org/wiki/Tauri_(software_framework)                                                                                    | 2026-03         |
| electron-vite 活跃度            | https://gitranks.com/repo/alex8088/electron-vite/contributors                                                                               | 2026-12-03 查   |
| electron-builder vs Forge       | https://www.deskifier.com/blog/electron-forge-vs-electron-builder                                                                           | 2026            |
| r/electronjs 打包器讨论         | https://www.reddit.com/r/electronjs/comments/1lcykyp/                                                                                       | 2025            |
| Codex App 团队发言（HN）        | https://news.ycombinator.com/item?id=46859673                                                                                               | —               |
| Codex App 第三方分析            | https://ayoalfonso.com                                                                                                                      | —               |
| Cursor 壳证据                   | DataCamp / Contrary Research（第三方分析，报告转引，无单链）                                                                                | —               |
| New Teams 安全特性（媒体转述）  | https://www.neowin.net/news/microsoft-has-revealed-more-info-on-the-security-features-in-the-new-teams-app                                  | —               |
| ChatWise 社区评价（Theo）       | https://x.com/theo/status/1921863769254219868                                                                                               | —               |
| Ferdium 站点损坏案例            | https://www.reddit.com/r/ferdium/comments/1sqe62d/                                                                                          | —               |
| Gatekeeper 变更讨论（HN）       | https://news.ycombinator.com/item?id=41184553                                                                                               | —               |
| GitHub Actions runner 价格汇总  | https://avrea.com/blog/github-actions-runners                                                                                               | —               |
| 2026 GitHub Actions 费率变化    | https://webcodingcenter.com/github/self-hosted-runners-act-and-actions-pricing--github-hosted-runner-pricing-and-the-2026-rate-changes.html | —               |
| Tauri Sentry 集成               | https://github.com/getsentry/sentry-tauri                                                                                                   | —               |
