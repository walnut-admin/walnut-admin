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
- **门禁分层**：pre-push 保证可推送（纯单测 + 静态）；PR CI 保证可合并（含 miniapp 真实编译 runtime）；需要真实后端 / 测试数据库 / 浏览器 / 独立进程的集成与 E2E 套件在**本地按需**运行（GitHub Actions 不跑重链路）；真机 / 安装版走发版前 checklist。
- **性能观测不是门禁**：页面结果用 Lighthouse 本地基线，构建 / 首屏原因用 Perf Kit；同环境、多次中位数，当前不阻塞 CI，见 [性能测试（Lighthouse / Perf Kit）](/content/testing/performance-testing)。
- **异步泄漏体检不是门禁**：server 可用 `test:leaks` 在本地按需排查；含已知假阳性、退出码不保证非零，普通 `test` 与 CI 不开启，详见下文「异步泄漏体检（可选，仅 server）」。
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

| 层               | 是什么                                                                                  | 入口                                                | 频率                                                                         |
| ---------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------- |
| L0 静态 / 契约   | lint / types / boundaries / contract / openapi / ADR / docs 门禁                        | `pnpm prepush`、CI `quality` 与 `openapi`           | 每次 push（本地 + PR）                                                       |
| L1 单元 / 组件   | vitest：admin / miniapp / mobile / server unit / SDK / utils / e2e harness              | `pnpm test`（turbo）或各包 `test`                   | 每次 push                                                                    |
| L2 集成 / 运行时 | server `test:security` / `test:integration` / `test:server:e2e`；miniapp `test:runtime` | 见 [集成测试](/content/testing/integration-testing) | miniapp runtime 进 PR；server DB-backed 三套本地按需运行（不进 GitHub CI）； |
| L3 E2E           | Web `apps/e2e`、miniapp `test:weapp`、mobile AVD、Desktop 壳 smoke                      | 见 [E2E 测试](/content/testing/e2e-testing)         | 本地按需；真端走自托管 / 发版前                                              |
| L4 真机 / 预发   | 真微信、Android 真机、iOS、真 Electron 安装版、预发域名                                 | 手工 checklist + 脚本 + 截图 / 视频                 | 发版前 / 重要变更后                                                          |

## 命令速查

| 要跑什么                                          | 命令                                                                                                |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 全仓单测（turbo，按包）                           | `pnpm test`                                                                                         |
| admin 单测 / 组件                                 | `pnpm --filter @walnut/admin test`                                                                  |
| miniapp 纯逻辑单测                                | `pnpm --filter @walnut/miniapp test`                                                                |
| miniapp 真实编译 headless runtime                 | `pnpm --filter @walnut/miniapp test:runtime`                                                        |
| miniapp DevTools automator（需 dist + CLI）       | `pnpm --filter @walnut/miniapp test:weapp`                                                          |
| miniapp DevTools 严格证据 run                     | `MINIAPP_E2E_REQUIRE=1 pnpm --filter @walnut/miniapp test:weapp`                                    |
| mobile 单测 / 组件                                | `pnpm --filter @walnut/mobile-app test`                                                             |
| mobile Maestro 首屏 smoke                         | `pnpm --filter @walnut/mobile-app test:e2e:android`                                                 |
| mobile AVD 真端链路（tracked runner）             | `pnpm --filter @walnut/mobile-app test:e2e:android:flow`（需 AVD / APK / 凭据；不进 CI）            |
| server 单元                                       | `pnpm --filter @walnut/server test`                                                                 |
| server 异步泄漏体检（可选，本地、较慢）           | `pnpm --filter @walnut/server test:leaks`                                                           |
| server DB-backed 授权安全子集（原 PR `auth-api`） | `pnpm -C apps/server test:security`                                                                 |
| server 全量 API / 集成                            | `pnpm -C apps/server test:integration`                                                              |
| server 真实进程 e2e                               | `pnpm -C apps/server test:server:e2e`（另有 `:entry` / `:all` / `:default-deny` / `:admin-native`） |
| Web E2E smoke / 日常四 project                    | `pnpm walnut e2e:smoke` / `pnpm walnut e2e:default`                                                 |
| Web E2E 全量                                      | `pnpm walnut e2e`                                                                                   |
| 全量本地门禁                                      | `pnpm prepush`                                                                                      |

更多命令与参数以各包 `package.json`、`apps/e2e/README.md` 与 `pnpm walnut --list` 为准。

> admin 的 vitest 分三个 project：`node`（`environment: 'node'`，只收显式清单里的无 DOM 用例）、`unit`（jsdom，收集 `src/**/*.test.ts` / `*.spec.ts` 并排除 `NODE_TEST_FILES` 与 `BROWSER_TEST_FILES`，是新增测试的默认落点）、`browser`（独立 Vitest Browser Mode project，Playwright + headless Chromium，只收显式清单）。browser 清单当前覆盖 `PolicyCatalogGroups` 的真实布局 / 横向滚动 / 折叠交互、`CodeBlock` 的 UnoCSS 粘性表头、`StatusDot` 的 scoped 动画与 UnoCSS 样式；三个 project 的清单与排除规则以 `apps/admin/vitest.config.ts` 为准，准入判据与扩展步骤见 [如何新增 / 维护测试](/content/testing/how-to-add)。本地首次运行前执行 `pnpm --filter @walnut/admin exec playwright install chromium`（只需 headless 时可加 `--only-shell`，headed 调试仍需完整 Chromium）。
>
> CI 的 `quality` job 先由 `tooling/scripts/src/ci/ci-test-plan.ts` 读取 Turbo 当次 test 受影响计划，**仅当计划包含 `@walnut/admin#test` 时**才恢复/安装浏览器：`playwright install --with-deps --only-shell chromium`。browser project 是 `headless: true` 且未指定 channel，Playwright 使用 `chromium_headless_shell`；缓存 key 带 `headless-shell`，不复用旧的完整 Chromium 缓存。新增启用 browser project 的包必须登记到 `BROWSER_TEST_TASK_IDS`（守卫测试会拦）。
>
> `release.yml` 的 `verify`（Quality gates）跑全量 `pnpm test`，因此**无条件**在测试前调用共享 composite action `.github/actions/install-playwright-headless-shell`（与 `ci.yml` 同源：版本解析 + headless-shell 缓存 + `--only-shell` 安装）。守卫测试会扫描所有运行 admin / Browser Mode 测试的 workflow，缺安装即红；改缓存 key 或安装命令时只需改 action 并同步测试。

## 异步泄漏体检（可选，仅 server）

Vitest 的 `--detectAsyncLeaks` 能报出测试遗留的未收尾异步资源，只作**本地排查工具**，不改变普通测试与 CI：

```bash
pnpm --filter @walnut/server test:leaks
```

该脚本定义在 `apps/server/package.json`（以该文件为准；底层为 `vitest run --config ./apps/api/vitest.config.ts --detectAsyncLeaks`），只覆盖 server 单测配置，不覆盖集成 / server-e2e 等其他配置，其他包也没有对应入口。**Browser Mode 不支持该选项**：传入 `--detectAsyncLeaks` 会被 Vitest 警告并忽略，admin 的 `browser` project 不受影响。

- **可选、明显更慢**：检测逐异步资源记录调用栈，耗时明显高于普通单测；按需在本地运行。普通 `pnpm test` / CI 不开启检测；只有带 `--detectAsyncLeaks` 时才挂载预加载 setup（`apps/server/apps/api/test/setup/async-leaks.preload.ts`），把第三方依赖在模块加载期产生的常驻资源提前求值，避免归因到测试文件，不检测时没有额外加载开销。
- **观测口径**：清理前后各一次运行、去重后的泄漏数约 81 → 2–4 条（as-of `2026-12-30`，本机单次观测；不是阈值，数量随 worker 分配、文件顺序与运行环境浮动，以当次输出为准）。清理同时补齐了测试侧与 timeout helper 的 Promise 收尾（行为不变）；用例自己创建的定时器 / 流 / 未完成 Promise 应在用例内收尾，不靠预加载或放宽容错。
- **剩余为已知假阳性**：一类是 Nest 路由的 `nest-route`（`@nestjs/core` 为请求作用域处理器创建 `AsyncResource`，不显式 destroy）；另一类是 Node 同步 HKDF / 密钥生成（`hkdfSync`、`generateKeyPairSync`）只触发 async_hooks init 而不触发 destroy 的记录。二者不是用例泄漏。
- **为何暂不作 CI 门禁**：有泄漏时只打印汇总（`Leaks N leaks`），进程退出码仍可能为 0，靠退出码会假绿；已知假阳性也缺少稳定 allowlist。后续若要进 CI，需 allowlist + 能按泄漏数给出非零退出的 reporter，并在多轮读数稳定后接入。

## Agent 快反馈

- **迭代跑相关测试**：按 `--filter` 选包或直接给测试文件；`--last-failed` 只用于重试已知失败，不能当作新一轮改动的选测依据，选不准或没有选中就退回全量。
- **短输出是自动的**：Vitest 5 检测到 agent 环境时会自动改用 `minimal` 短 reporter，别显式设 `reporters` / `--reporter` 把它覆盖掉；Oxlint 需要短格式时用 `--format=agent`（`pnpm walnut lint:oxlint --format=agent`）。
- **收尾与退出码**：完成前跑 `pnpm check`（本地完整检查），推送前跑 `pnpm prepush`。失败一律非零退出；仓库门禁退出码 3 = 未验证（本机环境缺失、该步没跑），不算通过。

## 门禁触发（速览）

| 触发                       | 内容                                                                                                                                                                                                | 细节                                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| pre-commit                 | lint-staged：oxlint / eslint / oxfmt                                                                                                                                                                | [一推一测试](/content/testing/one-push-one-test)                                                                |
| pre-push（本地）           | `pnpm prepush`：boundaries / lint / types / turbo test / contract / docs / 安全门禁                                                                                                                 | 同上；不跑 E2E / DB 集成                                                                                        |
| PR CI                      | `quality`（affected lint/types/test）、`openapi`、`miniapp-runtime`、`build`、`e2e-affected`（非阻塞计划摘要）；**不含** DB-backed 集成与全链路 E2E                                                 | 同上；`openapi` / `quality` / `miniapp-runtime` 无 secret 依赖，`build` 的 admin 段无 secret 时显式 notice 跳过 |
| 本地按需（不进 GitHub CI） | `pnpm -C apps/server test:security` / `test:integration` / `test:server:e2e*`；`pnpm walnut e2e --project=<profile>`（Web E2E 矩阵：`smoke` / `risk` / `network` / `pages` / `journey` + `mobile`） | [E2E 与全量集成测试（本地运行）](/content/infrastructure/ci/e2e)                                                |
| release / 发版前           | 质量门禁 + 真机 checklist + 证据索引                                                                                                                                                                | [真机验证](/content/testing/real-device)、[证据与视频](/content/testing/evidence)                               |

`ci.yml` 只在 `push main` 与 `pull_request` 触发：feature 分支裸 push 只跑本地 pre-push，不跑 CI。

## 新测试放哪（决策树）

1. 纯函数 / 组件 / 路由守卫 → 同目录或同域 `*.test.ts`（miniapp 纯逻辑也在 `src/**/*.test.ts` / `test/node/**`）。admin 新测试默认进 `unit`（jsdom）；确认不依赖 DOM / Web Storage / IndexedDB / WebCrypto 后可迁入 `node` 清单，真实布局或样式计算才进 `browser` 清单。
2. miniapp 真实页面 / 握手 / 路由 / 恢复流程 → `apps/miniapp/test/runtime/*.spec.ts`，从 `test/runtime/harness.ts` 取共享 helper。
3. server 端点 / 权限 / 隔离 → `apps/server/apps/api/test/api/<模块>/*.api-spec.ts` 或 `test/integration/`；真实进程链路 → `test/server-e2e/`。
4. 跨端真实浏览器流程 → `apps/e2e/tests/<project>/`；补充 helper 放 `apps/e2e/lib/`。
5. 真端 / 真机 → 按 [真机与真实运行时验证](/content/testing/real-device) 的矩阵落证据；不把模拟器当真实设备。

逐步写法、命名与反 flake 清单见 [如何新增 / 维护测试](/content/testing/how-to-add)。

## 证据与媒体入口

- **诊断文件**：E2E / 集成的 junit / results.json / 脱敏 backend.log / stack.json / baseline.manifest.json 只留本机；GitHub Actions 不再上传 E2E artifact，trace、截图、HTML 报告留本机。
- **验收 / 文档媒体**：截图、录屏、summary、脱敏日志；规范、命名、脱敏与保留期见 [证据与视频归档](/content/testing/evidence)。
- **公开媒体索引**：[错误码总览](/content/errors/)、[流程总览](/content/flows/)、[四端基线截图图库](/content/monorepo/four-end-screenshot-gallery)、[四端演示视频](/content/monorepo/four-end-video-demos)。
- **错误码行为与 UI 证据**：策略与三套端行为见 [错误码总览](/content/errors/)（`@walnut/error-presentation` 全量错误码策略表已接入三套端）；影像覆盖与未采集清单见 [影像归档](/content/errors/evidence)：**Web 66/66 个 UI 生产码 docs 内嵌**；Desktop 逐码直采 0、miniapp 真采 6 码、mobile 5 码（UI 各缺 59，as-of `2026-12-27`），见 [四端证据缺口](/content/errors/evidence-native)；未验项不写成已通过。

## 当前边界与未验（诚实口径）

- **已进 PR**：各端单测 / 组件（affected）、miniapp `test:runtime`、OpenAPI / 契约与构建（受 secret 保护的 admin 段除外）。
- **只在本地按需 / 手工**：server `test:security`、`test:integration`、`test:server:e2e*`；Web E2E（含 `mobile` project）；miniapp `test:weapp`（需 DevTools）；mobile AVD tracked runner（`test:e2e:android:flow`）；Desktop Electron smoke。
- **性能观测（本地按需）**：Lighthouse 本地 `/auth` 移动档与 Perf Kit 生产 field 各一次观测，口径、读数与限制见 [性能测试（Lighthouse / Perf Kit）](/content/testing/performance-testing)；未固化为仓库命令，未进入 CI。
- **异步泄漏体检（本地按需）**：仅 server 的 `test:leaks`，不属普通 `test` / CI；观测口径、已知假阳性与门禁取舍见「异步泄漏体检（可选，仅 server）」。
- **本地读数（证据在 gitignored `verification-artifacts/` 与 PR 说明）**：`test:security` 固定清单 132/132 files、1210 passed，约 14m52s；全量 `test:integration` 166/166 files、1420 passed / 1 skipped，约 19m31s；mobile AVD tracked runner 6/6（真 AVD + 3002 APK）。DB-backed 套件在本地完整跑通，合并前按改动面补跑并在 PR 说明附命令与结果。
- **尚未纳入常规门禁**：`test:weapp` 全量成功路径在当前提交上仍未见新读数（当前只见 strict 负对照）；miniapp DevTools 自托管 job 未落地。
- **未验**：真微信客户端、Android 真机、iOS、Windows 安装版的实际发版验证；低版本基础库。
- **文档里的数字**：`--list` / 运行日志才是计数真源；本页不写易腐的用例数。

## 相关

[三套端测试架构与边界](/content/testing/architecture) ｜ [功能测试](/content/testing/functional-testing) ｜ [集成测试](/content/testing/integration-testing) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [一推一测试](/content/testing/one-push-one-test) ｜ [真机与真实运行时验证](/content/testing/real-device) ｜ [证据与视频归档](/content/testing/evidence) ｜ [性能测试（Lighthouse / Perf Kit）](/content/testing/performance-testing) ｜ [如何新增 / 维护测试](/content/testing/how-to-add)
