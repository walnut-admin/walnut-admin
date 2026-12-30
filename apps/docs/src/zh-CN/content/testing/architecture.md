---
docType: testing
owner: testing
---

# 三套端测试架构与边界

> **读这一页能回答**：为什么是三套端而不是四套；每层测试住在哪个目录；哪些东西故意不抽成共享包；谁拥有哪块测试。
> **权威边界**：`apps/e2e/AGENTS.md` 是 E2E 不变量与操作的真源；本页只写结构与边界，不复制不变量全文。

## 结论：三套测试面 + 一个共享底座

| 面                     | 对象                                            | 负责                                                                                                                                       | 明确不负责                                            | 主要资产 / runner                                                                                                                              |
| ---------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| S1 Web（Desktop 共用） | admin 浏览器 UI、会话、权限、E2E                | admin 单测 / 组件；真实 Chromium E2E（登录/CAP/MFA/设备/风险/锁屏/权限/页面可达）；Desktop 壳层单测 + 最小 Electron 接线 smoke             | Desktop 不复制 Web 业务 E2E；E2E 里不重复测纯函数     | `apps/admin`（vitest：`node` / jsdom `unit` / Chromium `browser` 三个 project）、`apps/e2e`（Playwright）、`apps/desktop`（vitest + Electron） |
| S2 miniapp             | 微信小程序（weapp-vite + wevu + Wot UI）        | 纯逻辑单测；真实编译产物的 headless runtime（真实页面/组件 + host mock）；DevTools automator（mock 冒烟 + gated 真实链路）；真微信手工验收 | 用浏览器 E2E 替小程序；把 Web 的 Playwright 套过来    | `apps/miniapp/src`、`apps/miniapp/test/runtime`、`apps/miniapp/test/*.e2e.spec.ts`                                                             |
| S3 mobile              | Capacitor Android / WebView                     | 单测 / 组件（jsdom）；Maestro 首屏 smoke；AVD / 真机链路（手工或 runner）；Android instrumented（Keystore）                                | 把 vitest 的 fetch mock 当「真端」；复制 Web 业务 E2E | `apps/mobile-app/src`、`apps/mobile-app/test`、`infra/native/android`                                                                          |
| 共享底座               | server / packages / SDK / tooling / e2e harness | server 单测 / API spec / 集成 / 真实进程 e2e；SDK 与业务包单测；工具链单测；E2E harness 纯函数单测                                         | 不算第 4 套端；不拥有端侧 UI 断言                     | `apps/server`、`packages/*`、`tooling/*`、`apps/e2e/{lib,scripts}`                                                                             |

```mermaid
flowchart LR
  subgraph S1["S1 Web（Desktop 共用）"]
    A["apps/admin 单测"] --> E["apps/e2e Playwright"]
    D["apps/desktop 壳层单测 + smoke"] --> E
  end
  subgraph S2["S2 miniapp"]
    M1["src 单测"] --> M2["test/runtime（真编译 headless）"]
    M2 --> M3["test:weapp（DevTools）"]
  end
  subgraph S3["S3 mobile"]
    P1["src 单测 / 组件"] --> P2["Maestro / AVD / 真机"]
    P2 --> P3["SecureStore instrumented"]
  end
  B["共享底座：server / packages / tooling"] --> S1
  B --> S2
  B --> S3
```

## 目录地图

| 目录 / 文件                                                  | 作用                                                                            | 备注                                                                                                                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/admin/src/**/*.test.ts`                                | admin 单测 / 组件                                                               | 默认进 jsdom `unit`；`node` / `browser` 用显式清单；最小 SFC 转换，仅 `browser` 注入 UnoCSS 与全局样式；`isolate: true`（`apps/admin/vitest.config.ts`） |
| `apps/e2e/tests/**`                                          | Web E2E（含 setup、smoke、risk、pages、journey、mobile layout）                 | project 定义在 `apps/e2e/playwright.config.ts`                                                                                                           |
| `apps/e2e/{lib,scripts}/**/*.test.ts`                        | E2E harness 纯函数单测（封板 / 锁 / 清理 / quarantine / stack / redact / sign） | 随 `pnpm test`；不启动浏览器                                                                                                                             |
| `apps/desktop/src/**/*.test.ts`                              | Electron 壳层单测                                                               | 随 `pnpm test`                                                                                                                                           |
| `apps/desktop/test/**`                                       | Electron smoke / loopback                                                       | 需 Windows + 显示环境；不进 CI                                                                                                                           |
| `apps/miniapp/src/**/*.test.ts`、`apps/miniapp/test/node/**` | miniapp 纯逻辑单测                                                              | 不引 jsdom / 不碰 wx 全局                                                                                                                                |
| `apps/miniapp/test/runtime/*.spec.ts`                        | miniapp 真实编译 headless runtime                                               | 共享 `harness.ts` + `global-setup.ts`                                                                                                                    |
| `apps/miniapp/test/*.e2e.spec.ts`                            | DevTools automator                                                              | `test:weapp`；缺前置时由 `test/e2e-gate.ts` 决定 skip / fail                                                                                             |
| `apps/mobile-app/src/**/*.test.ts`                           | mobile 单测 / 组件                                                              | jsdom 逐文件声明；共享 `src/test-support.ts`                                                                                                             |
| `apps/mobile-app/test/maestro/home.yaml`                     | Maestro 首屏 smoke                                                              | `test:e2e:android`                                                                                                                                       |
| `apps/mobile-app/test/e2e/mobile-v3-flow.ts`                 | 真 AVD 链路 runner（adb + WebView CDP；登录 + MFA → v3 → 重置 → 回首页）        | `test:e2e:android:flow`；需 AVD / APK / 凭据；不进 CI                                                                                                    |
| `apps/server/apps/api/test/**`                               | server 单测 / api-spec / int-spec / server-e2e / architecture                   | 隔离库 / Redis / seed 见 [集成测试](/content/testing/integration-testing)                                                                                |
| `apps/server/libs/**`、`packages/**`、`tooling/**`           | 共享底座单测                                                                    | 随 `pnpm test` / `turbo test`                                                                                                                            |

## admin：node / jsdom unit / Chromium browser 三个 project

- **默认 `unit`（jsdom）**：收集 `apps/admin/src/**/*.test.ts` 与 `*.spec.ts`，排除 `NODE_TEST_FILES` 与 `BROWSER_TEST_FILES`。新增测试默认落在这里；`isolate: true` 按文件隔离。共享的最小 SFC 转换会编译脚本 / 模板与 `<style>`（含 scoped 与 `:deep()`），但不注入 UnoCSS 产物与全局样式，也没有真实布局。
- **`node`（无浏览器运行时）**：`extends: false` + `environment: 'node'`，只收显式 `NODE_TEST_FILES`。准入判据：用例不引用 `window` / `document` / Web Storage / IndexedDB / WebCrypto，不做 DOM 挂载，且逐个在 node environment 实测通过；只调用 WebCrypto 的测试也留在 `unit`。同一 `__tests__` 目录可能同时有纯逻辑与挂载组件的测试，所以清单显式列出、不按目录猜。新增测试不自动进 `node`。
- **`browser`（真实 Chromium）**：`extends: false` + Playwright provider + `headless: true` + `environment: 'node'`，只收显式 `BROWSER_TEST_FILES`。用于 jsdom 证明不了的真实布局 / 样式计算：当前覆盖 `PolicyCatalogGroups`（Naive UI 折叠分组表格的筛选、重分组、单元格刷新、折叠交互、真实布局与横向滚动）、`CodeBlock`（UnoCSS 生成的 sticky 表头在真实滚动容器中的吸顶与 `pre` 横向滚动）、`StatusDot`（`<style scoped>` 的 `data-v-` 作用域与 keyframes 重写、UnoCSS 尺寸 / 圆角 / 条件动画类）。
- **样式能力**：browser project 额外启用 UnoCSS（与生产同一份 `apps/admin/uno.config.ts`），并在 `apps/admin/test/browser-setup.ts` 以与生产构建后的有效样式顺序一致的方式加载 Tailwind reset → `virtual:uno.css` → `apps/admin/src/assets/styles/main.css`，因此真实 `getComputedStyle`、滚动与动画可用。**边界**：自动组件注册不启用（测试显式 import / 注册组件，或用 stub 替掉自动注册组件）；`<style module>`（CSS Modules）未接入；less 等预处理器样式块未接入。
- **配置真源**：`apps/admin/vitest.config.ts` 的 `NODE_TEST_FILES`、`BROWSER_TEST_FILES`、`unit.exclude` 与各 project 的 `include`；同一文件只进一个 project。新增 / 迁移用例的步骤、首次安装 Chromium 与 CI 条件安装见 [如何新增 / 维护测试](/content/testing/how-to-add)。

## 异步泄漏检测只在 server 单测（可选）

- Vitest 的 `--detectAsyncLeaks` 不适用于 Browser Mode（会警告并忽略），当前只在 server 单测配置提供可选入口：`pnpm --filter @walnut/server test:leaks`。它不属于普通 `test` / CI，读数口径、残留假阳性（Nest 路由 scope、Node 同步 crypto）与门禁取舍见 [测试总览](/content/testing/)「异步泄漏体检（可选，仅 server）」。

## 为什么 Desktop 不是第 4 套端

- admin 的浏览器 UI 与业务断言由 `apps/admin` 单测和 `apps/e2e` 覆盖；Desktop 打包的是同一份 admin 构建，业务行为没有第二套实现。
- Desktop 独有的只有壳层：loopback、本地 API、设备深链、托盘 / 窗口、更新器、安全策略、preload。这些由 `apps/desktop/src/**/*.test.ts` 覆盖。
- `apps/desktop/test/smoke/app.spec.ts` 里保留一条真实登录接线 smoke：验证经 loopback 的 `/api` 登录、AT 的 `ct`、`/socket` 轮询与 WebSocket upgrade；MFA / 会话 / 风险矩阵不在 Desktop 重测。
- `apps/desktop/test/loopback/status.spec.ts` 验证固定端口回退、诊断页、深链、clipboard 权限等壳层行为，无后端；`test:smoke` 需要真后端。

## 共享 helper 的归属（先做包内，不建共享大包）

| 位置                                                 | 共享什么                                                                                                                                    | 谁可以 import                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `apps/miniapp/test/runtime/harness.ts`               | `success` / `failure` / `bodyOf` / `waitFor` / RSA-OAEP / aesKey 信封 / `makeAccessToken` / `createRuntimeProject` / `withRuntimeSession`   | 只给 `test/runtime` 的 spec                         |
| `apps/miniapp/test/runtime/global-setup.ts`          | 整轮 `test:runtime` 只编译一次 weapp-vite 产物（稳定 outDir，teardown 删除）                                                                | 由 `vitest.runtime.config.ts` 的 `globalSetup` 加载 |
| `apps/miniapp/test/e2e-gate.ts`                      | `test:weapp` 的 run / skip / fail 判据与文案                                                                                                | 两个 `*.e2e.spec.ts` 与单测                         |
| `apps/mobile-app/src/test-support.ts`                | `makeJwt` / `accessTokenFor` / `makeAccessToken` / `createFakeClient` / `createFlushStore` / `flushPromises` / `waitFor` / HTTP 录制 helper | 只给测试；生产 `src/**` 不 import                   |
| `apps/mobile-app/src/http/__tests__/test-signing.ts` | mobile 签名单测的确定性 provider（固定 aesKey / hkdfInfo）                                                                                  | 只给 mobile 测试                                    |
| `apps/mobile-app/test/e2e/totp.ts`                   | AVD runner 的最小 TOTP 生成 + 时间步账本（与服务端 `claimTotpTimeStep` 同口径，与 Web e2e 共享账本文件）                                    | 只给 AVD runner 与 `totp.test.ts`                   |
| `apps/e2e/lib/**`                                    | Playwright helper、协议客户端、设备 / CAP / TOTP、封板 / 锁 / 清理                                                                          | 只给 Web + Desktop 的 E2E                           |

**不建通用 `test-kit` 包**：跨 app 共享会把 Playwright / Node / pg / redis 或小程序运行时依赖带进另一端；纯协议向量由 `@walnut/sign-sdk` / `@walnut/utils` 提供单一真源，两端各自保留 transport。e2e 的 `lib/protocol/sign*` 与 server 的 `api/test/api/helpers/sign-handshake.ts` 保留各自传输层，只在纯协议原语上共用 SDK。

## 不变量摘要（全文在 `apps/e2e/AGENTS.md`）

- 单一 UA 真源；XFF 只加在同源 `/api/` 请求；Redis 只按 deviceId 精确删，绝不 FLUSH；一台机器同一时间一个全量 run。
- `workers: 1` / `retries: 0` / `fullyParallel: false`；不用 retry 洗绿，flake 走 `quarantine.json`。
- 不在 `storageState` 存会话；trace / 截图 / HTML 报告留本机；诊断文件（junit / results.json / 脱敏 backend.log / stack.json / 基线清单）只在本机使用，不上传 GitHub artifact（重链路不进 GitHub CI）。
- 设备清理归 fixture（`trackDevice`）；非 root 账号只经 `lib/account-fixtures.ts` 走真实协议创建；不伪造 token 绕过守卫。
- 封板 `seal once / restore every run`：`dataKey` 变化或迁移 / seed 改动后必须 `--rebuild-baseline`。

## Ownership 与新增目录规则

- 新增跨端共享 helper 前先问：是否同一 app 内？跨 app 就先放到各自包内，等 ≥3 个真实消费者且纯逻辑重复仍 >100 行再考虑共享包。
- 测试目录 / 文件命名跟随被测域：`*.test.ts`（纯逻辑/组件）、`*.api-spec.ts`（真实 HTTP）、`*.int-spec.ts`（DB/Redis 集成）、`*.server-e2e.spec.ts`（真实进程）、`*.e2e.spec.ts`（DevTools automator）、`test/runtime/*.spec.ts`（小程序真实编译）。
- 新 E2E project 必须在 `apps/e2e/playwright.config.ts` 与 `apps/e2e/scripts/stack-profiles.ts`（若要独立栈）同时登记；`mobile` 是 device profile，共用 `default` 栈，不占 stack profile。
- 新 miniapp runtime spec 必须从 `harness.ts` 取 helper 与共享产物，不在 spec 内再 `buildTestArtifact`；新增 helper 先查 `harness.ts` 是否已有。
- 新 mobile 测试 helper 放进 `src/test-support.ts`；不再新增 `test-utils.ts` 式的第二份。
- 新增 / 修改门禁的入口说明见 [一推一测试](/content/testing/one-push-one-test) 与 [如何新增 / 维护测试](/content/testing/how-to-add)。

## 相关

[测试总览](/content/testing/) ｜ [功能测试](/content/testing/functional-testing) ｜ [集成测试](/content/testing/integration-testing) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [证据与视频归档](/content/testing/evidence)
