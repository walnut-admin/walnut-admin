# 桌面端壳（desktop app）：实施计划大纲

> **定位**：把[桌面端套壳选型调研](../industry-research/desktop-shell-research.md)与工程化深查的结论落成**批次骨架**：每批做什么、按什么顺序、验收门禁是什么。「为什么」在调研篇，本篇只写「做什么、怎么验」；逐步操作手册不在本篇。
> **读者**：执行各阶段的 agent 与评审的仓库所有者。壳选型尚未终审，结论在 P0 验证批出口产出。
> **权威边界**：批次拆解、验收口径与已拍板决策以本篇为真源；壳选型论证与行业案例以调研篇为真源；现状判断以[架构地图](../monorepo/architecture.md)为准。与代码冲突时以代码为准并回改本篇。
> **状态**：**规划中 · 未开工**（2026-12-03 立项，第一批次）。壳选型终审在 P0 验证批出口；P0 未过之前不进入 P1。批次表随推进更新勾选。
> **口径**：2026-12-03 口径；数量写判据不抄死数——包数以 `pnpm-workspace.yaml` 的 `packages` 字段为准，门禁段以 `tooling/scripts/src/ci/prepush.ts` 的表为准。**尚未存在的路径与包名在正文里不加反引号**（`lint:docs-refs` 会把反引号里的路径当真实引用）：desktop app 的目录与包名、platform 轴新取值、electron 系依赖目前都还没建、没进 catalog。

## 0. 已拍板决策

本节只收**所有者已拍板**的决策；全篇其余条目一律标「建议」或「需拍板」，不得当作定案引用。

| 编号 | 决策项       | 结论                                                                                                                                          | 依据                                                                                       |
| ---- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| D1   | 顶层执行顺序 | 桌面端壳为所有新端的**第一批次**先行（更贴近现有 web 生态，壳选型专项）；桌面批次完成后再启动 mobile / miniapp 批次。                         | 所有者 2026-12-03 口径；[mobile-miniapp-plan.md](./mobile-miniapp-plan.md) D11（双向确认） |
| D2   | 桌面端定位   | **既有 admin web 生态的套壳**：不新写桌面业务面；壳的价值增量 = 单点登录态 / 托盘 / 通知 / 协议跳转 / 开机自启 / 自动更新等浏览器没有的能力。 | 所有者 2026-12-03 口径                                                                     |

D1 与 D2 定义的是「做不做、做在哪一层」；「用什么壳、怎么装、装到哪些平台」都还只是建议，见 §5。

## 1. 目标与原则

### 1.1 目标

- **把 admin 生态包进桌面壳**：渲染层加载既有 admin SPA（远程站点或打包本地 dist，主形态待拍板），不新写一套桌面业务面（D2）。
- **壳薄**：主进程只做窗口 / session / 托盘 / 协议 / 通知 / 自启 / 更新这些浏览器没有的能力，业务页面全部留在站点。
- **站点解耦发版**：站点随服务端部署滚动；壳只在 Chromium / Node 安全补丁、壳 API 面变更与依赖 CVE 时发版，靠壳与站点的版本协商维持兼容窗口。
- **自动更新通道必建**：远程壳等于把一份数月前的 Chromium 摆在用户机器上，不建更新通道就是安全债；通道可以慢节奏（安全补丁季度级），但不能没有。
- 每批可独立验收、独立回退；P0 验证批未过不进入 P1。

### 1.2 原则

> 下表全部来自工程化报告的推演，**属建议**；随 P0 出口与所有者评审确认，未确认前只作执行参考。

| 原则                                | 含义                                                                                              | 为什么                                                   | 性质            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | --------------- |
| 壳薄                                | 主进程只做浏览器没有的能力；业务页面、路由、状态全部留在站点                                      | 壳越厚，壳与站点越耦合，解耦发版随之失效                 | 建议（D2 推论） |
| API 面收敛 shim 模块                | preload 暴露给站点的能力面收敛在一个 desktop shim 模块里，站点只经该模块调用，不直接依赖 IPC 细节 | 为 Tauri 期权留迁移窗口：将来换壳只重写 shim，站点零改动 | 建议            |
| 门禁先于功能                        | P0 验证批未过不进 P1；每批有验收门禁；新增门禁走既有三表与钉死测试                                | 先建骨架再验证，会把「架构不可行」伪装成「实现问题」     | 建议            |
| 签名资源不到位就 Windows-first 分期 | 第一版只做 Windows 分发；macOS 等 Apple Developer 与 macOS runner 资源到位再开                    | 签名是最大现实门槛，等签名会把整条批次卡死               | 建议            |
| 产物不进 turbo 缓存池               | 安装器打包 `cache: false`，只在本地与发布 workflow 跑；只有 build 的 dist 进缓存                  | 安装器产物几十 MB，进缓存池收益低且会挤占其它包          | 建议            |
| 不破既有                            | admin、`apps/e2e` 与现有共享包消费面语义不变                                                      | 新端不能以牺牲主产品稳定性为代价                         | 建议            |

### 1.3 不做清单（红线）

| 不做                                                                    | 一句理由                                                                                           |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 不做跨壳抽象层（现在就抽 Electron / Tauri 双壳）                        | 只有一个实装时抽象层没有第二个实现可验，只会把差异抹平成四不像；Tauri 期权靠 §1.2 的 shim 边界保留 |
| 不在 PR 门禁跑安装器打包                                                | 打包要下载 Electron 二进制（首次数百 MB）且分钟级，会把 PR 门禁时长拖垮；PR 只验 build 产物        |
| 主进程不消费 workspace 内 platform-node 共享包（除非 tags 路线 B 拍板） | 路线 A 的成立前提就是主进程零 workspace node 依赖；破了它，boundaries 要么判红、要么被悄悄绕开     |
| 不向远程内容开 Node 集成                                                | Electron 官方安全清单明令；远程内容按不可信处理，contextIsolation / sandbox 保持默认开启           |
| 不用 file:// 加载本地页面                                               | file:// 下的 XSS 可读全盘；本地兜底页走自定义协议                                                  |
| 不承诺 Linux 产物（直到出现真实 Linux 桌面用户）                        | 多一个平台就多一条构建 / 签名 / 更新矩阵，而当前没有真实 Linux 桌面需求                            |

## 2. 目标形态与落位

### 2.1 目录草案（建议）

以下来自工程化报告的落位草案，**全部是建议**：目录名、包名、构建器与打包器在 P0 出口随壳选型终审一起定。

```text
apps/desktop/                 # 拟议新增 app（目录与包名均未建）
  turbo.json                  # { "extends": ["//"], "tags": [...] }
  package.json                # scripts: dev / build / test / lint / types:check + dist:pack
  electron.vite.config.ts     # main / preload / renderer 三段（electron-vite 约定）
  src/main/                   # 主进程：窗口编排、托盘、协议、更新器
  src/preload/                # contextBridge 暴露面（站点可见的 desktop API）
  src/renderer/               # 壳层 UI（极薄：加载远程站点 + 兜底页）
  build/                      # 图标、打包配置、entitlements
```

### 2.2 platform 轴两条路线（需拍板）

现状约束：turbo tags 是**包粒度、单包单 platform tag**，而壳同时消费 web（渲染层）与 node（主进程）能力。现状 `platform-web` 的 allow 表只含 `platform-web` / `platform-any`，`platform-node` 只含 `platform-node` / `platform-any`，因此单 tag 的 app 包不可能同时合法依赖 `@walnut/ui` 与任何 platform-node 共享包。

| 路线       | tags                                       | 成立前提                                                                                              | 改动面                                                                                                                                                                                                  | 代价 / 说明                                                                                                |
| ---------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A 零改动   | `kind-app` + `platform-web`，与 admin 同构 | 主进程不依赖任何 workspace 的 platform-node 共享包；Node 能力全部由外部 npm 依赖（electron 生态）提供 | 零                                                                                                                                                                                                      | 主进程与共享逻辑的复用只能靠复制，或把纯 TS 部分上收为 platform-any；与 mobile 批次「共享层只放纯 TS」同向 |
| B 语义优先 | 新增 platform-desktop 取值                 | 壳主进程确定要消费 workspace 内 platform-node 包                                                      | 改 `tooling/scripts/src/ci/check-turbo-cache.ts` 的三轴白名单、根 `turbo.json` 的 boundaries，并补反向断言；流程先例 = [mobile-miniapp-plan.md](./mobile-miniapp-plan.md) P0-B 第 4 步对 miniapp 的同款 | 多一个 platform 取值，boundaries 规则表多一条；白名单与边界必须同批改                                      |

不建议给桌面壳用 `platform-node`（会断掉 `@walnut/ui` 等 web 库），也不建议复用 `platform-web` 却偷偷依赖 node 包（boundaries 立即判红）。layer 轴：壳不属于 infra，建议不声明（三轴允许至多一个 layer 取值）。

### 2.3 versioning.fixed 组登记纪律

新 app 一旦带 version，就必须加进 `pnpm-workspace.yaml` 的 `versioning.fixed` 单一组。判据：**组成员必须恒等于「有 version 的 workspace 包」集合**（逐名相等），由 `tooling/release/src/release/__tests__/versioning-config.test.ts` 与 `pnpm change check` 机械拦——漏登记直接红，不需要人记成员个数。

桌面壳与全仓同版本；对「壳慢节奏发版」的解法是**安装器只在 tag 发布时构建，日常 bump 不产安装器**。若未来壳要独立版本号，那是一次 versioning 拆组的专项变更，不在本计划内。

### 2.4 pnpm allowBuilds 供应链批准

electron 的 postinstall 会下载 Electron 二进制，pnpm 默认拒绝执行依赖构建脚本；本仓 `allowBuilds` 段要求逐条列出批准项，因此把 electron 系依赖写成 `true` 是一次**有意的供应链批准动作**（注释里写清理由），不是顺手 install。electron-builder 若有构建脚本同样逐条评审。

本仓 `minimumReleaseAge` 与 `trustPolicy` 对新引入的 electron 系依赖同样生效：新版本要放满冷却期才能装，CI 与本地天然一致。Electron 二进制下载在国内网络需要镜像环境变量，属工程配置项，不改变上述判据。

## 3. 批次骨架

节点标记（沿用 Rust 工具链迁移计划的词汇）：**已落地** / **可直接实施**（前置满足即可开工）/ **需拍板**（所有者决定后才能开工）/ **触发制**（条件满足才排期）/ **观望**（不排期，持续观察上游与数据）/ **否决**（不做）。本篇未开工，因此没有「已落地」项。

### 3.0 批次总览

| 批  | 内容             | 前置                | 标记                           | 状态   |
| --- | ---------------- | ------------------- | ------------------------------ | ------ |
| P0  | 壳选型验证批     | —（D1 / D2 已拍板） | 可直接实施                     | 未开工 |
| P1  | workspace 接线批 | P0 出口结论         | 需拍板（tags 路线 / tsconfig） | 未开工 |
| P2  | 壳最小闭环       | P1                  | 可直接实施                     | 未开工 |
| P3  | 分发与签名批     | P2；签名 / 证书资源 | 需拍板 / 资源门                | 未开工 |
| P4  | CI 与发版批      | P2；P3 的签名       | 可直接实施                     | 未开工 |

### 3.1 P0 壳选型验证批

**目标**：用最小成本验证「electron-vite 6 + 本仓 catalog 的 Vite 8（Rolldown）」在本仓成立、两种加载形态都跑通，并在出口给出壳选型终审、主形态终审与 tags 路线拍板。

**动作**：

1. **electron-vite 6 + Vite 8 实跑 PoC**：main / preload / renderer 三段构建 + dev 编排全部跑通。peer 声明兼容不等于实测可用——Rolldown 形态下 main / preload 的产物组合没有大规模先例，这是调研篇明标的存疑项，必验。
2. **两种形态 spike**：loadURL 远程站与打包本地 dist 各跑通一次，含 session / 登录态（独立 partition 持久化 cookie、刷新后登录态保持）。
3. **自动更新最小链路**：electron-updater 的 generic provider + 静态托管（latest.yml + 安装包 / 元数据），验证「旧版本检测 → 下载 → 重启后新版本」的最小闭环。
4. **[可选 · 需拍板] Tauri 2 对照 spike**：低成本验证同一 admin 页面在 Tauri 下的加载与权限面；若决定不给 Tauri 期权可跳过。
5. **留档**：上述链路的实测记录（配置、命令、产物、失败点），PoC 产物不进主干 workspace 图。

**验收门禁**：

- electron-vite 三段构建与 dev 编排全绿，产物可启动。
- 两种形态各跑通一次登录态保持；记录哪种形态作主形态（建议不等于终审，出口由所有者拍板）。
- 自动更新最小链路跑通一次（检测 / 下载 / 应用），或留下明确的外部阻塞记录。
- 出口产出结论：**壳选型终审、loadURL vs 本地 dist 主形态终审、tags 路线 A/B 拍板**。
- Tauri 对照 spike 若做，留一份对照记录；若不做，记录「不给 Tauri 期权」的决定。

**依赖**：无（D1 / D2 已拍板，可直接开工）。

### 3.2 P1 workspace 接线批

**目标**：把 desktop app 合法地放进 workspace，门禁全绿，且不改动 admin 行为。

**动作**：

1. 建 apps/desktop 骨架（按 P0 终审的构建器与打包器；最小窗口可跑）。
2. versioning.fixed 登记（判据见 §2.3）；commitlint scope 用真实包名并登记进 SCOPES 与文档三处（架构页 / turbo 包表 / package-scripts）。
3. tags 路线落地（A 或 B，P0 出口拍板）：若 B，同批改 `tooling/scripts/src/ci/check-turbo-cache.ts` 的三轴白名单、根 `turbo.json` 的 boundaries 与反向断言；若 A，确认主进程零 workspace node 依赖，并明确靠 boundaries 与评审守住这条前提。
4. tsconfig 预设（**需拍板**）：`ts.json` vs `vue.json`。壳主体是主进程 Node TS，建议 `ts.json`；renderer 目录若含 SFC 再局部覆写，不新增预设（参照 [mobile-miniapp-plan.md](./mobile-miniapp-plan.md) P0-B 第 5 步对 miniapp 的同款悬置）。
5. catalog 新增：electron / electron-vite / electron-builder 等进 catalog（`catalogMode: strict` 下包内只能写 `catalog:`）；同时完成 allowBuilds 批准评审（§2.4）。
6. turbo 任务接线：build 产出 dist 并声明 outputs；dist:pack 声明 `cache: false`；新增配置文件进 globalDependencies；若走 Tauri，Rust 构建目录必须排除出 inputs，否则每次哈希全变。

**验收门禁**：

- `pnpm install --frozen-lockfile` / `pnpm walnut boundaries` / `lint:turbo-cache` / `syncpack:lint` / `versioning-config.test.ts` 绿。
- desktop app 的最小 dev / build 冒烟各一次；build 产物可启动（不打包安装器）。
- 桌面 admin 的构建与 `apps/e2e` 既有用例不受影响（P1 不碰 admin 代码）。
- 新增 tags / catalog / fixed 成员 / commitlint scope 与文档同步；knip 无新增误报。

**依赖**：P0 出口结论；批内 tags 路线与 tsconfig 的拍板。

### 3.3 P2 壳最小闭环

**目标**：壳的能力面在一个可验收的版本里闭环，且安全清单落地。

**动作**：

- **窗口 + session partition**：远程站点 / 本地 dist 用独立 partition，cookie 与 storage 不与壳层混用。
- **托盘**：菜单与「显示 / 隐藏 / 退出」语义。
- **deep link**：注册默认协议客户端 + 单实例锁（Win / Linux 走 second-instance 与 argv；macOS 走 open-url，且仅打包后生效）。
- **通知**：按 shim 暴露入口，权限按 origin 校验。
- **开机自启**：按需；macOS 未签名时该能力可能静默失败，列入签名依赖。
- **壳↔站点版本协商**：preload 暴露 `desktop.getVersion`（或等价能力），站点启动时探测，低于最低要求时降级提示「请更新客户端」——preload 暴露面就是对外契约，必须版本化，这是壳与站点解耦发版的契约纪律。
- **安全清单落地**：`setPermissionRequestHandler` 按 origin 校验（Electron 默认自动批准所有权限请求，必做）；`will-navigate` 白名单 + `setWindowOpenHandler` 默认拒绝（URL 用解析器比较，不用前缀匹配）；`shell.openExternal` 白名单；IPC 校验 `event.senderFrame` 的 origin；`onHeadersReceived` 层 CSP 兜底与证书错误拒绝；Fuses 烧制（关闭 runAsNode、nodeCliInspect 等开关）；不向远程内容开 Node 集成；不用 file:// 加载本地资源。
- **兜底页**：加载失败 → 本地兜底页（错误 / 重试入口），不承诺离线可用。

**验收门禁**：

- 上述能力逐条演示并通过拒绝路径（权限拒绝、导航拦截、弹窗外链白名单）。
- 版本协商演示：老壳访问新站点时站点降级提示，位置与文案留档。
- 安全清单逐条对照 Electron 官方安全教程，留一份「已做 / 不适用 / 理由」表。
- Fuses 在打包产物上验证生效（runAsNode 已关闭）。

**依赖**：P1。

### 3.4 P3 分发与签名批

**目标**：让产物在目标平台可安装、少警告，并把签名资源的时间成本前置。

**动作**：

- **Windows**：Azure Artifact Signing（原 Trusted Signing）的组织身份验证**提前启动**——流程等待数天到数周，不等到要发版才申请；electron-builder 原生接入其云签名选项。
- **macOS（需拍板 / 资源门）**：等 Apple Developer Program 与 macOS runner 资源到位再开；Developer ID + 公证是强制搭配，Squirrel.Mac 自动更新、safeStorage、登录项在未签名 / 未公证时都会异常或静默失败。
- **未签名过渡期口径**：Windows 未签名 → SmartScreen 首启警告 + 放行指引；Smart App Control 开启时未签名应用直接阻断且无法逐应用放行，需在发布说明里写清楚。
- **平台范围**：Windows 先行；macOS 资源到位后开；Linux 不做（红线见 §1.3）。

**验收门禁**：

- Windows 安装包签名验证通过（签名主体 = 组织）；未签名过渡包在干净 Win11 机器上按指引可安装。
- 签名资源清单核对一次（Azure 验证状态、Apple 账号状态），未到位项写进 §5 的最晚时点。
- 安装器产物不进 turbo 缓存（`cache: false` 生效核对）。

**依赖**：P2；签名 / 证书资源到位。

### 3.5 P4 CI 与发版批

**目标**：PR 门禁与发布流水线各就各位，且门禁表三处同步。

**动作**：

- **PR 门禁**（`ci.yml`）：零新增 job——新包进 workspace 后自动被 `turbo run lint / types:check / test --affected` 与 `pnpm walnut lint:turbo-cache` 覆盖；**口径 = build（electron-vite 产物，不打包安装器）**。若必须加步骤，走[架构地图](../monorepo/architecture.md)的六步接线清单。
- **发布 workflow**（`release.yml` 或新 desktop-release.yml）：tag 触发；从 `windows-latest` 起（NSIS 开箱即用）；dist:pack + `cache: false` + 签名 + 产物上传 GitHub Releases 或静态托管。
- **electron-updater 通道**：generic provider 的 latest.yml 与 blockmap 同批上传；灰度用清单内 stagingPercentage，按 P1 锁定的 electron-builder 版本核对清单签名与灰度行为（26.x 与 27 线的差异是存疑项，见 §5）。
- **门禁三表同步纪律**：任何新增 / 改名 / 删除的 walnut 命令，必须同时改 `tooling/scripts/src/ci/prepush.ts`、`tooling/scripts/src/ci/local-ci.ts`、`tooling/release/src/release/steps.ts`，并同步钉死测试（`gate-wiring.test.ts` / `ci-workflow.test.ts`）。
- **冒烟（建议）**：壳加载 dist-staging 站点并断言错误屏，Playwright 用例挂 e2e nightly，不进 PR 门禁。
- **发版节奏**：壳随 fixed 组同版本；安装器只在 tag 发布时构建。

**验收门禁**：

- PR 门禁绿且时长不因桌面包显著上升（打包不进 PR）。
- 发布 workflow 在 tag 上产出可安装且可自动更新的产物；latest.yml 与 blockmap 齐。
- 三表与钉死测试同步；`pnpm prepush` 绿；`apps/e2e` 既有套件不受影响。
- 版本号与 fixed 组锁步；release 编排零改动或仅登记新包。

**依赖**：P2；P3（签名）。

## 4. 风险与回退

### 4.1 风险

| #   | 风险                                     | 影响                                                             | 应对                                                                       |
| --- | ---------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1   | 签名资源门槛                             | Azure 组织验证数天到数周；macOS 需 Apple Developer 与付费 runner | 第一版只做 Windows 未签名分发 + 放行指引；签名申请在 P3 前提前启动         |
| 2   | Electron 内置 Node 与仓库 Node 24 的漂移 | 主进程的 Node 版本跟 Electron 发行版走，新语法 / API 可能不可用  | 主进程代码不能用「本地 Node 24 能跑」当判据；CI 冒烟以 Electron 运行时验证 |
| 3   | electron-vite × Rolldown 无大规模先例    | 三段构建或 CJS 产物组合在实跑中出问题                            | P0 必验（三段构建 + dev 编排）；不过关则换构建器，不带问题进 P1            |
| 4   | 壳↔站点 API 契约漂移                     | 远程壳与站点解耦发版后，老壳访问新站点可能调不通                 | preload 暴露面版本化 + 站点探测 + 降级提示（P2）                           |
| 5   | Chromium 攻击面                          | 老 Chromium 留在用户机器上，漏洞窗口由壳更新节奏决定             | 壳更新通道必建（安全补丁季度级）；安全清单与 Fuses 落地                    |
| 6   | turbo 缓存池体积                         | build 的 dist 每包数十 MB；安装器若误入缓存会挤占缓存池          | 安装器 `cache: false`；缓存命中异常时按 `lint:turbo-cache` 与盘上产物核对  |
| 7   | macOS runner 费率                        | 约为 Linux 的 10 倍，双架构一轮发布即烧掉大半免费额度            | macOS job 只在发版跑，不进 PR；签名未到位前 macOS 不进矩阵                 |

### 4.2 回退

| 触发点                                | 回退动作                                                                             | 影响面         |
| ------------------------------------- | ------------------------------------------------------------------------------------ | -------------- |
| P0 不成立（electron-vite × Rolldown） | 换构建器（如 vite-plugin-electron 路线）或降 Vite 线专项评估；PoC 目录归档，不入主干 | 零             |
| 壳选型终审转 Tauri                    | 按 shim 边界重写壳层；站点零改动（D2 的套壳定位保证）                                | 壳层           |
| tags 路线 B 引起门禁摩擦              | 退回路线 A（主进程零 workspace node 依赖），白名单与 boundaries 一并回退             | 门禁配置       |
| 签名资源长期不到位                    | 维持 Windows 未签名分发；macOS 不开，等资源到位再补批次                              | 分发面         |
| P1 后 desktop app 不可行              | 摘除 app 骨架 + fixed 成员 + commitlint scope + catalog 条目 + 文档登记              | 其他端不受影响 |

## 5. 未决问题

| #   | 问题                    | 需要的决定                                                    | 建议默认                                                                            | 最晚时点 |
| --- | ----------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------- |
| U1  | 壳选型终审              | Electron 主案（electron-vite + electron-builder）还是 Tauri 2 | 建议 Electron 主案；Tauri 留 mobile 批次评估                                        | P0 出口  |
| U2  | 主形态                  | loadURL 远程站 vs 打包本地 dist                               | 调研篇倾向「打包本地 dist 为主、loadURL 作灰度 / 热修通道」；两者 P0 都验，出口拍板 | P0 出口  |
| U3  | tags 路线               | A（零改动）还是 B（新增 platform-desktop）                    | 建议先按 A 起步；主进程确需消费 workspace node 包时转 B                             | P1 前    |
| U4  | tsconfig 预设           | ts.json vs vue.json                                           | 建议 ts.json 为主、renderer 局部覆写；不新增预设                                    | P1       |
| U5  | Windows 签名            | Azure Artifact Signing 的申请主体与时机                       | 以组织身份提前申请（验证数天到数周）                                                | P3 前    |
| U6  | macOS 分发              | Apple Developer 账号与 macOS CI 开启时机                      | 资源到位再开；未到位前 macOS 不进发布矩阵                                           | P3       |
| U7  | Tauri 对照 spike        | 做不做                                                        | 建议做一次低成本对照；若明确不给 Tauri 期权可跳过                                   | P0       |
| U8  | Linux 产物              | 做不做                                                        | 不做，直到出现真实 Linux 桌面用户（触发制）                                         | 触发时   |
| U9  | electron-builder 版本线 | 26.x 还是 27                                                  | 按 P1 锁定的版本核对清单签名 / 灰度行为，差异以实测为准                             | P1       |

## 6. 相关文档

- [桌面端套壳选型调研](../industry-research/desktop-shell-research.md) —— 壳选型论证、行业案例与签名实务（D1 / D2 之外的论证依据）
- [mobile-app / miniapp 实施计划](./mobile-miniapp-plan.md) —— D11 与批次顺序互认；桌面批次完成后再启动
- [Package 抽离实施计划](./package-extraction-plan.md) —— 新端批次接口与共享包治理口径
- [架构地图](../monorepo/architecture.md) —— 现状判据与「我要加 X，该放哪」
