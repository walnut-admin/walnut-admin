---
docType: testing
owner: testing
---

# 测试总览

> **读这一页能回答**：测试分几层、三套端怎么分、每个场景该跑什么命令、门禁在哪里、证据放哪里。
> **权威边界**：门禁与脚本以 `tooling/scripts/src/ci/prepush.ts`、各包 `package.json` 与 `.github/workflows/` 为准；本页写策略与入口，细节页各自负责。

## 一屏结论

- **三套端，不是四套**：Web（admin，Desktop 共用同一份构建）一套业务测试；miniapp 一套；mobile-app 一套。
- **Desktop 不建业务 E2E**：只保留壳层单测 + 最小 Electron smoke（`test:loopback` / `test:smoke`）。
- **共享底座不是第 4 套端**：server / packages / tooling / `apps/e2e` harness 单测提供底座能力。
- **门禁分层**：pre-push 保证可推送（纯单测 + 静态）；PR CI 保证可合并（含 miniapp 真实编译 runtime）；nightly 负责 Web E2E 与长尾；真机 / 安装版走发版前 checklist。
- **未验 ≠ 通过**：跳过必须可见、可解释；`MINIAPP_E2E_REQUIRE=1` 下任何 skip 都变失败；不把 DevTools / AVD 说成「真机」。

三套端边界与目录归属见 [三套端测试架构与边界](/content/testing/architecture)；每次 push 到底跑什么见 [一推一测试](/content/testing/one-push-one-test)。

## 三套端边界（先记这张表）

| 面                     | 负责什么                                                                                | 不负责什么                                         | 主要资产                                                              |
| ---------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------- |
| S1 Web（Desktop 共用） | admin 单测 / 组件；真实浏览器 E2E；Desktop 壳层单测 + Electron 接线 smoke               | Desktop 不复制 Web 业务 E2E；E2E 里不测纯函数      | `apps/admin`、`apps/e2e`、`apps/desktop`                              |
| S2 miniapp             | 纯逻辑单测；真实 weapp-vite 编译的 headless runtime；DevTools automator；真微信手工验收 | 不用浏览器 E2E；不把 Playwright 套过来             | `apps/miniapp/src`、`apps/miniapp/test`                               |
| S3 mobile              | 单测 / 组件（jsdom）；Maestro 首屏 smoke；Android instrumented；AVD / 真机手工验收      | 不复制 Web 业务 E2E；vitest 的 fetch mock 不算真端 | `apps/mobile-app/src`、`apps/mobile-app/test`、`infra/native/android` |
| 共享底座               | server 单测 / API spec / 集成 / 真实进程 e2e；packages / SDK；tooling；e2e harness 单测 | 不算第 4 套端；不拥有端侧 UI 断言                  | `apps/server`、`packages/*`、`tooling/*`                              |

## 测试金字塔（L0–L4）

```mermaid
flowchart TB
  L4["L4 真机 / 预发：真微信、Android 真机、安装版、预发域名"] --> L3
  L3["L3 E2E：Web Chromium、miniapp DevTools、mobile AVD、Desktop 壳 smoke"] --> L2
  L2["L2 集成 / 运行时：API spec、int spec、server-e2e、miniapp test:runtime"] --> L1
  L1["L1 单元 / 组件：vitest（admin / miniapp / mobile / server / SDK / harness）"] --> L0
  L0["L0 静态 / 契约：lint、types、boundaries、contract、ADR、docs 门禁"]
```

| 层               | 是什么                                                                                  | 入口                                                | 频率                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| L0 静态 / 契约   | lint / types / boundaries / contract / openapi / ADR / docs 门禁                        | `pnpm prepush`、CI `quality` 与 `openapi`           | 每次 push（本地 + PR）                                                                                   |
| L1 单元 / 组件   | vitest：admin / miniapp / mobile / server unit / SDK / utils / e2e harness              | `pnpm test`（turbo）或各包 `test`                   | 每次 push                                                                                                |
| L2 集成 / 运行时 | server `test:security` / `test:integration` / `test:server:e2e`；miniapp `test:runtime` | 见 [集成测试](/content/testing/integration-testing) | PR 跑 security + server-e2e + runtime；全量 integration 走 nightly（本地首跑全绿，GitHub-hosted 未触发） |
| L3 E2E           | Web `apps/e2e`、miniapp `test:weapp`、mobile AVD、Desktop 壳 smoke                      | 见 [E2E 测试](/content/testing/e2e-testing)         | Web nightly；真端走自托管 / 发版前                                                                       |
| L4 真机 / 预发   | 真微信、Android 真机、iOS、真 Electron 安装版、预发域名                                 | 手工 checklist + 脚本 + 截图 / 视频                 | 发版前 / 重要变更后                                                                                      |

## 命令速查

| 要跑什么                                    | 命令                                                                                                |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 全仓单测（turbo，按包）                     | `pnpm test`                                                                                         |
| admin 单测 / 组件                           | `pnpm --filter @walnut/admin test`                                                                  |
| miniapp 纯逻辑单测                          | `pnpm --filter @walnut/miniapp test`                                                                |
| miniapp 真实编译 headless runtime           | `pnpm --filter @walnut/miniapp test:runtime`                                                        |
| miniapp DevTools automator（需 dist + CLI） | `pnpm --filter @walnut/miniapp test:weapp`                                                          |
| miniapp DevTools 严格证据 run               | `MINIAPP_E2E_REQUIRE=1 pnpm --filter @walnut/miniapp test:weapp`                                    |
| mobile 单测 / 组件                          | `pnpm --filter @walnut/mobile-app test`                                                             |
| mobile Maestro 首屏 smoke                   | `pnpm --filter @walnut/mobile-app test:e2e:android`                                                 |
| mobile AVD 真端链路（tracked runner）       | `pnpm --filter @walnut/mobile-app test:e2e:android:flow`（需 AVD / APK / 凭据；不进 CI）            |
| server 单元                                 | `pnpm --filter @walnut/server test`                                                                 |
| server DB-backed 授权矩阵（CI 子集）        | `pnpm -C apps/server test:security`                                                                 |
| server 全量 API / 集成                      | `pnpm -C apps/server test:integration`                                                              |
| server 真实进程 e2e                         | `pnpm -C apps/server test:server:e2e`（另有 `:entry` / `:all` / `:default-deny` / `:admin-native`） |
| Web E2E smoke / 日常四 project              | `pnpm walnut e2e:smoke` / `pnpm walnut e2e:default`                                                 |
| Web E2E 全量                                | `pnpm walnut e2e`                                                                                   |
| 全量本地门禁                                | `pnpm prepush`                                                                                      |

更多命令与参数以各包 `package.json`、`apps/e2e/README.md` 与 `pnpm walnut --list` 为准。

## 门禁触发（速览）

| 触发             | 内容                                                                                                                                                                                  | 细节                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| pre-commit       | lint-staged：oxlint / eslint / oxfmt                                                                                                                                                  | [一推一测试](/content/testing/one-push-one-test)                                  |
| pre-push（本地） | `pnpm prepush`：boundaries / lint / types / turbo test / contract / docs / 安全门禁                                                                                                   | 同上；不跑 E2E / DB 集成                                                          |
| PR CI            | `quality`（affected lint/types/test）、`openapi`、`miniapp-runtime`、`auth-api`（`test:security`，需 secret）、`server-e2e`（需 secret）、`e2e-affected`（非阻塞计划摘要）            | 同上；fork PR 无 secret 时显式 notice 跳过 DB-backed job                          |
| nightly          | Web E2E 矩阵：`smoke` / `risk` / `network` / `pages` / `journey` + `mobile`；全量 `test:integration`（含 PR 未跑的剩余 API / 集成文件；本地首跑 165/165 files，GitHub-hosted 未触发） | [E2E 测试](/content/testing/e2e-testing)                                          |
| release / 发版前 | 质量门禁 + 真机 checklist + 证据索引                                                                                                                                                  | [真机验证](/content/testing/real-device)、[证据与视频](/content/testing/evidence) |

`ci.yml` 只在 `push main` 与 `pull_request` 触发：feature 分支裸 push 只跑本地 pre-push，不跑 CI。

## 新测试放哪（决策树）

1. 纯函数 / 组件 / 路由守卫 → 同目录或同域 `*.test.ts`（miniapp 纯逻辑也在 `src/**/*.test.ts` / `test/node/**`）。
2. miniapp 真实页面 / 握手 / 路由 / 恢复流程 → `apps/miniapp/test/runtime/*.spec.ts`，从 `test/runtime/harness.ts` 取共享 helper。
3. server 端点 / 权限 / 隔离 → `apps/server/apps/api/test/api/<模块>/*.api-spec.ts` 或 `test/integration/`；真实进程链路 → `test/server-e2e/`。
4. 跨端真实浏览器流程 → `apps/e2e/tests/<project>/`；补充 helper 放 `apps/e2e/lib/`。
5. 真端 / 真机 → 按 [真机与真实运行时验证](/content/testing/real-device) 的矩阵落证据；不把模拟器当真实设备。

逐步写法、命名与反 flake 清单见 [如何新增 / 维护测试](/content/testing/how-to-add)。

## 证据与媒体入口

- **CI 诊断**：E2E 只上传 5 样（junit / results.json / 脱敏 backend.log / stack.json / baseline.manifest.json）；trace、截图、HTML 报告留本机。
- **验收 / 文档媒体**：截图、录屏、summary、脱敏日志；规范、命名、脱敏与保留期见 [证据与视频归档](/content/testing/evidence)。
- **公开媒体索引**：[错误码总览](/content/errors/)、[流程总览](/content/flows/)、[四端基线截图图库](/content/monorepo/four-end-screenshot-gallery)、[四端演示视频](/content/monorepo/four-end-video-demos)。
- **错误码行为与 UI 证据**：策略与三套端行为见 [错误码总览](/content/errors/)（`@walnut/error-presentation` 90 码策略表已接入三套端）；影像覆盖与未采集清单见 [影像归档](/content/errors/evidence)：**Web 68/68 个 UI 生产码 docs 内嵌**；Desktop 逐码直采 0、miniapp 真采 6 码、mobile 5 码（UI 各缺 61，as-of `2026-12-22` / `eaf043240`），见 [四端证据缺口](/content/errors/evidence-native)；未验项不写成已通过。

## 当前边界与未验（诚实口径）

- **已进 PR**：各端单测 / 组件（affected）、miniapp `test:runtime`、server `test:security`、五种 `test:server:e2e`（后两者需 `ENV_KEYS`）。
- **只在 nightly / 手工**：Web E2E（含 `mobile` project）；nightly 全量 `test:integration`；miniapp `test:weapp`（需 DevTools）；mobile AVD tracked runner（`test:e2e:android:flow`）；Desktop Electron smoke。
- **已本地首跑（证据在 gitignored `verification-artifacts/`）**：nightly `integration` 全量 165/165 files、1445 passed / 1 skipped、约 18m21s（60min job 余量约 3.2×）；mobile AVD tracked runner 6/6（真 AVD + 3002 APK）。两者都**不等于 GitHub-hosted nightly 已触发**：`e2e.yml` 未在 GitHub 上实跑，首次夜间时长 / artifact 仍待观测。
- **尚未纳入常规门禁**：miniapp DevTools 的 nightly 自托管 job 未落地；`test:weapp` 全量成功路径在当前提交上仍未见新读数（当前只见 strict 负对照）。
- **未验**：真微信客户端、Android 真机、iOS、Windows 安装版的实际发版验证；低版本基础库。
- **文档里的数字**：`--list` / 运行日志才是计数真源；本页不写易腐的用例数。

## 相关

[三套端测试架构与边界](/content/testing/architecture) ｜ [功能测试](/content/testing/functional-testing) ｜ [集成测试](/content/testing/integration-testing) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [一推一测试](/content/testing/one-push-one-test) ｜ [真机与真实运行时验证](/content/testing/real-device) ｜ [证据与视频归档](/content/testing/evidence) ｜ [如何新增 / 维护测试](/content/testing/how-to-add)
