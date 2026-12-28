---
docType: testing
owner: testing
---

# 证据与视频归档

> **读这一页能回答**：测试证据分几类、各放哪；哪些诊断文件只留本机、不上传 GitHub；怎么脱敏；视频怎么录、怎么命名、怎么索引；保留多久、怎么清理。
> **权威边界**：E2E 的脱敏实现是 `apps/e2e/lib/redact.ts` 与 `apps/e2e/scripts/redact-log.ts`；重链路（E2E / 全量集成）只在本地运行，不上传 GitHub artifact；媒体索引在 [错误码总览](/content/errors/) 与 [流程总览](/content/flows/)。

## 四类证据，四个去处

| 类别               | 内容                                                                                      | 存放 / 上传                                                               | 入库？                                        |
| ------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------- |
| 本地诊断（不上传） | `junit.xml`、`results.json`、脱敏 `backend.log`、`stack.json`、`baseline.manifest.json`   | 本机 `apps/e2e/test-results/` 与 `.e2e/<profile>/`（gitignored）          | 绝不提交 / 上传                               |
| 本地调试           | trace（`retain-on-failure`）、失败截图（`only-on-failure`）、HTML report、`test-results/` | 本机 `apps/e2e/playwright-report`、`apps/e2e/test-results`（gitignored）  | **绝不**上传 / 提交                           |
| 验收证据           | 截图 / 录屏 / `summary.json` / 脱敏日志；真实 DevTools、AVD、Electron 证据                | `verification-artifacts/<date>-roundN/e2e/<end>/`（ignored，本机 / 归档） | 不入库；只把**脱敏后**的图 / 视频放 docs 媒体 |
| 文档媒体（公开）   | 脱敏 png / mp4 / webm + 说明 / 索引；错误码与流程影像                                     | `apps/docs/src/public/media/...` + 对应内容页                             | 随仓库；过脱敏扫描与 docs 门禁                |

## 本机诊断的严格 allow-list（不上传）

重链路只在本地运行，GitHub Actions 不再上传 `e2e-diagnostics-<profile>` 或 `e2e-stage-bundle`。以下东西**永远不进公开位置 / 不提交**：

- trace、截图、HTML report（含请求头、响应体、token、cookie）；
- 未脱敏的后端日志、env-local、任何密钥；
- 视频（默认不录；evidence run 的录屏只留本地）。

`backend.log` 落盘前已由 `apps/e2e/lib/redact.ts` 逐行脱敏；需要复核时用 `redact-log.ts` 对既有日志整份原子重写，脱敏不通过就不归档 / 不引用。诊断文件只在本机 `apps/e2e/test-results/`、`.e2e/<profile>/` 与 `verification-artifacts/` 中使用。

## 脱敏规则

- **红线**：token / Authorization / Cookie / 密码 / 验证码 / 私钥 / 密钥 / 手机号 / 邮箱 / 真实 PII / 内网 IP。
- 日志沿用 `apps/e2e/scripts/redact-log.ts` 与 `apps/e2e/lib/redact.ts`（JWT、Bearer、私钥形态等 pattern）；脱敏后做一次扫描再归档。
- 截图 / 录屏先遮挡或裁切敏感区域（登录页账号、验证码、设备号、Token 弹层、浏览器地址栏 query 等）；设备号按规范脱敏展示。
- 不把 `verification-artifacts/` 里的原始抓包 / 截图直接拷进 docs 或公开位置；公开媒体必须是脱敏后副本。
- 验收证据里如需保留原始数据排障，只放 gitignored 目录，并在报告里写「未公开 / 仅本机」。

## 视频规范

- **常规 E2E 不录屏**：`apps/e2e/playwright.config.ts` 当前 `video: 'off'`；`trace: 'retain-on-failure'`、`screenshot: 'only-on-failure'` 只留本机。
- **evidence run 才录**：按端使用录制脚本 / 手工录屏（DevTools、AVD `screenrecord`、ffmpeg / Playwright 录制等），产物落本地验收证据目录；**不上传视频 / trace**（重链路只在本地跑）。
- **建议规格**：480–720p、单个流程 ≤30–60s、≤10MB；格式 `mp4` / `webm`。录前清 storage、退出无关账号、禁 PII。
- **当前没有** `E2E_RECORD_VIDEO=1` 之类的自动开关；不要按不存在的开关写 runbook。需要自动录屏时，按端在 evidence 脚本里显式实现，并保持默认行为不变。
- 视频 / 图片进入 docs 前：脱敏 → 压缩 → 按下方命名 → 在索引页登记说明；不要为「看起来完整」伪造画面或复用别处的截图。

## 命名与目录

- 建议命名：`<end>/<flow>-<step>-<yyyyMMdd>-<shortcommit>.<png|mp4|webm>`，例如 `miniapp/device-banned-verify-20261221-6e9e1c1f.png`；每一步配一行 caption。
- 目录建议：验收证据 `verification-artifacts/<date>-roundN/e2e/<end>/`；公开媒体 `apps/docs/src/public/media/<round>/<end>/`（以实际索引页链接为准）。
- 索引维护：错误码 → [错误码总览](/content/errors/)；认证 / 设备流程 → [流程总览](/content/flows/)；四端基线 / 视频 → [四端基线截图图库](/content/monorepo/four-end-screenshot-gallery)、[四端演示视频](/content/monorepo/four-end-video-demos)。新章节只**链接**索引，不复制媒体清单。
- 错误码 / 流程影像已归档（机器索引 `apps/docs/src/public/media/round13/index.json`，采集时点 commit `ee441cac1`）；覆盖、来源、脱敏口径与未采集清单见 [错误码影像归档](/content/errors/evidence)，未采集的 code × 端保持「未验」。分页：[Web toast 全量](/content/errors/evidence-web-toasts)、[v3-only 错误码证据](/content/errors/evidence-v3)、[四端证据缺口](/content/errors/evidence-native)（机器清单 `/media/round16/native-gaps.json`）。

## 保留期与清理

- GitHub Actions 不再上传 E2E 诊断 / 构建产物 artifact；本地 `apps/e2e/test-results/` 与 `.e2e/` 按本地清理流程处理（`e2e:clean`，默认 dry-run）。
- `verification-artifacts/` 由各轮负责人归档 / 清理；报告写 as-of 与未验，不把一次性日志当长期真源。
- docs 媒体随仓库长期保留，受预算 / 构建 / 脱敏约束。
- 本地 `.e2e/` 清理：`pnpm --filter @walnut/e2e e2e:clean` 默认 dry-run；确认后 `pnpm --filter @walnut/e2e e2e:clean -- --force`（只删非保留项，保留基线三件套与 `stack.json`）。
- `apps/e2e/test-results/.last-run.json` 是 Playwright 的残留标记（可能显示 failed 但 `failedTests` 为空，不代表一次有效 run）；以当轮 `results.json` / `junit.xml` 为准，必要时清掉 `test-results` 后再跑。

## 相关

[测试总览](/content/testing/) ｜ [验证证据地图与复现手册](/content/testing/verification-evidence) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [真机与真实运行时验证](/content/testing/real-device) ｜ [错误码总览](/content/errors/) ｜ [Web toast 证据](/content/errors/evidence-web-toasts) ｜ [v3-only 错误码证据](/content/errors/evidence-v3) ｜ [四端证据缺口](/content/errors/evidence-native) ｜ [流程总览](/content/flows/) ｜ [报告与证据](/content/reports/)
