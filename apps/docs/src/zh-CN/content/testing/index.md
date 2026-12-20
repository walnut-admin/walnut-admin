---
docType: testing
owner: testing
---

# 测试总览

> **定位**：测试策略、三套端分工、功能 / 集成 / 一推一测试 / 真机验证与证据的入口。
> **读者**：贡献者、评审、发版者。
> **权威边界**：门禁与脚本以 `tooling/scripts/src/ci/prepush.ts`、各包 `package.json` 与 `.github/workflows/` 为准；本页写策略、现状与缺口。审计输入在 gitignored `verification-artifacts/`（测试基建审计）；D2 基建优化 / D3 测试章节细节**在途**，以现状为准，不把目标写成已落地。

## 结论：三套端，不是四套

- **Web+Desktop**：一套业务测试（`apps/admin` 单测 / 组件 + `apps/e2e` 的 Playwright 真实浏览器 E2E）；Desktop 只留壳层单测 + 最小 Electron smoke，不复制 Web 业务 E2E。
- **miniapp**：一套（单测 / 组件 + 真实 weapp-vite 编译的 headless runtime + 微信开发者工具 automator + 真机手工验收）。
- **mobile-app**：一套（单测 / 组件 + AVD / 真机 AVD E2E + native instrumented + 真机手工验收）。
- **共享底座**：`apps/server`、`packages/*`、`tooling/*`、`apps/e2e` harness 单测——不是第 4 套端，不拥有端侧 UI 断言。

## 测试资产地图（当前）

| 层            | Web+Desktop                                                                                                  | miniapp                                                          | mobile-app                             | 共享底座                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------- |
| 单测 / 组件   | `apps/admin`（vitest + JSdom）                                                                               | `apps/miniapp`（vitest）                                         | `apps/mobile-app`（vitest + jsdom）    | server unit、6 个 SDK、contract / utils / tooling、e2e harness |
| 集成 / 运行时 | `apps/server` API spec / int spec / server-e2e；Web `apps/e2e`（真实 Chromium × stage 后端 × 独立 PG/Redis） | `test:runtime`（真实编译 headless，真实页面 / 组件 + host mock） | mobile AVD runner（adb + WebView CDP） | `test:security`、`test:integration`、`test:server:e2e`         |
| 真端 / 真机   | Electron 壳 `test:loopback` / `test:smoke`；Windows 安装包手工验收                                           | DevTools automator（`test:weapp`）；真微信手工                   | AVD E2E；Android 真机手工              | —                                                              |

> 现状提示：**E2E / 真端层只有 Web 是 tracked、有编排、可复跑的稳定入口**；miniapp 真 DevTools、mobile 真 AVD、desktop 真 Electron 的闭环脚本仍有部分住在 gitignored artifacts（D2 在把它们 tracked 化，先 mobile）。不要把这些说成「三端 E2E 都已入 CI」。

## 测试金字塔与频率

| 层               | 是什么                                                                                                  | 入口 / 命令                                                                                             | 频率                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| L0 静态 / 契约   | lint / types / boundaries / contract / openapi / ADR / docs 门禁                                        | `pnpm prepush`（本地）、CI quality / openapi                                                            | 每次 push（本地 + PR）                                                                      |
| L1 单元 / 组件   | vitest（admin / miniapp / mobile / SDK / utils / server unit / e2e harness）                            | `pnpm test` / `turbo run test`                                                                          | 每次 push                                                                                   |
| L2 集成 / 运行时 | server API spec / int spec / server-e2e；miniapp `test:runtime`（真实编译 headless）                    | `test:security` / `test:integration` / `test:server:e2e` / `pnpm --filter @walnut/miniapp test:runtime` | PR（security / server-e2e 已在）；`test:runtime` 与剩余集成文件入 PR/nightly **是 D2 目标** |
| L3 E2E           | Web `apps/e2e`（真实 Chromium）；miniapp `test:weapp`（automator）；mobile AVD runner；Desktop 壳 smoke | `pnpm walnut e2e:*`、`test:weapp`、mobile `test:e2e:android*`、desktop `test:smoke`                     | 重型链路 nightly / 自托管 / pre-release；Web nightly 已有                                   |
| L4 真机 / 预发   | 真微信、Android 真机、iOS、真 Electron 安装版、预发域名                                                 | 手工 checklist + 脚本 + 截图 / 视频（B3 证据）                                                          | 发版前 / 重要变更后                                                                         |

## 一推一测试（现状 vs 目标）

**定义**：每一次 `git push` 都有对应测试结论——本地 pre-push 保证可推送，PR CI 保证可合并；重链路（全量 E2E / 真端 / 真机）由 nightly 与 release 前 checklist 负责。**跳过 ≠ 通过**，未跑必须写「未验」。

| 触发             | 内容                                                                                            | 现状                                                              | 缺口                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| pre-commit       | lint-staged（oxlint / eslint / oxfmt）                                                          | 已有                                                              | 保持                                                                                |
| pre-push（本地） | `pnpm prepush`：boundaries / lint / types / turbo test / contract / docs / 安全门禁             | 已有；定位是**纯单测 + 静态**，不塞 E2E / DB                      | 文档写清「pre-push 绿 ≠ 全量集成 / E2E 通过」                                       |
| PR CI            | quality（affected lint / types / test）+ openapi + `test:security` + `server-e2e`               | 已有                                                              | **缺**：miniapp `test:runtime`、剩余 API / 集成文件（D2）、nightly `mobile` project |
| PR 非阻塞        | `e2e:affected --json` 计划摘要                                                                  | 脚本已有、未接线                                                  | 可选                                                                                |
| nightly          | E2E matrix `smoke / risk / network / pages / journey`（+ 目标 `mobile`）；真端 runner（如可用） | Web 5 profile 已有；**无 mobile**；`test:weapp` / mobile AVD 未入 | D2：nightly 加 mobile；真端 runner 视能力自托管                                     |
| release          | quality gates + 预发 / 真机 checklist + 证据索引                                                | quality 已有；真机 checklist 未固化                               | D3：见 `real-device`                                                                |
| 真实设备（手工） | 真微信、Android 真机、iOS、Desktop 安装版、预发                                                 | 部分已有证据；部分「未验」                                        | 每端记录设备 / 版本 / APK SHA / 后端 commit / 结果 / 截图                           |

> 注意：`ci.yml` 当前只在 `push main` + `pull_request` 触发；**feature 分支裸 push 不会跑 CI**，只有本地 pre-push。写文档 / 排障时不要把「推了就有 CI」当默认。

## 真机 / 真运行时（口径）

- **Web Chromium** = 真浏览器；**Desktop Electron** = 真壳（Windows 真窗口）。
- **miniapp 微信开发者工具** = 模拟器，**不是真机**；**Android AVD** = 模拟器，**不是真机**；Maestro / automator 不等于真机验收。
- 没有跑过的就写「未验」，不把单测 / API spec / AVD 当作真机证据。
- 真机手工验证、设备矩阵与「未验」边界见 [三端闭环验证手册](/content/monorepo/three-end-closed-loop-verification) 与 [移动端真机验收清单](/content/plans/mobile-app-real-device-acceptance-checklist)。

## 证据与视频归档

| 类别             | 内容                                                                 | 存放 / 上传                                                     |
| ---------------- | -------------------------------------------------------------------- | --------------------------------------------------------------- |
| CI 诊断          | junit、results.json、脱敏 backend.log、stack.json、baseline manifest | GitHub artifact（短期保留）；只传脱敏项，`redact` 失败不传      |
| 本地调试         | trace、失败截图、HTML report、`test-results/`                        | 本机 gitignored；**绝不上传 / 提交**（含请求头 / token）        |
| 验收证据         | 截图 / 录屏 / summary.json / 脱敏日志                                | `verification-artifacts/<date>-roundN/...`（ignored，不随仓库） |
| 文档媒体（公开） | 脱敏 png / mp4 / webm + 索引                                         | `apps/docs/src/public/media/` + 错误码 / 流程页索引             |

- **视频默认关闭**：常规 E2E 不录；evidence run 用开关打开（`E2E_RECORD_VIDEO` / `video:'retain-on-failure'`），避免常规门禁与仓库膨胀。
- 脱敏红线：无 token / 密码 / 手机号 / 邮箱 / 真实 PII / 密钥 / 内部 IP；截图先脱敏再入库。复用 `apps/e2e/lib/redact.ts` 与 `apps/e2e/scripts/redact-log.ts`。
- 命名与索引：见 [错误码总览](/content/errors/) 与 [流程总览](/content/flows/) 的媒体约定；错误码 / 流程影像由 B3 产出并对账 manifest。

## 重复与去重（D2 在途）

审计识别的三处 ROI 最高的重复，都**不需要新 workspace 包**：

1. **miniapp runtime harness**：9 个 spec 各自 `buildTestArtifact`（多次编译）+ 局部 helper（`success` / `waitFor` / `bodyOf` / RSA 辅助）→ 抽 `test/runtime/harness.ts`，build once + 导出 helper。
2. **mobile test-support**：14 个测试文件里有重复 helper（`makeAccessToken` / `fakeClient` / `createFlushStore` / `flushPromises`）→ 扩 `test-utils.ts` 为共享 test-support。
3. **e2e ↔ server 签名测试向量**：`apps/e2e/lib/protocol/sign.ts` 与 server helper 有共享行 → 只抽纯签名 / PoP 测试向量，**不合并传输层**（fetch vs supertest）。

**不做**：不建通用 shared test-kit 大包；不把 9 个 spec 的断言合并 / 削弱；不把 AVD / DevTools 脚本塞进纯单测进程。D2 完成后这里更新为「已完成」并给命令。

## 如何新增 / 维护测试

1. **按被测对象选层**：纯函数 / 组件 → 同目录 `__tests__/`；接口 → `apps/server/apps/api/test/api/<模块>/`（跨切面 `platform/`）；领域协作 → `test/integration/<领域>/`；整个 server 结构 → `test/architecture/`；跨端真实链路 → `apps/e2e/tests/`。
2. **不复制已下沉逻辑**：SDK / request / error-presentation 的行为在各自包里测；端只测 adapter 与 UI 落点。
3. **新增测试先查门禁位置**：进入 pre-push 的只在 `tooling/scripts/src/ci/prepush.ts` 改；进入 CI 的改 `.github/workflows/ci.yml`，两边对账由 `gate-wiring` 测试守护。
4. **证据与报告分开**：读数写 `reports/`（as-of + 未验）；过程日志留 gitignored。
5. 错误码 / 流程相关测试与证据：见 [错误码总览](/content/errors/)、[流程总览](/content/flows/)；错误表现策略包在 `packages/business/error-presentation`（三端接线 B2 在途）。

## 未验 / 边界

- **miniapp / mobile 的真机验收**、低版本基础库、iOS：未验或待补（见各自路线图与验收清单）。
- **v3 / pre-auth / 响应签 v3 的真运行端全链路 E2E**：以最终 E2E 报告与 [V3 / pre-auth 验证快照](/content/reports/round12-v3-validation) 为准；默认开关 `off`。
- **`test:runtime`、剩余集成文件、mobile nightly、`test:weapp` 真 DevTools** 尚未成为 PR / nightly 的常规门禁（D2 目标）。
- 本页是**现状 + 目标分栏**；D3 会补 `strategy` / `surfaces` / `gates` / `real-device` / `evidence` / `troubleshooting` / `adding` 等子页；当前过渡入口见下方。

## 过渡入口（旧页仍可达，待 A3 / D3 迁并）

| 主题             | 现行入口                                                                    |
| ---------------- | --------------------------------------------------------------------------- |
| 后端测试与夹具   | [测试与夹具](/content/backend/testing)                                      |
| 认证故障排查     | [测试与故障排查](/content/backend/permissions/testing-troubleshooting)      |
| 三端闭环手工验证 | [三端闭环验证手册](/content/monorepo/three-end-closed-loop-verification)    |
| 四端截图证据     | [四端基线截图与关键节点图库](/content/monorepo/four-end-screenshot-gallery) |
| 四端演示视频     | [四端演示视频](/content/monorepo/four-end-video-demos)                      |
| 错误码 / 流程    | [错误码总览](/content/errors/) ｜ [流程总览](/content/flows/)               |

## 相关

[流程总览](/content/flows/) ｜ [错误码总览](/content/errors/) ｜ [SDK 消费矩阵](/content/shared/sdk-consumption) ｜ [文档怎么更新](/content/start/contributing) ｜ [报告与证据](/content/reports/)
