---
docType: testing
owner: testing
---

# 验证证据地图与复现手册

> **定位**：四端（Web / Desktop / 小程序 / Mobile）验证证据的总入口——某个错误码、策略、Guard 分支的证据在哪、怎么重放、还缺什么。
> **快照口径**：覆盖数字与矩阵是 commit `eaf043240` 的审计快照 + 随后把 38 个孤儿媒体补进文档后的读数（完整报告在本机 `verification-artifacts/round16/evidence-audit/report.md`，机器矩阵随文档站发布在 `/media/round16/evidence/`）。代码与测试持续变化，引用覆盖数字时写清 as-of commit。
> **边界**：`@walnut/error-presentation`、contract、server、E2E 与 HTML 报告是行为真源；本页与证据矩阵只说明「有什么证据 / 缺什么」，不替代被测代码。**没采到 ≠ 通过**，缺口如实列在 [四端缺口](/content/errors/evidence-native)。

## 一、证据怎么算数

| 级别             | 形式                                       | 算数方式                                                          | 例子 / 位置                                                                                                                            |
| ---------------- | ------------------------------------------ | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 真实 UI 证据     | 真实运行端截图 / 录屏                      | 首选；标 `source: real`、端、as-of commit                         | `/media/round13/**`、[四端截图图库](/content/monorepo/four-end-screenshot-gallery)、[四端视频](/content/monorepo/four-end-video-demos) |
| 网络 / 探针证据  | `capture-log` / `network` JSON / API probe | UI 不可见、silent、协议错误必须有；链接到真实请求/响应码          | `/media/round13/web-desktop/captures/**`、[错误码影像](/content/errors/evidence)                                                       |
| 受控渲染 / 注入  | `page-render` / `injected-response`        | 只证明 UI 呈现与路由动作；必须显式标 `injected`，不得写成真实触发 | [Web toast 全量](/content/errors/evidence-web-toasts) 的说明列                                                                         |
| 单测 / API / E2E | vitest / real server e2e / Playwright      | 证明逻辑与分支；不替代「用户看到什么」的 UI 证据                  | `apps/server`、`apps/e2e`、[测试总览](/content/testing/)                                                                               |
| 不产生 / 不适用  | `drill-only` / `reserved` / `success`      | 写清原因与替代证据；**不伪造 UI**                                 | [错误码总览](/content/errors/)                                                                                                         |

三条硬规矩：

1. **端要拆开写**：Web 与 Desktop 共用 admin 构建，但 Desktop 的「共享构建推断」不是 Desktop 直采；四端各自一行，不能合并成「三端」糊过去。
2. **来源不升格**：`injected-response`、`page-render`、`real-tampered` 必须保留原标签；只有真实运行端步骤才能叫 `real`。
3. **证据带 as-of**：每条证据记录 commit、端、账号/策略前置、脱敏说明；跨 commit 的旧证据只能作为历史参考，不能标成当前 HEAD 已验证。

## 二、四端覆盖速览（as-of `eaf043240`，补链后）

| 面             | 实测读数                                                                                                                                                                                                                        | 证据 / 缺口入口                                                                                                                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 错误码账本     | 90 码 = 1 success + 78 production + 10 drill-only + 1 reserved（`40129`）；109 overrides（web 8 / miniapp 51 / mobile 50）；locked 10                                                                                           | [错误码总览](/content/errors/)、`/media/round16/evidence/error-code-matrix.tsv`                                                                                                                                                        |
| Web 错误码     | UI 可见生产码 68：docs 内嵌 68/68；内嵌证据码 72（65 docs-screenshot + 6 screenshot+network + 1 legacy 40011，含 40117 / 40119 / 40125 的非默认 UI 图）；仅索引 0；另有 5 个仅网络证据（40101 / 40112 / 40113 / 40120 / 40126） | [Web toast 全量](/content/errors/evidence-web-toasts)、[v3 证据](/content/errors/evidence-v3)、[影像归档](/content/errors/evidence)                                                                                                    |
| Desktop 错误码 | 逐码直采 **0**；共享构建 docs 72（含 Web 的 68 个 UI 生产码，shared-build 推断）+ 仅网络 5；仅索引 0；直采仅有桌面流程/安装版基线                                                                                               | [四端缺口](/content/errors/evidence-native)、[截图图库](/content/monorepo/four-end-screenshot-gallery)                                                                                                                                 |
| 小程序错误码   | 真采 6 码（5 个 UI 码 + `40119` 变体）；UI 可见码缺 **61**                                                                                                                                                                      | [四端缺口](/content/errors/evidence-native)、`/media/round16/evidence/error-code-matrix.tsv`                                                                                                                                           |
| Mobile 错误码  | 真采 5 码；UI 可见码缺 **61**；`40119` step-up 无真实入口                                                                                                                                                                       | [四端缺口](/content/errors/evidence-native)、`/media/round16/evidence/error-code-matrix.tsv`                                                                                                                                           |
| 策略目录       | catalog `1.5.0` / 37 descriptors / 预期 44 行（36 + 8 个 `auth.client-policy` 对）；5 个页签                                                                                                                                    | `/media/round16/evidence/policy-matrix.json`、[五页签录屏](/media/round16/policy-center/policy-center-walkthrough.mp4)、[截图](/media/round16/policy-center/01-catalog-overview.png) 与 `apps/docs/src/public/media/round16/README.md` |
| Guard          | 34 个 guard 文件；枚举 120 个关键分支：59 有 docs 视觉、**55 无 docs 视觉**；`sensitive-target` 仅单测                                                                                                                          | `/media/round16/evidence/guard-matrix.json`                                                                                                                                                                                            |
| 录屏           | [四端视频](/content/monorepo/four-end-video-demos) 的 3 条基线 + Policy Center 策略中心 5 页签录屏；其余 15 条计划见 `/media/round16/evidence/video-plan.json`                                                                  | [Policy Center 录屏](/media/round16/policy-center/policy-center-walkthrough.mp4)、[四端视频](/content/monorepo/four-end-video-demos)                                                                                                   |

口径细节：

- 媒体索引 `/media/round13/index.json` 是采集时点（commit `ee441cac1`）的快照；不要把它当当前 HEAD 的复测。`40129` 在索引里记为 production，以 contract / `error-presentation` 的 reserved 为准。
- 审计时点（`eaf043240`）有 38 个媒体文件未被 docs 引用（Web 仅 41 个 UI 码内嵌）；补链后为 72 个文件 / 68 个 UI 码内嵌，仅索引清零，见 [Web toast 全量](/content/errors/evidence-web-toasts) 与 [v3 证据](/content/errors/evidence-v3)。
- 策略目录的 37 descriptors / 44 行是运行时 registry 的实测；W4/W5/D4/D5 截图是 1.3.0 时点的 43 行/36 descriptors，只作为交互参考。
- Guard 的「有 docs 视觉」不等于每个分支都有直采：判断以 `guard-matrix.json` 的 `branches[].docs / gap / evidence` 为准。

## 三、证据入口

- **错误码**：[总览](/content/errors/) ｜ [影像归档](/content/errors/evidence) ｜ [Web toast 全量](/content/errors/evidence-web-toasts) ｜ [v3 自愈与失败面](/content/errors/evidence-v3) ｜ [四端缺口](/content/errors/evidence-native)
- **策略 / Guard 矩阵**：`/media/round16/evidence/policy-matrix.json`（每族 `mappedGuards` / `mappedErrors` / `evidence` / `gap`）、`/media/round16/evidence/guard-matrix.json`（每分支 `cond` / `result` / `code` / `evidence` / `docs` / `gap`）
- **截图与录屏**：[四端截图图库](/content/monorepo/four-end-screenshot-gallery) ｜ [四端视频](/content/monorepo/four-end-video-demos) ｜ [证据与视频归档](/content/testing/evidence) ｜ [Policy Center 录屏](/media/round16/policy-center/policy-center-walkthrough.mp4)
- **视频计划**：`/media/round16/evidence/video-plan.json`（15 条候选、前置、步骤、脱敏、harness 位置）
- **审计底稿**（本机、gitignored）：`verification-artifacts/round16/evidence-audit/{report.md,coverage.json,tools/}`、`verification-artifacts/round16/contract-audit/`、`verification-artifacts/round16/backlog-audit/`

## 四、复现前置（四端共用）

```bash
pnpm setup-env                                  # 解密 env-local（需要 .env.keys）
pnpm build                                      # workspace 包 dist（nightly 已含 sign/crypto SDK）
pnpm walnut build:stage                         # admin → dist-staging
pnpm --filter @walnut/server build:stage        # server → dist-stage
pnpm walnut e2e:stack:status                    # PG 5433 / Redis 6380 / 基线 / 端口
pnpm walnut e2e:stack:up                        # 未起时启动 WSL 数据栈
pnpm --filter @walnut/e2e exec playwright install chromium
pnpm walnut lint:evidence                       # 证据覆盖门禁（矩阵 / media 死链与孤儿 / 策略键 / Guard）
pnpm walnut lint:encoding                       # 文本编码完整性（tracked ∪ untracked）
```

- 账号来自 `apps/e2e/.auth/credentials.json`（由 `stack-setup` 写入，含 root 账号 + TOTP secret）；**不要**提交该文件，不要用个人账号。
- Playwright 媒体采集：`E2E_MEDIA_CAPTURE=1 node apps/e2e/scripts/run.ts --project=media tests/media/<spec>`（default profile，会拿全局 E2E 锁并还原基线）。
- 失败后先看 `verification-artifacts/<run>/e2e/logs/` 与 `stack.json`；诊断 artifact 只允许 junit / results.json / 脱敏 backend.log / stack.json / baseline.manifest.json，trace / 截图 / HTML 报告不上传。
- 脱敏：不出现 token、密码、TOTP 数字、一次性 ticket、完整 deviceId、真实邮箱/手机号；登录页的公开演示凭据浮层在截图/视频中必须遮盖；手机测试占位号仅在公开测试数据中允许且要说明。

## 五、按端复现与已知边界

### Web（含 admin 全页面）

- 基准：`pnpm walnut e2e:smoke` / `e2e:default`；全量 `pnpm walnut e2e`（约 20 分钟，默认栈）。
- 策略中心：`apps/e2e/tests/media/round16-policy-center.spec.ts`；运行方式与逐文件说明见 `apps/docs/src/public/media/round16/README.md`；录屏 [policy-center-walkthrough.mp4](/media/round16/policy-center/policy-center-walkthrough.mp4)、[poster](/media/round16/policy-center/policy-center-walkthrough-poster.png)、[01 目录总览](/media/round16/policy-center/01-catalog-overview.png)。
- 错误码截图/网络：`apps/e2e/tests/media/round13-media*.spec.ts`、`round14-media-v3.spec.ts`；探针 `apps/e2e/scripts/round14-v3/probe-v3-errors.ts`；v3 失败/自愈网络证据在 `/media/round13/web-desktop/captures/v3-*.json`。
- 已有证据：Web 68 个 UI 生产码全部有索引证据并已嵌入 docs；`injected-response` 场景在原表逐项标注。
- 边界：浏览器只实测 Chromium；Firefox / WebKit / axe / 4K 缩放未验。

### Desktop（Electron 安装版）

- 与 Web 共用 `apps/admin` 构建；只保留 Electron 薄层单测与 smoke（`test:loopback` / `test:smoke`）。
- 直采现状：逐码直采 0；只有共享流程（`desktop-shell-home/data`）与安装版 D1–D5 截图/视频（as-of 采集 commit 见索引）；安装包基线不代表当前 HEAD。
- 复现路径：构建/安装 Electron 安装版 → loopback 承载 admin dist + `/api` `/socket` 反代；真实窗口录屏用 ffmpeg gdigrab（工具在 `verification-artifacts/2026-12-19-round5/video/tools/package/ffmpeg.exe`；无 ffprobe）。参考 [四端视频](/content/monorepo/four-end-video-demos)。
- 缺口：Desktop 逐码证据、当前构建的一键登录/loopback/原生确认录屏；见 [四端缺口](/content/errors/evidence-native) 与 `video-plan.json` 的 V-03。

### 小程序（微信开发者工具）

- 真实编译/运行：`pnpm --filter @walnut/miniapp test:runtime`；DevTools automator：`pnpm --filter @walnut/miniapp test:weapp`（需要已启动 DevTools + 9421 ws，非真机）。
- 采集脚本：`apps/e2e/scripts/round13-media/capture-miniapp.ts`、`capture-miniapp-expansion.ts`（需 DevTools automator 连接本仓构建与 3001 后端；截图写入 raw 目录，`curate-media.ts` 策展）。
- 边界：DevTools 无直接录屏 API；需 ffmpeg 窗口区域录制或截图序列；目前真采 6 码（含 `40119` 变体）、UI 码缺 61；v3-only 真端回归未验（见 `video-plan.json` V-13）。

### Mobile（Android AVD）

- 环境：AVD `walnut-pixel` + `adb`（SDK 在 `C:\Users\tron\AppData\Local\walnut-android\sdk`）；APK 在 `infra/native/android/app/build/outputs/apk/debug/app-debug.apk`；需 3001 后端与 `.auth/credentials.json`。
- 采集脚本：`apps/e2e/scripts/round13-media/capture-mobile.ts`、`capture-mobile-expansion.ts`（WebView CDP 9222 + adb input + `adb shell screenrecord`）；真机链路 smoke：`pnpm --filter @walnut/mobile-app test:e2e:android` / `...:flow`。
- 边界：AVD/APK 非真机；目前真采 5 码、UI 码缺 61；v3-only 真端回归未验（V-14）；`40119` step-up 在 mobile 当前无真实入口（不伪造）。

## 六、策略与 Guard 证据怎么读

- **策略**：`policy-matrix.json` 每行有 `key / group / boundaryClass / editable / mappedGuards / mappedErrors / evidence / gap`。`evidence.docsScreenshotCatalog` / `docsScreenshotModes` / `docsVideo` / `docsDedicatedPage` 为 `null` 即缺 docs 证据；`auth.response-sign.runtime` 等新族先按缺口处理。
- **Guard**：`guard-matrix.json` 的 `rows` 覆盖 `libs/guards` 的 19 个 guard；`extraGuards` 覆盖其余 15 个。每个 `branches[]` 有 `cond / result / code / evidence / docs / gap`；`gap=true` 表示只有单测/API 或完全无 docs 视觉。
- **策略中心证据**：[Policy Center 五页签录屏](/media/round16/policy-center/policy-center-walkthrough.mp4) + [10 张截图](/media/round16/policy-center/01-catalog-overview.png)（真实 admin UI；只读/取消/无副作用；脱敏；逐文件说明在 `apps/docs/src/public/media/round16/README.md`）。`revisions / rollback / simulate / editor / client-policy` 的逐页证据与 `auth.response-sign.runtime` 的视觉留作下一批 V-01 扩展/V-02 等。
- **优先缺口**（按 `video-plan.json` 的 P0/P1，不再重复抄全表）：V-02 v3 自愈与失败面、V-03 Desktop 当前构建、V-04 CAP 真交互、V-06 `sensitive-target`、V-07 多标签终态、V-08 MFA 首绑、V-09 登录入口能力开关、V-13 小程序 v3 真端、V-14 Mobile v3 真端。

## 七、新增一条证据（后续迭代照此办理）

1. **命名与位置**：`apps/docs/src/public/media/round16/<topic>/<NN>-<slug>.png|mp4`；原始日志/脚本放 `verification-artifacts/<date>-roundN/`。视频 H.264/yuv420p/faststart，优先 ≤15MB。
2. **采集脚本**：新增/复用 `apps/e2e/tests/media/round16-*.spec.ts` 或 `apps/e2e/scripts/round13-media/capture-*.ts`；脚本必须能从干净基线重复运行，写清命令、前置、账号、策略恢复。
3. **记录字段**（写入对应 evidence 页或 README）：证据编号、关联 error code / policy key / guard 分支 / 流程、端、as-of commit、来源 `real|injected-response|page-render|real-tampered`、前置数据与策略改动（必须恢复）、步骤、期望 vs 实际、证据文件、脱敏说明、复现命令。
4. **落文档**：错误码进 `errors/evidence*.md`；策略/Guard 更新矩阵与对应 chapter；复杂流程录屏进 `monorepo/four-end-video-demos.md` 与本节录屏入口；新页面登记 sidebar（`.vitepress/config/zh.ts`）与会话入口。
5. **更新矩阵**：重新跑证据审计（本机 tools 在 `verification-artifacts/round16/evidence-audit/tools/`），更新 `/media/round16/evidence/{error-code-matrix.tsv,policy-matrix.json,guard-matrix.json,video-plan.json}` 与本页 as-of commit；新增错误码 / policy descriptor / guard 文件必须先补缺口标注再算完成。
6. **复核**：`pnpm walnut lint:evidence`、`pnpm -C apps/docs build`（死链）、`lint:doc-norm`、`lint:docs-refs`、`lint:encoding`、`format:check`；截图/视频抽帧检查无敏感信息。

`lint:evidence` 的联动规则：新增错误码时，`errors/matrix.md` 与 `/media/round16/evidence/error-code-matrix.tsv` 必须同步，且 Web 可见生产码要有 docs 直接引用、真实存在的 `/media/round13/` 证据；新增策略族时更新 `policy-matrix.json`；`apps/server/libs/guards` 新增 guard 文件时登记 `guard-matrix.json`；否则门禁会指出缺码 / 缺证据 / 孤儿媒体 / 策略漂移。新增媒体不得只落盘不引用；`/media/round13/`、`/media/round16/` 的媒体要么被 docs 直接引用，要么进入明确的元数据 allowlist。

> 缺口不是耻辱，假绿才是。当前最需要补的是 native 逐码证据、Desktop 直采、策略中心回滚/仿真/编辑页与 Guard 真实触发；在补齐前，任何「四端全量已验证」的说法都不成立。
