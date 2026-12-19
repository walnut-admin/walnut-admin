# Electron 体积与运行时选型行业调研（2026-12-19）

> **性质**：只读调研 + 本机测量（2026-12-19），为 [桌面端路线图](../roadmap/desktop.md) 的 Electron 45.8.2 升级与「是否换 Tauri」提供依据。
> **口径**：桌面安装态 / NSIS 体积为当日 0.2.8 快照；外部数据来自官方发布页与公开分发文件；Tauri 迁移成本为**推断，未经 spike**。
> **来源**：完整报告（gitignored）`verification-artifacts/2026-12-19-round3/reports/electron-size-industry-research.md` 与 `electron-size-summary.md`。本文只留可长期引用的结论，不复制实测明细。
> **后续状态**：调研结论「45.6.0 → 45.8.2」已落地（[electron-45.8.2-upgrade.md] 报告与桌面路线图）；本页保留选型依据。

## 0. 五句话结论

1. **Electron 45 是最新稳定主线，但调研时 45.6.0 已不是最新 minor**：npm `latest` = **45.8.2**（2026-12-18；Node 24.24.0 / Chromium 156.0.8078.159）。46 只有 beta（调研时 46.0.0-beta.6），stable 尚未发布；官方支持最近 3 个 stable 大版本，只支持每线最新 minor → **45.6.0 已不在支持口径内，应升 45.8.2**。
2. **安装 300 多 MB 是 Electron 正常形态，本仓已是精简档**：安装态约 323 MiB，其中壳约 309 MiB（≈ 95.7%）、业务 admin 约 13 MiB；NSIS 约 111 MiB（压缩到安装态的约 34%）。业务全删仍约 310 MiB，继续从业务侧省没有意义。
3. **「别的 Electron 应用更轻」多半是错觉**：本机只读测量中，DeepSeek Harness（Electron 44）安装约 1.12 GiB、ZCode 4.2.1（Electron 44）约 905 MiB、VS Code 约 2.0 GiB，均大于本仓；安装器也更大。未见共享 Electron 运行时；它们只是可能用差分更新或安装在 `%LOCALAPPDATA%`。
4. **升级 Electron 不会更小**：官方 win32-x64 zip 从 43 到 45 约 145 → 151 MiB，46 beta 约 157 MiB；45.6 → 45.8.2 仅约 +0.3 MiB。**不为体积升 46**：46 移除同步 `safeStorage`（本仓 `device-key.ts` 多处使用），需异步迁移 + Chromium / Node 升级回归；45 支持到 2027-04-27。
5. **要真正小只能换系统 WebView 壳（Tauri / Wails）**：Tauri 官方最小应用 < 600 KB、Wails 典型约 10 MB，但借 WebView2 运行时；Windows 无 WebView2 的离线安装器要 +约 127 MB，固定版 +约 180 MB → **内网离线场景相比当前 111 MiB NSIS 没有优势**，且需重写壳。

## 1. 版本与支持线（2026-12-19 查询）

| 项                | 值                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| Electron `latest` | 45.8.2（publish 2026-12-18）                                                                    |
| 45.x 最新 minor   | 45.8.2                                                                                          |
| 46.x              | 46.0.0-beta.6（beta，不升级）                                                                   |
| 本仓 catalog      | `electron` → 45.8.2（`apps/desktop/package.json` 用 `catalog:` 唯一消费）                       |
| 本机运行时        | Electron 45.8.2 / Chromium 156.0.8078.159 / Node 24.24.0                                        |
| 官方支持口径      | 最近 3 个 stable 大版本（调研时 43 / 44 / 45）；每线只支持最新 minor；45 EOL 约 2027-04-27      |
| 注意              | 46 移除同步 `safeStorage`；`device-key.ts` 仍需在 45 EOL 前完成 `decryptStringAsync()` 迁移评估 |

## 2. 本机对照（只读测量）

| 应用                        | 壳                     |     安装目录 |          安装器 | 关键构成（约）                                                   |
| --------------------------- | ---------------------- | -----------: | --------------: | ---------------------------------------------------------------- |
| **Walnut Admin 0.2.8**      | Electron 45.6.0        |   323.28 MiB | 111.17 MiB NSIS | 壳 309.40；admin 12.69；asar 0.96（Round3 瘦身后）               |
| DeepSeek Harness 0.3.0-rc.4 | Electron 44.11.5       | 1,123.28 MiB |      298.28 MiB | resources 755；locales 48.30；根 ~320；内置 node / Python / pnpm |
| ZCode 4.2.1                 | Electron 44.7.0        |   905.42 MiB |      227.77 MiB | app.asar 371；glm 133；tools 31；locales 1.12                    |
| Apifox 2.8.22               | Electron 37.7.0        |   804.24 MiB |      186.58 MiB | app.asar 365.87                                                  |
| Another Redis 1.7.1         | Electron 12.2.3（EOL） |   185.88 MiB |       58.98 MiB | app.asar 仅 9.25；极简业务仍约 186 MiB                           |
| VS Code 1.151.0             | Electron 43.8.13       | 2,088.81 MiB |      249.72 MiB | 两版本残留；单版本树约 722 + exe 227                             |
| Clash Verge 2.5.10          | Tauri 2 + WebView2     |   210.58 MiB |            未测 | exe 52.53；mihomo ×2 ~117；geo 40.75；WebView2 运行时另计        |

> 外部安装器 HEAD：Slack 4.53.304 ≈ 159 MiB、Notion 7.48.0 ≈ 113 MiB、VS Code 1.151.1 ≈ 250 MiB。Discord 本机不可达，未取得可信字节数。

## 3. 从 Electron 内部还能省多少

| 选项                                                                                          |                                    安装态可省（上限） | 判断                                                                   |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------: | ---------------------------------------------------------------------- |
| **Brotli 静态服务**（保留 `.br`；loopback 加 `Content-Encoding: br` / `Vary`；无 `.br` 回退） | 约 9.5 MiB（admin 12.7 → 3.2；覆盖约 414 / 506 文件） | 唯一值得评估的 >5 MiB 项；需改 `loopback.ts` + 回归；NSIS 收益预计很小 |
| 删除 / 外置 tinymce                                                                           |                                            ≤ 约 4 MiB | 懒加载只改善首屏、不减少安装包；删功能需产品同意                       |
| 删除 `en-US.pak`                                                                              |                                              ~0.6 MiB | 太小                                                                   |
| 删除 `LICENSES.chromium.html`                                                                 |                                              ~5.4 MiB | 合规风险，不做                                                         |
| 删 GPU / 软件渲染 DLL                                                                         |                                               ~34 MiB | 白屏 / 兼容风险高，仅约 10%，不做                                      |
| `ffmpeg` / `vulkan` / `wer`                                                                   |                                                ~4 MiB | 风险收益不匹配                                                         |
| 升 Electron 46                                                                                |                                            预计 **+** | 不为体积升级                                                           |
| `compression: maximum` / asar 再裁 / store-asar                                               |                                            0 / ~0 / 0 | 实测无效或已到边界                                                     |
| 换 Tauri                                                                                      |        壳约 309 MiB → 估计总安装 30–60 MiB 级【推断】 | 需重写 + WebView2 前提；见 §4                                          |

**结论**：继续 Electron 的安装态下限约 310–317 MiB；要 <300 MiB 需删高风险 DLL / 许可或换运行时，不建议。

## 4. Tauri 替代：能迁什么、硬约束与成本

- **可复用**：`apps/admin`（Vue 3 + Vite 8）、`@walnut/contract`、后端、协议 / 载荷定义、业务流程与 E2E 规格。
- **必须重写 / 重测**（`apps/desktop/src` 主进程约 4.3k 行 / 14 文件 + 测试约 3.7k 行 / 12 文件；218 单测）：
  - loopback 静态 + `/api` 反代 + `/socket` WebSocket + 固定端口 `netsh` 探测 + `/v1/desktop/**` 发现面（`loopback.ts` 约 618 行、`local-api.ts` 约 599 行）；
  - 设备密钥 Ed25519 + `safeStorage` 加密落盘（`device-key.ts` 约 439 行；**存量 DPAPI 密文迁移是最大安全风险**）；
  - 服务端签名摘要 + 原生确认框（防 renderer 伪造）；
  - 深链 / 单实例 / 托盘 / 通知；
  - electron-updater → Tauri updater（强制 minisign 签名；`latest.yml` → `latest.json` + `.sig`；密钥管理 / 轮换）；
  - Fuses / asar 完整性 / CSP / 权限模型；Playwright `_electron` e2e 改 WebDriver / tauri-driver。
- **成本粗估（推断，未经 spike）**：≥ 4–8 人周（熟悉 Rust、Windows-only）；无 Rust 经验 / 含安全外审按 8–12 人周预留；不含多平台。
- **不推荐 Tauri + Node sidecar**：Node 运行时约 90 MB + admin 约 13 MiB + Tauri 壳 → 约 100–130 MB 安装器，体积优势基本消失。
- **spike 门槛（仅当硬指标）**：1–2 周；目标机有 WebView2 时安装器 ≤40 MiB / 安装态 ≤60 MiB；无 WebView2 离线安装器 ≤ 当前约 111 MiB；核心安全用例 + 真实登录 / 设备快捷登录 / 更新 / 深链 / 托盘全过；有长期 Rust owner。

## 5. 混合策略与建议

- **P0**：保持 Electron，`45.6.0 → 45.8.2`（补丁级，约 0 体积变化，拿安全 / 稳定性修复）；**不升 46**；不启动 Tauri 迁移。
- **P0**：46 前完成 `safeStorage` 异步迁移（`device-key.ts` + 测试；旧密文可用 `decryptStringAsync`）；45 EOL（2027-04-27）前切 46 / 47。
- **P1**：评估 Brotli 静态服务（约 9.5 MiB 上限）；tinymce 懒加载作为 Web / 首屏优化，不为安装体积删功能。
- **P1**：README / 发版说明透明解释「约 111 MiB 下载 / 323 MiB 安装，其中约 309 MiB 是 Electron 壳」。
- **P2**：仅当「安装包 ≤40 MiB」成为硬 KPI 才做 Tauri 1–2 周 spike；否则保持 Electron。PWA 只能作为无需安装的轻量入口（不能做设备密钥 / 原生确认 / 托盘 / 深链 / 自动更新 / 单实例 / Fuses），不是桌面等价替代。

## 6. 相关

- [桌面端路线图](../roadmap/desktop.md) · [桌面壳选型调研](./desktop-shell-research.md) · [ADR 0042 固定端口与设备密钥](../adr/0042-desktop-quick-login-fixed-port-device-key.md)
- 实现与验证（gitignored）：`electron-size-summary.md`、`desktop-size.md`、`electron-45.8.2-upgrade.md`
- 关键来源：<https://releases.electronjs.org/schedule> · <https://www.electronjs.org/docs/latest/tutorial/electron-timelines> · <https://v2.tauri.app/start/> · <https://v2.tauri.app/distribute/windows-installer/> · <https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution>

## 7. 测量口径与限制

- **只读测量**：本机应用体积取安装目录实际字节 / 文件数；安装器取下载文件或官方 URL HEAD；未启动不必启动的应用（只读盘 / manifest），未改系统状态。
- **对比维度**：安装态、安装器、asars / resources / locales / 内置 runtime 分项。应用自更新缓存、旧版本残留（如 VS Code 两版本）会放大安装态，比较时尽量看单版本树。
- **Electron 官方体积**：按 releases 的 win32-x64 zip 大小与解压后大小（同一发布线对比）；本仓 NSIS 体积是 electron-builder 压缩结果（约安装态 34%），与官方 zip 不可直接相加。
- **Tauri / Wails**：官方「最小应用」体积不代表本仓等价应用（无后台 Node、无 loopback / 设备密钥 / 原生确认 / 更新）；本仓估算 `【推断】` 未 spike。WebView2 的运行时可能由系统共享：装机有 WebView2 时轻，离线 / 无 WebView2 时 `offlineInstaller` / 固定版要另加约 127 / 180 MB。
- **其他应用对照**：DSH / ZCode / Apifox / VS Code 等是「本机已装实例」，版本、缓存、插件差异大；仅用于判断「300+ MB 是否异常」，不当行业均值。
- **未做**：Docker Hub 官方 tag digest 独立比对（本机直连不可达）、Tauri spike、46 升级回归、Brotli 实测、自动更新 / 多平台体积。

## 8. 未确认项 / 后续复核

1. **Electron 45.8.2 已升级**（[electron-45.8.2-upgrade.md] 报告 / 桌面路线图），本页体积结论仍按调研时 0.2.8 快照；升级后 NSIS 实测 111.38 MiB，与调研结论一致（约 +0.2 MiB）。
2. **46 迁移**：46 移除同步 `safeStorage` → 本仓 `device-key.ts` 需改 `decryptStringAsync` 异步迁移 + Chromium 156 → 160 / Node 24 → 26 回归；45 EOL 约 2027-04-27，需在此之前完成。46 beta 体积也不降反升（约 157 MiB zip）。
3. **Brotli 静态服务**：理论上限约 9.5 MiB（安装态），需改 loopback `Content-Encoding` / `Vary`、保留 `.br` 与无 `.br` 回退、CSP / 缓存回归；NSIS 压缩后收益更小。未实测。
4. **Tauri spike**：仅当安装包 ≤40 MiB 成为硬 KPI；门槛与工作量见 §4；需确认 WebView2 在目标机 / 内网离线场景的可用性与分发成本。
5. **PWA**：可作为无需安装的轻量入口，但不能替代设备密钥 / 原生确认 / 托盘 / 深链 / 自动更新 / 单实例 / Fuses；仓内当前无 manifest / service worker，是增量工程。
6. **Tauri + Node sidecar**：Node 约 90 MB 参照下体积优势基本消失，不推荐。
