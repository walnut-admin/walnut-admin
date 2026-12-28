---
docType: error-code
owner: auth
---

# 四端证据缺口：Desktop 逐码直采与 native 覆盖

> **定位**：把「全量错误码 × 三套端」（Web+Desktop / miniapp / mobile）拆成四端来读：Web 已到哪、Desktop 直采缺多少、miniapp / mobile 各缺哪些 UI 码、哪些不是缺采。是 [错误码影像归档](/content/errors/evidence) 与 [验证证据地图](/content/testing/verification-evidence) 的缺口展开页。
> **快照口径**：审计时点 `2026-12-22` / HEAD `eaf043240`（文档落盘时 HEAD `32112f3e7`）；影像索引采集时点 `ee441cac1`（`generatedAt 2026-12-21T03:25:01Z`）。数字是 as-of 快照，不随代码自动刷新。机器可读：[`native-gaps.json`](/media/round16/native-gaps.json)、[`native-gaps.tsv`](/media/round16/native-gaps.tsv)。
> **证据边界**：本页只讲覆盖与缺口；逐码行为以 [全量错误码矩阵](/content/errors/matrix) 为准。**没采到 ≠ 通过**，缺口不伪造。

## 四端速览（as-of `2026-12-22`）

| 端      |        有效 UI 生产码 |           docs 内嵌截图 |       逐码直采 | 缺口                              |
| ------- | --------------------: | ----------------------: | -------------: | --------------------------------- |
| Web     |                    66 |             **66 / 66** | 66（Web 真端） | 0 个 UI 码；`40012` 静默无证据    |
| Desktop | 66（共享 admin 构建） |     70 个码（共享构建） |          **0** | 66 个逐码直采全缺；仅 flow 级直采 |
| miniapp |                    64 | 6 码（含 `40119` 变体） |           6 码 | 59 个 UI 码                       |
| mobile  |                    64 |                    5 码 |           5 码 | 59 个 UI 码；`40119` 无 UI 入口   |

- Web 的 70 个 docs 截图码 = 66 个 UI 码（全部内嵌）+ 4 个非默认 UI 码：`40011`（`round5` legacy 截图）、`40117`、`40119`（变体截图）、`40125`（修复前对照图）。
- Web 另有 5 码只有网络证据：`40101` `40112` `40113` `40120` `40126`；`40012` 无证据。
- 对账：`70 截图 + 5 网络 + 1 无证据（40012）+ 10 drill-only + 1 reserved（40129）+ 1 success（20000）= 88`。
- 审计时点 Web 为「44 个 docs 截图 / 28 个仅索引」；补链后为「70 / 0」，Desktop 共享构建同为「70 / 0」，**逐码直采仍为 0**；miniapp / mobile 不变。
- 机器矩阵 `/media/round16/evidence/error-code-matrix.tsv` 为**补链后状态**（按 `round13/index.json` 的 code→files 与 docs 实际引用重算）：`web_status` = `docs-screenshot` 63 / `docs-screenshot+network` 6 / `docs-legacy-screenshot` 1 / `docs-network-only` 5 / `none` 1 / `drill-only` 10 / `reserved` 1 / `success-n/a` 1；`index-only` 0；`desktop_status` 同步为 `shared-build-docs-only` 70 / `shared-build-docs-network-only` 5（非共享截图的码保持 `none` / `drill-only` / `reserved` / `success-n/a`）。

> 口径修正：「66 个有 UI 生产码全部已采」只对 Web 成立。四端口径下 miniapp / mobile 各缺 59，Desktop 没有任何逐码直采。`40129` 是 reserved（不是 production）；`88 = 1 success + 76 production + 10 drill-only + 1 reserved`，其中 `production` 77 含 `20000` 成功。

## Web 已到哪

- 66 个 UI 生产码全部有索引证据，且全部已 docs 内嵌：toast 30 码见 [Web toast 证据](/content/errors/evidence-web-toasts)；`40099` / `40127` / `40128` 与 v3 自愈见 [v3-only 错误码证据](/content/errors/evidence-v3)；登录 / 设备 / QR / 会话终态 / CAP 等流程与路由见 [错误码影像归档](/content/errors/evidence)。
- 静默码用网络证据：`40101` `40112` `40113` `40120` `40126`。`40103` 的真实错口令 toast 在影像归档（不在 30 张注入 toast 内）。
- 仍是缺口：`40011` / `40012` 换钥重签；`40101` / `40120` 的浏览器 UI 路径；真实 `40105` / `40106` / `40122` / `40667` / `42900` / `42901` / `50301` 等服务端触发。见 [未采集清单](/content/errors/evidence#gaps)。

## Desktop：共享构建推断，不是直采

- Web 与 Desktop 共用同一 `apps/admin` 构建；docs 的 `web-desktop` surface 截图来自 Web 真端，对 Desktop 只能算「共享构建推断」。
- 直采只有 flow 级：`desktop-shell-home.png` / `desktop-shell-data.png`（真 Electron、`AT ct=admin-desktop`，`round12`）；`round12` 归档 6 张（login / home / data / after-logout / after-relogin / final）；`round5` D1–D5（NSIS 安装版，见 [四端截图图库](/content/monorepo/four-end-screenshot-gallery)）。
- 逐码直采 **0**：没有任何错误码在 Electron 壳内按码采过；`round12 v3-full` 的 Desktop 用 `SIGN_V3_MODE=prefer`，不构成 v3-only 通过。
- 建议：不为 68 码逐个补 Desktop（成本高、共享构建行为一致）；补 1 条当前构建的 flow 级录屏（V-03），并继续明确「共享构建 + flow 级直采」口径；若确需逐码，按 P0 小范围采并单列端与来源，不把 Web 图搬到 Desktop 名下。

## miniapp / mobile：61 + 61 缺口

**已真采**（docs 均内嵌）：miniapp `40102` `40115` `40118` `40119` `40606` `40607`（`40119` 为 step-up 变体）；mobile `40102` `40115` `40118` `40606` `40607`。其余 UI 生产码两端均无截图；两端 59 个缺口码相同。

| 分组（resolver group） | 个数 | 缺口码（miniapp 与 mobile 相同）                                                        |
| ---------------------- | ---: | --------------------------------------------------------------------------------------- |
| `request-invalid`      |    5 | `40000` `40001` `40002` `40003` `40099`                                                 |
| `login-intent-qr`      |    8 | `40050` `40051` `40052` `40053` `40054` `40055` `40056` `40057`                         |
| `login-intent-device`  |    7 | `40060` `40061` `40062` `40063` `40064` `40065` `40066`                                 |
| `auth-credential`      |    4 | `40103` `40104` `40107` `40108`                                                         |
| `forbidden`            |   11 | `40105` `40106` `40300` `40601` `40602` `40603` `40604` `40608` `40609` `40610` `40667` |
| `auth-session`         |    5 | `40109` `40121` `40123` `40124` `40127`                                                 |
| `mfa`                  |    1 | `40114`                                                                                 |
| `capability`           |    1 | `40122`                                                                                 |
| `auth-signature`       |    1 | `40128`                                                                                 |
| `auth-wechat`          |    5 | `40131` `40132` `40133` `40134` `40135`                                                 |
| `not-found`            |    2 | `40400` `40401`                                                                         |
| `device`               |    1 | `40605`                                                                                 |
| `rate-limit`           |    2 | `42900` `42901`                                                                         |
| `server-error`         |    3 | `50000` `50001` `50002`                                                                 |
| `service-unavailable`  |    3 | `50300` `50301` `50302`                                                                 |

**可达性分层**（不是所有 59 个都值得补；来自证据审计 §2.6）：

- **P0 UI（9）**：`40103` `40099` `40128` `40122` `40127` `40109` `40121` `40123` `40124`。
- **P0 静默网络（5，不在 59 个 UI 缺口中）**：`40116` `40117`（CAP 静默自动求解）、`40125` `40126` `40113`（v3 自愈网络）。
- **P1（16，API 可造 / 需种子）**：`40105` `40106` `40667` `42900` `42901` `50301` `50000` `50300` `50302` `40114` `40601` `40602` `40604` `40608` `40609` `40610`。
- **P2（难自然触达，可保留「说明 + 替代证据」）**：其余按组见上表；含 `40050–40057`（QR 确认，native 无该入口）、`40060–40066`（device login 自然产生在桌面端）、`40131–40135`（微信小程序 legacy，需真实 provider / 测试号）、`40000–40003` / `40300` / `40400` / `40401` 等通用错误，以及 `40104` `40107` `40108` `40603` `40605` `50001` `50002`。`40136`、`40137` 已退役并保持不复用，不再属于当前码表与缺口清单。

## 不是缺口、也不能伪造的

- **drill-only 10 码**（无生产 throw，只经 `GET /app/error/:code` 演练）：`40100` `40110` `40402` `40600` `40666` `40800` `50003` `50303` `50400` `50500`。不建 UI 影像，也不计入 59 个 UI 缺口。
- **reserved**：`40129` 仅保留枚举、server 无 emit；`X-Sign-Version: 2` 实测 `40112`。**success**：`20000`。
- **native 默认静默的 11 个生产码**：`40011` `40012` `40101` `40111` `40112` `40113` `40116` `40117` `40120` `40125` `40126`；mobile 另有 `40119`（当前无真实 UI 入口）。这些要用网络 / probe 证据，不补 UI 截图。
- **不能跨来源移植**：Web 的 `injected-response` / `page-render` 截图只证明 Web UI 呈现，不能当作 native 或 Desktop 直采；Desktop 的「共享构建推断」不是直采；native 若要补，必须是真实 DevTools / AVD 运行（`source: real` 或标注受控状态）。
- **`40119`**：miniapp 已有 step-up 变体真图；mobile 无调用 sensitive 守卫的真实 UI 入口（无改密 / 安全身份操作），保持「不伪造」。

## 下一轮采集建议与复现入口

顺序（与 `video-plan.json` 一致）：

1. **Mobile AVD（V-14）**：先补 P0 UI `40103` `40099` `40128` `40122` `40127` 与会话终态 4 码（`40109` `40121` `40123` `40124`），再补静默网络 `40116` `40117`；AVD `walnut-pixel`、APK 与 `adb screenrecord` 路径成熟。
2. **miniapp DevTools（V-13）**：v3-only 真端回归 + 同一批 P0 码 + CAP 静默网络；需清 compile cache，并用 `VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3001/w/v1` 重建 dist。
3. **Desktop（V-03）**：先重建当前构建（`apps/desktop/release/win-unpacked` 为 `2026-12-20` 构建、NSIS 为 `2026-12-19`，早于审计时点 HEAD），录 1 条 flow 级（含 loopback / 原生确认）；逐码不做 66 个。
4. **Web 残余（V-15 等）**：`40011` / `40012` 换钥重签、`40101` / `40120` 浏览器 UI 路径；真实 `40122` / `40105` / `40106` / `40667` / `42900` / `42901` / `50301` 触发。

- 只采真实可达的码；环境不可用就如实记 blocked，不补假图。
- **机器清单**：[`native-gaps.json`](/media/round16/native-gaps.json)（summary / 59×2 清单 / 分组 / P0–P2）、[`native-gaps.tsv`](/media/round16/native-gaps.tsv)（59 行：code / meaning / group / ui / priority）。
- **审计底稿**（本机 gitignored）：`verification-artifacts/round16/evidence-audit/report.md` §2.6 / §2.7 / §5.2、`coverage.json`；`video-plan.json` 随文档站发布为 `/media/round16/evidence/video-plan.json`。
- **采集脚本 / 复跑**：`apps/e2e/scripts/round13-media/{capture-miniapp,capture-miniapp-expansion,capture-mobile,capture-mobile-expansion}.ts`、`apps/e2e/tests/media/round14-media-v3.spec.ts`、`apps/e2e/scripts/round14-v3/probe-v3-errors.ts`；命令与前置见 [验证证据地图](/content/testing/verification-evidence) 与 `/media/round13/README.md`。

## 相关

[错误码影像归档](/content/errors/evidence) ｜ [Web toast 证据](/content/errors/evidence-web-toasts) ｜ [v3-only 错误码证据](/content/errors/evidence-v3) ｜ [验证证据地图](/content/testing/verification-evidence) ｜ [全量错误码矩阵](/content/errors/matrix) ｜ [四端截图图库](/content/monorepo/four-end-screenshot-gallery) ｜ [四端演示视频](/content/monorepo/four-end-video-demos) ｜ [错误码总览](/content/errors/)
