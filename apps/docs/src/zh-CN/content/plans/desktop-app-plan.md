# 桌面端壳（desktop app）：实施计划大纲

> **定位**：把[桌面端套壳选型调研](../industry-research/desktop-shell-research.md)与工程化深查的结论落成**批次骨架**：每批做什么、按什么顺序、验收门禁是什么。「为什么」在调研篇，本篇只写「做什么、怎么验」；逐步操作手册不在本篇。
> **读者**：执行各阶段的 agent 与评审的仓库所有者。壳选型、主形态与签名策略已于 2026-12-03 定案（Electron + 打包本地 dist，第一版不签名）；P0 缩为纯工程验证。
> **权威边界**：批次拆解、验收口径与已拍板决策以本篇为真源；壳选型论证与行业案例以调研篇为真源；现状判断以[架构地图](../monorepo/architecture.md)为准。与代码冲突时以代码为准并回改本篇。
> **状态**：**P0 / P1 / P2 / P3 / P4 已落地**（2026-12-03 立项；同日壳选型、主形态、签名策略与 platform 路线定案；P2 于同日完成壳最小闭环与 dist 接入方案 A；P3 于同日完成 NSIS 分发配置、打包态资源接入与 Fuses 烧制；P4 于同日完成 release workflow 的 Windows 安装器 job、GitHub Releases 更新通道与 electron-updater 接线，**真实更新链路待首次 tag 验证**）。**2026-12-17 追记**：D4b loopback 探测 UI / 只读诊断面 / 兜底页修复已实现（ADR 0049）；2026-12-17 最新 `dist:pack` NSIS 0.2.8（132,139,766B、fuses 校验）静默安装到 `D:\walnut-verify\installed-final`，实际 loopback `47822`（47821 被 ZCode 占用跳过），诊断页 `/desktop/diagnostics` 与真实后端登录 / MFA / Policy Center 筛选 1/1 / 备用码 UI / 登出闭环通过（12 截图，证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/desktop/`，见三端手册 §8）；真实更新首 tag、Chromium LNA 弹窗 / SmartScreen / OS 深链 / 托盘仍为人工发布门禁（AU-22）。批次表随推进更新勾选。
> **口径**：2026-12-03 口径；数量写判据不抄死数——包数以 `pnpm-workspace.yaml` 的 `packages` 字段为准，门禁段以 `tooling/scripts/src/ci/prepush.ts` 的表为准。desktop 目录与包名已建（`apps/desktop` / `@walnut/desktop`），electron 系依赖已进 catalog；正文里仍只引用**当前真实存在**的路径。

## 0. 已拍板决策

本节收**所有者已拍板**的决策；批内小项默认值与触发制项在表后与 §5 标注，不再有待拍的选型项。

| 编号 | 决策项       | 结论                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 依据                                                                                           |
| ---- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| D1   | 顶层执行顺序 | 桌面端壳为所有新端的**第一批次**先行（更贴近现有 web 生态，壳选型专项）；桌面批次完成后再启动 mobile / miniapp 批次。                                                                                                                                                                                                                                                                                                                                                                                                                                        | 所有者 2026-12-03 口径；[mobile-miniapp-plan.md](./mobile-miniapp-plan.md) D11（双向确认）     |
| D2   | 桌面端定位   | **既有 admin web 生态的套壳**：不新写桌面业务面；壳的价值增量 = 单点登录态 / 托盘 / 通知 / 协议跳转 / 开机自启 / 自动更新等浏览器没有的能力。                                                                                                                                                                                                                                                                                                                                                                                                                | 所有者 2026-12-03 口径                                                                         |
| D3   | 壳选型       | **Electron**（electron-vite + electron-builder）。Tauri 对照 spike 取消；Tauri 期权仅靠 shim 架构红线保留（壳 API 收敛单模块，换壳只重写壳层）。                                                                                                                                                                                                                                                                                                                                                                                                             | 所有者 2026-12-03 拍板；行业证据见[调研篇追记](../industry-research/desktop-shell-research.md) |
| D4   | 主形态       | **打包本地 dist 为主**；loadURL 远程站仅作演示 / 灰度模式保留。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 所有者 2026-12-03 拍板；调研篇 §5 与追记                                                       |
| D5   | 签名与平台   | **第一版不签名**：不引入云端签名服务与密钥管理；Windows 产物走内网 / 可信渠道 + SmartScreen / Smart App Control 放行指引。未来出现真实对外分发需求时，先评估本地离线路径（OV 证书硬件 token、开发机手工签），云签名不是默认选项。macOS 维持 Windows-first（真实 mac 用户 / 需求出现再启动）；Linux 不做。                                                                                                                                                                                                                                                    | 所有者 2026-12-03 拍板；调研篇 §6.4 与追记                                                     |
| D6   | tags 路线    | **路线 A**：桌面壳 tags = kind-app + platform-web（与 admin 同构）；配套红线「主进程不依赖 workspace 内 platform-node 共享包」（Node 能力来自 electron 生态 npm 外部依赖）；不新增 platform-desktop。与 mobile 篇的 platform-mini 取值互不牵连。                                                                                                                                                                                                                                                                                                             | 所有者 2026-12-03 拍板；调研篇 §6.5 与追记                                                     |
| D7   | dist 接入    | **方案 A：壳内 loopback HTTP 服务**。主进程在 `127.0.0.1` 随机端口起静态服务承载 admin dist（SPA history fallback），并把 `/api`、`/socket`（含 WebSocket upgrade）反代到后端，等效随壳分发的迷你 nginx；**admin 零改动**。产物来源 `apps/admin/dist`（dev 与本地形态同源），打进安装包资源留 P3（extraResources）。两条前缀各自可配 origin：默认都指向生产演示站（路径原样交给边缘 nginx）；本机直连后端时用 `DESKTOP_BACKEND_ORIGIN=http://127.0.0.1:3000/w/v1` + `DESKTOP_SOCKET_ORIGIN=http://127.0.0.1:5173/walnut-path`（后端 socket.io 是独立端口）。 | 所有者 2026-12-03 拍板（方案 A / B / C 对比见批次 1 侦察结论）                                 |

**批内默认值（按建议落地，2026-12-03）**：

- 桌面 tsconfig = `ts.json`（主进程 / preload 的 Node TS）；renderer 若长出 SFC，在 renderer 局部覆写 vue.json，不新增预设。
- electron-builder = 26.x 稳定线起步；27 线（Ed25519 清单签名等新行为）在 P4 前评估（见 §5）。
- Linux 维持不做（红线，D5）。

> **2026-12-12 后续**：[ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md) 已把 D7 的
> 「随机端口」改为固定端口 `47821 / 47822 / 47823` 顺序绑定；随机端口只在整组固定端口不可用时
> 回退承载页面并关闭发现面。D7 的其余 loopback / 反代结论不变。

D1–D6 覆盖「做不做、用什么壳、怎么装、装到哪些平台」；§5 只保留仍真实开放的触发项（macOS 开启时机、electron-builder 27 线评估、签名触发路径）。

## 1. 目标与原则

### 1.1 目标

- **把 admin 生态包进桌面壳**：渲染层加载既有 admin SPA 的本地构建产物（主形态定案：打包本地 dist；loadURL 远程站仅作演示 / 灰度模式，D4），不新写一套桌面业务面（D2）。
- **壳薄**：主进程只做窗口 / session / 托盘 / 协议 / 通知 / 自启 / 更新这些浏览器没有的能力，业务页面全部留在站点。
- **站点解耦发版**：站点随服务端部署滚动；壳只在 Chromium / Node 安全补丁、壳 API 面变更与依赖 CVE 时发版，靠壳与站点的版本协商维持兼容窗口。
- **自动更新通道必建**：远程壳等于把一份数月前的 Chromium 摆在用户机器上，不建更新通道就是安全债；通道可以慢节奏（安全补丁季度级），但不能没有。
- **签名不是第一版的门槛**：第一版不签名、不引入云签名服务；Windows 产物走内网 / 可信渠道 + 放行指引，未来真实对外分发需求出现时再评估本地离线签名路径（D5）。
- 每批可独立验收、独立回退；P0 验证批未过不进入 P1。

### 1.2 原则

> 下表原为工程化报告的推演；2026-12-03 定案后，性质列区分「已拍板」（成为纪律）、「按建议落地」与「建议」（执行参考）。

| 原则                                       | 含义                                                                                              | 为什么                                                   | 性质                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | --------------------- |
| 壳薄                                       | 主进程只做浏览器没有的能力；业务页面、路由、状态全部留在站点                                      | 壳越厚，壳与站点越耦合，解耦发版随之失效                 | 已拍板（D2 推论）     |
| API 面收敛 shim 模块                       | preload 暴露给站点的能力面收敛在一个 desktop shim 模块里，站点只经该模块调用，不直接依赖 IPC 细节 | 为 Tauri 期权留迁移窗口：将来换壳只重写 shim，站点零改动 | 已拍板（D3 期权前提） |
| 门禁先于功能                               | P0 验证批未过不进 P1；每批有验收门禁；新增门禁走既有三表与钉死测试                                | 先建骨架再验证，会把「架构不可行」伪装成「实现问题」     | 按建议落地            |
| 签名不作为第一版门槛（Windows-first 分期） | 第一版只做 Windows 未签名分发；macOS 等 Apple Developer 与 macOS runner 资源到位再开              | 签名触发成本高，第一版以可信渠道 + 放行指引交付          | 已拍板（D5）          |
| 产物不进 turbo 缓存池                      | 安装器打包 `cache: false`，只在本地与发布 workflow 跑；只有 build 的 dist 进缓存                  | 安装器产物几十 MB，进缓存池收益低且会挤占其它包          | 按建议落地            |
| 不破既有                                   | admin、`apps/e2e` 与现有共享包消费面语义不变                                                      | 新端不能以牺牲主产品稳定性为代价                         | 按建议落地            |

### 1.3 不做清单（红线）

| 不做                                                                | 一句理由                                                                                                               |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 不做跨壳抽象层（现在就抽 Electron / Tauri 双壳）                    | 只有一个实装时抽象层没有第二个实现可验，只会把差异抹平成四不像；Tauri 期权靠 §1.2 的 shim 边界保留                     |
| 不在 PR 门禁跑安装器打包                                            | 打包要下载 Electron 二进制（首次数百 MB）且分钟级，会把 PR 门禁时长拖垮；PR 只验 build 产物                            |
| 主进程不消费 workspace 内 platform-node 共享包（路线 A 已定案，D6） | 路线 A 的成立前提就是主进程零 workspace node 依赖；破了它，boundaries 要么判红、要么被悄悄绕开                         |
| 不新增 platform-desktop / platform-node 取值给桌面壳                | 单 platform tag 表达不了 web + node 双栖；新增语义值只会让白名单与边界表膨胀，壳能力面由 shim + electron 生态 npm 提供 |
| 不向远程内容开 Node 集成                                            | Electron 官方安全清单明令；远程内容按不可信处理，contextIsolation / sandbox 保持默认开启                               |
| 不用 file:// 加载本地页面                                           | file:// 下的 XSS 可读全盘；本地兜底页走自定义协议                                                                      |
| 不承诺 Linux 产物（直到出现真实 Linux 桌面用户）                    | 多一个平台就多一条构建 / 签名 / 更新矩阵，而当前没有真实 Linux 桌面需求                                                |
| 第一版不引入云签名服务与密钥管理（D5）                              | 签名不是第一版门槛；真实对外分发需求出现时先评估本地离线路径（OV 硬件 token / 开发机手工签），云签名不是默认选项       |

## 2. 目标形态与落位

### 2.1 目录草案（P1 已建）

以下来自工程化报告的落位草案：目录与包名已于 P1 建（`apps/desktop` / `@walnut/desktop`），P2 补了 loopback 服务与 `resources/`。

```text
apps/desktop/                 # P1 已建（包名 @walnut/desktop）
  turbo.json                  # { "extends": ["//"], "tags": [...] }
  package.json                # scripts: dev / build / test / test:smoke / lint / types:check + dist:pack
  electron.vite.config.ts     # main / preload / renderer 三段（electron-vite 约定）
  src/main/                   # 主进程：窗口编排、loopback 服务、托盘、协议、更新器
  src/preload/                # contextBridge 暴露面（站点可见的 desktop API）
  src/renderer/               # 兜底壳页（loopback 起不来时才加载）
  resources/                  # 托盘图标等随源码资源（P3 已进 extraResources）
  build/                      # 打包配置、afterPack 钩子与图标（P3 已落）
```

### 2.2 platform 轴路线（已定案：A）

**2026-12-03 定案：路线 A（D6）。** 主进程的 Node 能力全部来自 electron 生态 npm 外部依赖，不消费 workspace 内的 platform-node 共享包；下表 A / B 保留作决策记录，B 不采用。

现状约束：turbo tags 是**包粒度、单包单 platform tag**，而壳同时消费 web（渲染层）与 node（主进程）能力。现状 `platform-web` 的 allow 表只含 `platform-web` / `platform-any`，`platform-node` 只含 `platform-node` / `platform-any`，因此单 tag 的 app 包不可能同时合法依赖 `@walnut/ui` 与任何 platform-node 共享包。

| 路线       | tags                                       | 成立前提                                                                                              | 改动面                                                                                                                                                                                                         | 代价 / 说明                                                                                                |
| ---------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A 零改动   | `kind-app` + `platform-web`，与 admin 同构 | 主进程不依赖任何 workspace 的 platform-node 共享包；Node 能力全部由外部 npm 依赖（electron 生态）提供 | 零                                                                                                                                                                                                             | 主进程与共享逻辑的复用只能靠复制，或把纯 TS 部分上收为 platform-any；与 mobile 批次「共享层只放纯 TS」同向 |
| B 语义优先 | 新增 platform-desktop 取值                 | 壳主进程确定要消费 workspace 内 platform-node 包                                                      | 改 `tooling/scripts/src/ci/check-turbo-cache.ts` 的三轴白名单、根 `turbo.json` 的 boundaries，并补反向断言；流程先例 = [mobile-miniapp-plan.md](./mobile-miniapp-plan.md) D12 对 miniapp 的 platform-mini 同款 | 多一个 platform 取值，boundaries 规则表多一条；白名单与边界必须同批改                                      |

不建议给桌面壳用 `platform-node`（会断掉 `@walnut/ui` 等 web 库），也不建议复用 `platform-web` 却偷偷依赖 node 包（boundaries 立即判红）。layer 轴：壳不属于 infra，建议不声明（三轴允许至多一个 layer 取值）。桌面壳保持 platform-web 与 mobile 篇的 platform-mini 互不牵连（D6 与 mobile 篇 D12 互认）。

### 2.3 versioning.fixed 组登记纪律

新 app 一旦带 version，就必须加进 `pnpm-workspace.yaml` 的 `versioning.fixed` 单一组。判据：**组成员必须恒等于「有 version 的 workspace 包」集合**（逐名相等），由 `tooling/release/src/release/__tests__/versioning-config.test.ts` 与 `pnpm change check` 机械拦——漏登记直接红，不需要人记成员个数。

桌面壳与全仓同版本；对「壳慢节奏发版」的解法是**安装器只在 tag 发布时构建，日常 bump 不产安装器**。若未来壳要独立版本号，那是一次 versioning 拆组的专项变更，不在本计划内。

### 2.4 pnpm allowBuilds 供应链批准

electron 的 postinstall 会下载 Electron 二进制，pnpm 默认拒绝执行依赖构建脚本；本仓 `allowBuilds` 段要求逐条列出批准项，因此把 electron 系依赖写成 `true` 是一次**有意的供应链批准动作**（注释里写清理由），不是顺手 install。electron-builder 若有构建脚本同样逐条评审。

本仓 `minimumReleaseAge` 与 `trustPolicy` 对新引入的 electron 系依赖同样生效：新版本要放满冷却期才能装，CI 与本地天然一致。Electron 二进制下载在国内网络需要镜像环境变量，属工程配置项，不改变上述判据。

## 3. 批次骨架

节点标记（沿用 Rust 工具链迁移计划的词汇）：**已落地** / **可直接实施**（前置满足即可开工）/ **需拍板**（所有者决定后才能开工）/ **触发制**（条件满足才排期）/ **观望**（不排期，持续观察上游与数据）/ **否决**（不做）。P0–P4 已落地（P4 的真实更新链路待首次 tag 验证，见 §5）；以批次表「状态」列为准。

### 3.0 批次总览

| 批  | 内容                                                        | 前置                   | 标记       | 状态                                                                                                        |
| --- | ----------------------------------------------------------- | ---------------------- | ---------- | ----------------------------------------------------------------------------------------------------------- |
| P0  | 工程验证批（electron-vite × Vite 8 / dist 形态 / 自动更新） | —（D1–D6 已拍板）      | 可直接实施 | 已落地（三段构建 / dev 编排 / 启动冒烟 / dist 形态含登录态与 socket 已验；自动更新链由 P4 接线）            |
| P1  | workspace 接线批                                            | P0 出口结论            | 可直接实施 | 已落地（骨架 + workspace 接线；安装器与 dist:pack 留 P3）                                                   |
| P2  | 壳最小闭环                                                  | P1                     | 可直接实施 | 已落地（loopback 接入 / 托盘 / deep link / 通知 / 版本协商 / 安全清单；Fuses 与开机自启见 §3.3）            |
| P3  | 分发批（未签名交付 + 放行指引）                             | P2；macOS 分期为资源门 | 可直接实施 | 已落地（NSIS 配置 / admin dist extraResources / 图标 / Fuses 烧制 / 放行指引；自动更新留 P4）               |
| P4  | CI 与发版批                                                 | P2；P3 的分发口径      | 可直接实施 | 已落地（release.yml desktop job / GitHub Releases 通道 / electron-updater 接线；真实更新待首发验证，见 §5） |

### 3.1 P0 工程验证批

**目标**：用最小成本验证「electron-vite 6 + 本仓 catalog 的 Vite 8（Rolldown）」在本仓成立、主形态（打包本地 dist）工程可用，并跑通自动更新最小链路。壳选型、主形态与 tags 路线三项已于 2026-12-03 提前定案（D3 / D4 / D6），本批不再做选型评审。

**动作**：

1. **electron-vite 6 + Vite 8 实跑 PoC**：main / preload / renderer 三段构建 + dev 编排全部跑通。peer 声明兼容不等于实测可用——Rolldown 形态下 main / preload 的产物组合没有大规模先例，这是调研篇明标的存疑项，必验。
2. **dist 形态工程验证**：打包本地 dist → 壳加载 → session / 登录态（独立 partition 持久化 cookie、刷新后登录态保持）跑通；loadURL 演示模式跑一次，确认它与 dist 形态共用同一套壳 API 与版本协商。
3. **自动更新最小链路**：electron-updater 的 generic provider + 静态托管（latest.yml + 安装包 / 元数据），验证「旧版本检测 → 下载 → 重启后新版本」的最小闭环。
4. **Tauri 对照 spike：已取消**（D3）——Tauri 期权仅靠 shim 架构红线保留（壳 API 收敛单模块，换壳只重写壳层）；本批不再排期，留一句决定记录即可。
5. **留档**：上述链路的实测记录（配置、命令、产物、失败点），PoC 产物不进主干 workspace 图。

**验收门禁**：

- electron-vite 三段构建与 dev 编排全绿，产物可启动。
- 主形态（打包本地 dist）跑通一次登录态保持；loadURL 演示模式可用并留档。
- 自动更新最小链路跑通一次（检测 / 下载 / 应用），或留下明确的外部阻塞记录。
- 出口只产出工程结论（构建链是否成立、dist 形态是否可用、更新链是否通）；壳选型 / 主形态 / tags 路线三项拍板已提前完成，不再作为出口项。
- Tauri spike 取消的决定已记录。

**依赖**：无（D1–D6 已拍板，可直接开工）。

### 3.2 P1 workspace 接线批

**目标**：把 desktop app 合法地放进 workspace，门禁全绿，且不改动 admin 行为。

**动作**：

1. 建 apps/desktop 骨架（electron-vite + electron-builder 26.x 稳定线，D3；最小窗口可跑）。
2. versioning.fixed 登记（判据见 §2.3）；commitlint scope 用真实包名并登记进 SCOPES 与文档三处（架构页 / turbo 包表 / package-scripts）。
3. tags 路线 A 落地（D6）：桌面壳 = kind-app + platform-web，与 admin 同构；确认主进程零 workspace node 依赖，并靠 boundaries 与评审守住这条前提。不新增 platform-desktop。
4. tsconfig = `ts.json`（按建议落地）：壳主体是主进程 Node TS；renderer 目录若含 SFC 再局部覆写 vue.json，不新增预设。
5. catalog 新增：electron / electron-vite / electron-builder 等进 catalog（`catalogMode: strict` 下包内只能写 `catalog:`）；同时完成 allowBuilds 批准评审（§2.4）。
6. turbo 任务接线：build 产出 dist 并声明 outputs；dist:pack 声明 `cache: false`；新增配置文件进 globalDependencies。

**验收门禁**：

- `pnpm install --frozen-lockfile` / `pnpm walnut boundaries` / `lint:turbo-cache` / `syncpack:lint` / `versioning-config.test.ts` 绿。
- desktop app 的最小 dev / build 冒烟各一次；build 产物可启动（不打包安装器）。
- 桌面 admin 的构建与 `apps/e2e` 既有用例不受影响（P1 不碰 admin 代码）。
- 新增 tags / catalog / fixed 成员 / commitlint scope 与文档同步；knip 无新增误报。

**依赖**：P0 出口结论（纯工程验证）；tags 与 tsconfig 已定（D6 / 批内默认值）。

### 3.3 P2 壳最小闭环

**目标**：壳的能力面在一个可验收的版本里闭环，且安全清单落地。

**动作**：

- **dist 接入（D7，方案 A）**：主进程 loopback HTTP 服务（`127.0.0.1` 随机端口）静态承载 `apps/admin/dist` + SPA fallback，并把 `/api` → 后端 `/w/v1`、`/socket` → 后端 `/walnut-path`（含 WebSocket upgrade）反代；窗口加载 `http://127.0.0.1:<port>/`，admin 零改动。数据面细节（Host / XFF / Set-Cookie Domain / 与生产 nginx 的差异）见 `apps/desktop/src/main/loopback.ts` 头部注释。
- **窗口 + session partition**：本地 dist 主形态与演示模式远程站用独立 partition，cookie 与 storage 不与壳层混用。
- **托盘**：菜单与「显示 / 隐藏 / 退出」语义。
- **deep link**：注册默认协议客户端 + 单实例锁（Win / Linux 走 second-instance 与 argv；macOS 走 open-url，且仅打包后生效）。
- **通知**：按 shim 暴露入口，权限按 origin 校验。
- **开机自启**：按需；第一版只做 Windows（macOS 未开，未签名时该能力可能静默失败，归入 macOS 分期风险）。
- **壳↔站点版本协商**：preload 暴露 `desktop.getVersion`（或等价能力），站点启动时探测，低于最低要求时降级提示「请更新客户端」——preload 暴露面就是对外契约，必须版本化，这是壳与站点解耦发版的契约纪律。
- **安全清单落地**：`setPermissionRequestHandler` 按 origin 校验（Electron 默认自动批准所有权限请求，必做）；`will-navigate` 白名单 + `setWindowOpenHandler` 默认拒绝（URL 用解析器比较，不用前缀匹配）；`shell.openExternal` 白名单；IPC 校验 `event.senderFrame` 的 origin；`onHeadersReceived` 层 CSP 兜底与证书错误拒绝；Fuses 烧制（关闭 runAsNode、nodeCliInspect 等开关）；不向远程内容开 Node 集成；不用 file:// 加载本地资源。
- **兜底页**：加载失败 → 本地兜底页（错误 / 重试入口），不承诺离线可用。

**验收门禁**：

- 上述能力逐条演示并通过拒绝路径（权限拒绝、导航拦截、弹窗外链白名单）。
- 版本协商演示：老壳访问新站点时站点降级提示，位置与文案留档。
- 安全清单逐条对照 Electron 官方安全教程，留一份「已做 / 不适用 / 理由」表。
- Fuses 在打包产物上验证生效（runAsNode 已关闭）——**2026-12-03 顺延到 P3**：Fuses 只能在打包产物上烧，本批不产出安装器；落地记录见下。

**落地记录（2026-12-03）**：

- **已落地**：loopback 接入（静态 / history fallback / `/api` / `/socket` ws upgrade）、托盘（打开主窗 / 退出；关闭即退出、托盘常驻不做）、单实例锁 + deep link（`walnut-admin://`，本批只聚焦 + 日志）、通知（主进程 `Notification` + preload `desktop.notify`）、版本协商面（`desktop.getVersion` / `desktop.getEnvironment`）、安全清单（权限默认拒绝 + 白名单、`will-navigate` 只认 loopback、`setWindowOpenHandler` 默认拒绝 + https 外链、证书错误拒绝、IPC 发送方校验、Host 头白名单挡 DNS rebinding）。
- **验证口径（2026-12-03 所有者修正）**：不给代理造 mock 上游 —— vitest 只留纯逻辑（路径映射 / 转发头 / Host 判定 / cookie 改写），**主力验收是真实链路**：本机 PG / Redis + `apps/server` 真后端（Playwright webServer 起在 3300 / 5199）+ 真 Electron，UI 完成 OPAQUE 登录（含 CAP / TOTP-MFA），断言 login/finish 与 `me/profile` 业务成功码、socket.io 轮询与 WebSocket upgrade，均通过后壳才进入 `/home`。`test:smoke` 不进根 turbo `test`（需要显示环境）。
- **顺延 / 不做**：Fuses 烧制 → P3（只能对打包产物生效）；开机自启 → 未做（按「按需」口径，等分发形态确定）；托盘常驻模式 → 不做（与「关闭即退出」互斥，需要连同隐藏窗口 / 单实例重开一起设计）；一次性 token 硬化 → 见风险表。

**依赖**：P1。

### 3.4 P3 分发批（未签名交付 + 放行指引）

**目标**：让 Windows 产物在目标渠道可安装、少障碍，并把签名能力的触发条件与未来路径写清楚。第一版不签名（D5）。

**动作**：

- **Fuses 烧制**：P2 顺延项 —— 对打包产物关闭 `runAsNode` / `nodeCliInspect` 等开关，并在门禁里验证生效（只能在安装器产物上做，故归本批）。
- **Windows 交付**：NSIS 安装包 + 内网 / 可信渠道分发；随包交付 SmartScreen 首启警告与 Smart App Control 阻断的放行指引（SAC 开启时未签名应用直接阻断且无法逐应用放行，需写明改用可信渠道或临时关闭）。
- **签名口径**：不引入云端签名服务（Azure Artifact Signing 搁置 / 否决）与密钥管理；electron-builder 不配签名选项。
- **macOS（资源门 / 触发制）**：等 Apple Developer Program 与 macOS runner 资源到位、且出现真实 mac 用户 / 需求再开；届时未签名 / 未公证的 Squirrel.Mac、safeStorage、登录项问题按调研篇 §6.4 处理。
- **签名触发**：出现真实对外分发需求时，先评估本地离线路径（OV 证书硬件 token、开发机手工签）；云签名服务不是默认选项。
- **平台范围**：Windows 先行；macOS 分期；Linux 不做（红线见 §1.3）。

**验收门禁**：

- 未签名 NSIS 产物在干净 Win11（含 SAC 开启一台）按指引可安装 / 阻断口径说明清楚。
- 放行指引随包交付并留档（SmartScreen 首启、SAC 阻断）。
- 安装器产物不进 turbo 缓存（`cache: false` 生效核对）。
- 签名触发路径写入风险表与 §5；本批不设签名验证项。

**落地记录（2026-12-03）**：

- **已落地**：electron-builder 26.18.1 的 NSIS assisted 安装器（appId `com.walnut.admin.desktop`、productName `Walnut Admin`、asar、按用户安装、可改安装目录、artifactName `WalnutAdmin-<version>.exe`）；产物落 `apps/desktop/release/`（gitignored）。
- **admin dist 进包**：`extraResources` 把 `apps/admin/dist` 拷到 `resources/admin/dist`；主进程打包态用 `process.resourcesPath` 解析、开发态维持 `apps/admin/dist` 相对路径。托盘图标同批进 `resources/tray.png`。
- **图标**：由 `apps/admin/public/logo.png`（1328×1328，透明底）生成多尺寸 `build/icon.ico`（含 256×256），非占位图。
- **Fuses**：`afterPack` 钩子 `build/after-pack.ts` 对最终 exe 关闭 `RunAsNode` / `NODE_OPTIONS` / `--inspect*` / `file://` 额外特权，开启 `OnlyLoadAppFromAsar` 与 `EnableEmbeddedAsarIntegrityValidation`；烧写后读回校验，并断言 `resources/admin/dist/index.html` 存在（缺 admin 构建则打包失败）。
- **更新元数据**：声明 generic provider（占位地址，P4 换真实通道）后产出 `latest.yml`；`.blockmap` 同批生成。`dist:pack` 带 `--publish never`，打包过程不上传。
- **turbo**：`dist:pack` 在包级 `turbo.json` 声明 `cache: false`，不进根 build 图；安装器产物不进缓存池。
- **打包态验证（2026-12-03 实跑）**：`pnpm --filter @walnut/desktop dist:pack` 产出 `WalnutAdmin-0.1.24.exe`（约 126 MB，该版本实测）、`latest.yml`、`.exe.blockmap`；直接运行 `win-unpacked/Walnut Admin.exe`（CDP 连接）验证窗口标题 / loopback URL / `#app` / 登录表单 / `desktop.getVersion() = 0.1.24`，主进程日志确认静态根为 `...\resources\admin\dist`；接本机 PG / Redis + 真后端（3300 / 5199）完成 OPAQUE 登录（含 CAP / MFA），`login/finish` 与 `me/profile` 均 200 / 20000，socket.io 轮询与 WebSocket upgrade 通过；`ELECTRON_RUN_AS_NODE=1` 启动被忽略（壳按正常模式启动），Fuses 生效。
- **不做 / 后置**：托盘常驻模式不做（维持关闭即退出）；开机自启按「按需」后置；自动更新接线留 P4；签名维持 D5（未签名）。
- **偏差（需所有者知悉）**：任务口径写的「one-click + 允许改安装目录」在 electron-builder 里互斥（`allowToChangeInstallationDirectory` 只在 assisted 安装器生效）。本批选 assisted（可改目录、默认一路下一步）；若必须 one-click，删该选项即可，代价是不能选目录。

**依赖**：P2；macOS 分期不阻塞本批。

### 3.5 P4 CI 与发版批

**目标**：PR 门禁与发布流水线各就各位，且门禁表三处同步。

**动作**：

- **PR 门禁**（`ci.yml`）：零新增 job——新包进 workspace 后自动被 `turbo run lint / types:check / test --affected` 与 `pnpm walnut lint:turbo-cache` 覆盖；**口径 = build（electron-vite 产物，不打包安装器）**。若必须加步骤，走[架构地图](../monorepo/architecture.md)的六步接线清单。
- **发布 workflow**（`release.yml` 或新 desktop-release.yml）：tag 触发；从 `windows-latest` 起（NSIS 开箱即用）；dist:pack + `cache: false` +（未签名）产物上传 GitHub Releases 或静态托管。
- **electron-updater 通道**：generic provider 的 latest.yml 与 blockmap 同批上传；灰度用清单内 stagingPercentage，按 26.x 稳定线核对清单签名与灰度行为；27 线（Ed25519 清单签名等新行为）在 P4 前按 §5 评估。
- **门禁三表同步纪律**：任何新增 / 改名 / 删除的 walnut 命令，必须同时改 `tooling/scripts/src/ci/prepush.ts`、`tooling/scripts/src/ci/local-ci.ts`、`tooling/release/src/release/steps.ts`，并同步钉死测试（`gate-wiring.test.ts` / `ci-workflow.test.ts`）。
- **冒烟（建议）**：壳加载 dist-staging 站点并断言错误屏，Playwright 用例挂 e2e nightly，不进 PR 门禁。
- **发版节奏**：壳随 fixed 组同版本；安装器只在 tag 发布时构建。

**验收门禁**：

- PR 门禁绿且时长不因桌面包显著上升（打包不进 PR）。
- 发布 workflow 在 tag 上产出可安装且可自动更新的产物；latest.yml 与 blockmap 齐。
- 三表与钉死测试同步；`pnpm prepush` 绿；`apps/e2e` 既有套件不受影响。
- 版本号与 fixed 组锁步；release 编排零改动或仅登记新包。

**落地记录（2026-12-03）**：

- **PR 门禁保持轻量**：`ci.yml` 零新增 job —— desktop 由 `turbo run lint / types:check / test --affected` 与 `lint:turbo-cache` 自动覆盖，构建口径是 electron-vite 三段产物（`turbo run build --filter=@walnut/desktop` 实测只含 desktop 自身及其工具链依赖，不含 admin、不含 `dist:pack`）。安装器只在 tag 的 release workflow 里打。
- **发布 workflow 选型**：扩展现有 `.github/workflows/release.yml`（tag `v*.*.*` 已是触发面，`concurrency` 组按 ref 命名、`cancel-in-progress: false`，天然对同 tag 重复推送防抖），新增 `desktop` job 而**不新建 workflow** —— 仓库里 GitHub Release 的唯一创建点是该文件的 `release` job；第二个 workflow 在同一个 tag 上并发 create 会互抢。`desktop` 用 `needs: [release]` 等 Release 建好再挂资产，`deploy` 刻意不依赖它（桌面失败不阻塞服务端上线）。
- **desktop job 形态**：`windows-latest`；照 ci.yml 惯例 `pnpm/action-setup` + `actions/setup-node@v4`（Node 24，`cache: pnpm`）+ `pnpm install --frozen-lockfile`；解密 env（admin 构建需要 VITE_*）；先断言 tag 与 `apps/desktop/package.json` 版本一致；`turbo run build --filter=@walnut/admin`（**不能只 filter desktop** —— admin 不是 desktop 的 workspace 依赖，但 `extraResources` 读 `../admin/dist`，已用 `turbo --dry=json` 证明）；`pnpm --filter @walnut/desktop dist:pack`；最后 `gh release upload <tag> <exe> <blockmap> latest.yml --clobber`。`permissions` 只给 job 级 `contents: write`，`GH_TOKEN` 只绑在 upload 这一 step；workflow 无任何签名步骤（D5），job 超时 45 分钟。
- **更新通道**：`build/electron-builder.yml` 的 publish 从 generic 占位改为 **github provider**（owner/repo 写死为 `walnut-admin/walnut-admin`，取自 git origin；本地与 CI 都不依赖远端配置）。`dist:pack` 仍是 `--publish never`，本地无 `GH_TOKEN` 可正常打包（实测）；产物含 `resources/app-update.yml`（provider: github）与 `latest.yml`。electron-updater 从 devDependencies 挪到 `dependencies`（并且是 `package.json` 里的真实 semver，**不进 catalog**）：electron-builder 26 会校验该字段可解析为 >=4.0.0（`catalog:` 直接让打包失败），且 electron-vite 默认只把 `dependencies` 外置、electron-builder 才会把它与传递依赖收进 asar。
- **壳内接线**：新增 `src/main/updater.ts`（不 import electron / electron-updater 的纯逻辑，autoUpdater / confirmInstall / 定时器都可注入，便于单测）与 `index.ts` 的打包态动态装载。行为：启动后延迟 8 秒检查一次 + 托盘「检查更新」（60 秒冷却）；`download-progress` 每跨 10% 记一条（百分比 / 已下载 / 总量 / 速率）；下载完成弹「立即重启 / 稍后」，前者 `quitAndInstall()`，后者退出时自动安装（`autoInstallOnAppQuit`）。未打包态只记一行日志、零网络。electron-updater 是 CJS 且 `autoUpdater` 经 `Object.defineProperty` 导出，`import()` 的静态分析拿不到它 —— 打包态实测 `autoUpdater` 为 undefined，改用 `createRequire`（`index.ts` 顶部有注释）。
- **本地验证口径（2026-12-03）**：updater 单测 9 条（未打包零网络 / 启动延迟 / 检查失败不抛 / 手动冷却 / 下载完成确认与重复事件去重 / 进度日志阈值）；`dist:pack` 无 token 产出三件套；`win-unpacked` 实跑 0.1.24：日志显示找到 GitHub latest Release `v0.1.24`，并按预期在下载 `latest.yml` 时 404（该 Release 尚无本批资产），错误被 updater 捕获、窗口正常。
- **不做 / 后置**：不做灰度（`stagingPercentage` 本批不用，未签名交付先全量）；不做签名（D5）；不做 macOS / Linux 产物；不在 PR 门禁里打包。

**依赖**：P2；P3（分发口径）。

## 4. 风险与回退

### 4.1 风险

| #   | 风险                                     | 影响                                                                                       | 应对                                                                                                                                                         |
| --- | ---------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 未签名分发的信任门槛                     | SmartScreen 首启警告、Smart App Control 直接阻断；可信渠道之外不可控                       | 第一版不签名（D5），随包交付放行指引；真实对外分发需求出现时先评估本地离线签名路径，云签名非默认                                                             |
| 2   | Electron 内置 Node 与仓库 Node 24 的漂移 | 主进程的 Node 版本跟 Electron 发行版走，新语法 / API 可能不可用                            | 主进程代码不能用「本地 Node 24 能跑」当判据；CI 冒烟以 Electron 运行时验证                                                                                   |
| 3   | electron-vite × Rolldown 无大规模先例    | 三段构建或 CJS 产物组合在实跑中出问题                                                      | P0 必验（三段构建 + dev 编排）；不过关则换构建器，不带问题进 P1                                                                                              |
| 4   | 壳↔站点 API 契约漂移                     | 远程壳与站点解耦发版后，老壳访问新站点可能调不通                                           | preload 暴露面版本化 + 站点探测 + 降级提示（P2）                                                                                                             |
| 5   | Chromium 攻击面                          | 老 Chromium 留在用户机器上，漏洞窗口由壳更新节奏决定                                       | 壳更新通道必建（安全补丁季度级）；安全清单与 Fuses 落地                                                                                                      |
| 6   | turbo 缓存池体积                         | build 的 dist 每包数十 MB；安装器若误入缓存会挤占缓存池                                    | 安装器 `cache: false`；缓存命中异常时按 `lint:turbo-cache` 与盘上产物核对                                                                                    |
| 7   | macOS runner 费率                        | 约为 Linux 的 10 倍，双架构一轮发布即烧掉大半免费额度                                      | macOS job 只在发版跑，不进 PR；macOS 分期开启前不进矩阵                                                                                                      |
| 8   | Tauri 期权被 shim 违约侵蚀               | 壳 API 散落在业务 / 渲染代码里后，未来换壳即等于重写                                       | shim 单模块红线（D3）靠评审守住；不因 spike 取消而放松                                                                                                       |
| 9   | loopback 服务生命周期                    | 随机端口被占用 / 服务异常退出会让窗口白屏；残留 WebSocket 可能拖住退出                     | 启动失败回退内置壳页并留日志；`will-quit` 关闭服务并销毁升级连接；关窗即退出天然收尾                                                                         |
| 10  | loopback 硬化不足（后手）                | 同机恶意进程 / 网页可访问随机端口，借代理当中继（Host 白名单只挡 DNS rebinding 这一类）    | 本批只绑 127.0.0.1 + Host 白名单；一次性 token / 自定义协议头校验登记为后续硬化项                                                                            |
| 11  | 后端 realIp 在桌面端退化为 127.0.0.1     | IP 维度判定（黑名单 / 限流 / 设备风控）会把全体桌面用户当成同一个来源                      | 已知差异并写进 `loopback.ts` 头部注释；规模化前评估「壳侧透传真实公网 IP」或后端改用会话维度限流                                                             |
| 12  | Set-Cookie 重写依赖后端写法              | 后端若改 cookie 的 Domain 形态或换签名方式，桌面端登录态可能静默丢失                       | 剥 Domain 的规则有单测；真实后端登录链路已于 2026-12-03 跑通（开发/生产两种 cookie 口径都要回归）                                                            |
| 13  | 后端 UA 白名单不认 Electron              | 登录前的 `/security/sign/initial` 直接 40602，桌面壳整体不可用                             | 壳侧去掉 UA 的 `Electron/<ver>` token（保留 `@walnut/desktop/<ver>` 可辨识）；更干净的长期做法是后端白名单显式接受 Electron —— **需所有者拍板（改 server）** |
| 14  | socket.io 与 HTTP 不同端口               | 单一 origin 配置下 `/socket` 会打到 API 端口而 404                                         | `DESKTOP_SOCKET_ORIGIN` 独立配置 + 路径前缀；真实链路（轮询 + ws upgrade）已验证                                                                             |
| 15  | 打包态资源路径漂移                       | `extraResources` 落点（admin dist / 托盘图标）与主进程解析不一致时，安装后白屏或托盘无图标 | 路径只在 `resolveAdminDistDir` / `tray.ts` 一处分支；afterPack 断言 `resources/admin/dist/index.html`；打包态冒烟读主进程日志核对静态根                      |
| 16  | 首次 pack 资源下载                       | Electron / NSIS / 7zip 从 GitHub 下载，受限网络下超时或耗时数分钟                          | 只在命令环境配镜像（`ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR`），不写进仓库；P4 在 CI 侧评估缓存 / 镜像，PR 门禁不打包                          |
| 17  | 自动更新 Release 资产不齐 / 被网络拦     | 检查更新报 404 / 下载失败；用户停留在旧版本，Chromium 漏洞窗口扩大                         | desktop job 失败可对同一 tag 重跑补挂；updater 的错误只记日志、不阻塞壳启动与登录；首发按 §5.1 清单验收                                                      |

### 4.2 回退

| 触发点                                            | 回退动作                                                                             | 影响面         |
| ------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------- |
| P0 不成立（electron-vite × Rolldown）             | 换构建器（如 vite-plugin-electron 路线）或降 Vite 线专项评估；PoC 目录归档，不入主干 | 零             |
| 未来重启 Tauri 评估                               | 按 shim 边界重写壳层；站点零改动（D2 的套壳定位保证）                                | 壳层           |
| 路线 A 前提被破坏（主进程引入 workspace node 包） | 先回退该依赖；确需 Node 共享包时按专项重开路线 B（白名单 + boundaries 同批改）       | 门禁配置       |
| 签名需求出现但资源不到位                          | 维持未签名 + 可信渠道与放行指引；macOS 不开，等真实需求                              | 分发面         |
| P1 后 desktop app 不可行                          | 摘除 app 骨架 + fixed 成员 + commitlint scope + catalog 条目 + 文档登记              | 其他端不受影响 |
| loopback 服务在目标环境不可用（端口 / 反代）      | 回退内置壳页（`walnut` 自定义协议）；`DESKTOP_BACKEND_ORIGIN` 指到可达的等价边缘     | 桌面壳         |

## 5. 未决问题

| #   | 问题                       | 需要的决定 | 建议默认                                                                                | 最晚时点 |
| --- | -------------------------- | ---------- | --------------------------------------------------------------------------------------- | -------- |
| U1  | macOS 分发与 CI 开启时机   | 所有者     | 等真实 mac 用户 / 需求出现，Apple Developer 与 macOS runner 资源到位再开                | 触发时   |
| U2  | electron-builder 27 线评估 | 架构       | 26.x 稳定线起步；27 线（Ed25519 清单签名等新行为）在 P4 前评估，差异以实测为准          | P4 前    |
| U3  | 签名能力触发路径           | 所有者     | 出现真实对外分发需求时评估本地离线路径（OV 证书硬件 token、开发机手工签）；云签名非默认 | 触发时   |
| U4  | 自动更新首次真实链路       | 发版执行人 | 首个 P4 之后的 tag 按 §5.1 清单逐项核对；失败可对同一 tag 重跑 desktop job 补挂资产     | 首次 tag |

### 5.1 首次真实发版验证清单（P4 遗留）

以下事项本地无法完整验证（缺真实 GitHub runner / Release 资产 / 旧版安装态），必须由一个真实 tag 打通：

1. **workflow 在真实 runner 上的行为**：`windows-latest` 上 `pnpm install --frozen-lockfile`、admin 构建、`electron-builder` 下载 Electron / NSIS / 7zip 资源均未被网络策略阻断（限流网络下可能超时；镜像只在命令环境配，不进仓库），45 分钟上限是否充足。
2. **Release 资产挂接**：`gh release upload` 成功；`gh release view <tag> --json assets` 能列出 `WalnutAdmin-<version>.exe`、`WalnutAdmin-<version>.exe.blockmap`、`latest.yml` 三个资产；Release 既不是 draft 也不是 prerelease（electron-updater 只认 latest）。
3. **清单与产物一致**：`latest.yml` 的 `version` 等于 tag、`sha512` / `size` 与实际 exe 一致（分发侧可用 `certutil -hashfile <exe> SHA512` 复核）。
4. **真实升级链路**：安装上一 tag 的 exe（旧版本）→ 启动 → 托盘「检查更新」（或等 8 秒自动检查）→ 日志出现 GitHub latest 查询、`latest.yml` 下载、`download-progress`、`update-downloaded` → 点「立即重启」→ 重启后 `desktop.getVersion()` 为新版本；选择「稍后」时退出应用应自动安装。
5. **增量更新**：观察 `.blockmap` 是否被请求（服务端 206 / 只下载差量）；失败则退回全量下载也应能完成（`.blockmap` 缺失不应阻塞更新）。
6. **未签名与更新共存**：SAC 开启的机器升级新版安装器时的行为（可能被直接阻断，按 README 的可信渠道 / 放行指引处理）；SmartScreen 对下载的 exe 的提示符合预期。
7. **失败不阻塞**：断网启动只有 updater 错误日志、窗口正常；Release 里缺 `latest.yml` 时点击检查只记 404 错误（本地已实测到这一点）。
8. **重跑语义**：同一 tag 在 Actions 里 Re-run desktop job，`--clobber` 覆盖资产不报 `AlreadyExists`；旧版本 updater 在重跑后仍能拿到完整三件套。

**已关闭（2026-12-03 定案）**：原 U1 壳选型 → D3（Electron）；原 U2 主形态 → D4（打包本地 dist）；原 U3 tags 路线 → D6（路线 A）；原 U4 tsconfig → 批内默认值（ts.json）；原 U5 Windows 签名 → D5（第一版不签名、不引入云服务）；原 U6 macOS 分发 → D5（Windows-first 分期，保留为上表 U1）；原 U7 Tauri 对照 spike → 取消（D3）；原 U8 Linux → 红线（D5 维持）；原 U9 electron-builder 版本线 → 批内默认值（26.x 起步，保留为上表 U2）。

## 6. 相关文档

- [桌面端套壳选型调研](../industry-research/desktop-shell-research.md) —— 壳选型论证、行业案例、签名实务与 2026-12-03 追记（D1–D6 的论证依据）
- [mobile-app / miniapp 实施计划](./mobile-miniapp-plan.md) —— D11 与批次顺序互认；桌面批次完成后再启动
- [Package 抽离实施计划](./package-extraction-plan.md) —— 新端批次接口与共享包治理口径
- [ADR 0039 多端客户端选型](../adr/0039-multi-end-client-selection.md) —— Electron / Capacitor /
  小程序（原 Taro，2026-12-09 起 weapp-vite）的选型定案与发版资产口径
- [ADR 0040 桌面壳 loopback 集成](../adr/0040-desktop-shell-loopback-integration.md) —— D7 方案 A
  的决策记录与安全加固基线
- [架构地图](../monorepo/architecture.md) —— 现状判据与「我要加 X，该放哪」
