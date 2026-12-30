---
docType: testing
owner: testing
---

# 如何新增 / 维护测试

> **读这一页能回答**：一个新 bug / 新功能该在哪一层加测试；目录与命名怎么选；夹具与清理怎么用；怎么避免 flaky 与假绿；新增 / 删除 / 合并测试与门禁的规则。
> **权威边界**：各端测试配置（`vitest*.config.ts`、`playwright.config.ts`）、`apps/e2e/AGENTS.md` 与 `apps/miniapp/AGENTS.md` 是操作细节真源；本页是决策与清单。

## 先选层：决策树

1. **bug 复现** → 最低能稳定复现的层：纯函数 / 组件单测 → 真实 HTTP api-spec → miniapp runtime → E2E / 真端。不要在 E2E 里重复单测。
2. **新端点** → `apps/server/apps/api/test/api/<模块>/*.api-spec.ts` 正向 + 拒绝 + 校验；持久化 / 缓存 / 策略再加 `*.int-spec.ts`；涉及准入 / 签名 / 高敏再补 `server-e2e` / E2E。
3. **新 UI 组件 / 页面** → admin / mobile 默认用 jsdom + vue 测试；admin 新测试默认进 `unit`，纯逻辑要迁 `node` 须先证明不依赖 DOM / Web Storage / IndexedDB / WebCrypto 并加入显式清单；只有真实布局 / 横向滚动 / `ResizeObserver` / 折叠交互 / `getComputedStyle`（UnoCSS、scoped 动画）等 jsdom 证明不了的内容才走 Chromium `browser` project（见下节）；miniapp 纯逻辑用 vitest，真实页面 / 握手 / 路由用 `test/runtime/*.spec.ts`。
4. **跨端 / 真实协议流程** → Web 用 `apps/e2e/tests/<project>/`；miniapp 用 DevTools `*.e2e.spec.ts` 或 runtime spec；mobile 用 Maestro 首屏 / AVD runner（`apps/mobile-app/test/e2e/mobile-v3-flow.ts`）；Desktop 只补壳层接线 smoke。
5. **新认证 / 签名 / 设备流程** → 三套端各自单测 + 至少一套真实协议层（miniapp runtime / server api-spec / E2E）；真机证据按 [真机与真实运行时验证](/content/testing/real-device) 补。
6. **错误码 / UI 行为** → `@walnut/error-presentation` 单测登记策略；三套端分别断言 UI / 路由 / 文案落点；真实触发优先。

## 目录与命名

| 层                           | 路径与后缀                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------ |
| admin 单测 / 组件            | 同目录 `*.test.ts`；默认由 `unit` project 以 jsdom 运行；`node` / `browser` 为显式清单（见下节） |
| mobile 单测 / 组件           | `src/**/*.test.ts`；组件用例文件头 `// @vitest-environment jsdom`                                |
| miniapp 纯逻辑               | `src/**/*.test.ts` 或 `test/node/**/*.test.ts`（不引 jsdom / 不碰 wx 全局）                      |
| miniapp runtime              | `apps/miniapp/test/runtime/*.spec.ts`（只收 `test/runtime/**/*.spec.ts`）                        |
| miniapp DevTools             | `apps/miniapp/test/*.e2e.spec.ts`                                                                |
| server api / 集成 / 真实进程 | `*.api-spec.ts` / `*.int-spec.ts` / `*.server-e2e.spec.ts`（各自 vitest 配置）                   |
| Web E2E                      | `apps/e2e/tests/<project>/*.spec.ts`；helper 在 `apps/e2e/lib/`                                  |
| harness 单测                 | 与实现同目录 `*.test.ts`                                                                         |

## admin：三个 project（`unit` 默认，`node` / `browser` 显式清单）

- **默认 `unit` project**（jsdom）：收集 `apps/admin/src/**/*.test.ts` 与 `*.spec.ts`，排除 `NODE_TEST_FILES` 与 `BROWSER_TEST_FILES`。新增测试默认落在这里，不需要改动清单；`isolate: true` 按文件隔离，最小 SFC 转换只编译测试所需组件，不引入完整应用启动链，也不注入 UnoCSS / 全局样式。
- **`node` project**（`environment: 'node'`，`extends: false`）：只收显式 `NODE_TEST_FILES`。准入判据：用例不引用 `window` / `document` / Web Storage / IndexedDB / WebCrypto，不做 DOM 挂载，并先逐个在 node environment 实测通过；只调用 WebCrypto 的测试也留在 `unit`。把文件加入 `NODE_TEST_FILES` 后，`unit` 的 `exclude` 会自动排除它。
- **`browser` project**（Playwright + headless Chromium，`environment: 'node'`，`extends: false`）：只收显式 `BROWSER_TEST_FILES`，在真实浏览器中渲染组件，不加载 jsdom。当前清单覆盖：`PolicyCatalogGroups`（真实布局、横向滚动、折叠交互与 `ResizeObserver`）、`CodeBlock`（UnoCSS 生成的 sticky 表头与真实滚动容器）、`StatusDot`（`<style scoped>` 作用域 / keyframes 与 UnoCSS 样式切换）。
- **Browser Mode 样式能力**：最小 SFC 转换会编译普通 / scoped `<style>` 与 `:deep()`；browser project 额外启用 UnoCSS（与生产同一份 `apps/admin/uno.config.ts`），并由 `apps/admin/test/browser-setup.ts` 以与生产构建后的有效样式顺序一致的方式加载 Tailwind reset → `virtual:uno.css` → 全局 `apps/admin/src/assets/styles/main.css`。**边界**：自动组件注册不启用（`<WIcon>` 等自动注册组件要像 `CodeBlock` 用例那样显式注册或 stub），CSS Modules（`<style module>`）与 less 等预处理器样式块未接入，不要依赖。
- **新增 browser 用例时**：把文件路径加入 `apps/admin/vitest.config.ts` 的 `BROWSER_TEST_FILES` 数组（当前是多文件数组，不是单文件常量）。`browser` 的 `include` 与 `unit` 的 `exclude` 都引用同一数组，只改这一处即可避免重复收集 / 漏收；不要再另列一份清单。不要只为样式断言把普通用例拖进 browser，jsdom 能稳定断言的仍留 `unit`。
- **新增 / 迁移 node 用例时**：只有满足上面的无 DOM 准入判据才把文件加入 `NODE_TEST_FILES`；它同样由 `unit.exclude` 引用。默认路径仍是 `unit`，不要为了少一个 jsdom 环境把未验证用例塞进 `node`。
- **首次安装浏览器**：本地执行 `pnpm --filter @walnut/admin exec playwright install chromium`（只跑 headless 可加 `--only-shell`；headed 调试仍需完整 Chromium）。CI 的 `quality` job 先由 `tooling/scripts/src/ci/ci-test-plan.ts` 读取当次 Turbo test 受影响计划，只有包含 `@walnut/admin#test` 才执行 `pnpm --filter @walnut/admin exec playwright install --with-deps --only-shell chromium`；browser project 为 `headless: true` 且未指定 channel，Playwright 使用 `chromium_headless_shell`，缓存 key 带 `headless-shell`。
- **发布前 `verify` 也要浏览器**：`release.yml` 的 Quality gates 跑全量 `pnpm test`，所以在测试前**无条件**调用共享 composite action `.github/actions/install-playwright-headless-shell`（与 `ci.yml` 同一份 Playwright 版本解析 / headless-shell 缓存 / `--only-shell` 安装）。`browser-test-projects.test.ts` 会扫描所有运行 admin / Browser Mode 测试的 workflow，测试步骤前缺该调用即红。
- **新增启用 browser project 的包**：把 `<包名>#test` 登记进 `tooling/scripts/src/ci/browser-test-projects.ts` 的 `BROWSER_TEST_TASK_IDS`，否则 `browser-test-projects.test.ts` 会红、CI 也不会为它安装浏览器。检测是静态的：`test.browser.enabled`（含 projects 数组里的 project）；`enabled` 不是字面量 `false` 一律按启用保守处理。
- **运行**：常规入口 `pnpm --filter @walnut/admin test` 会跑全部 project（含 `node`、`unit` 与 `browser`）；定向调试可用 `pnpm --filter @walnut/admin exec vitest run --project browser`。不要把 browser 用例放回 `unit` 再靠跳过或分支绕行，也不要把全部 admin 单测拖进 browser project。

## miniapp runtime：用 harness，不重复造轮子

- 共享产物由 `vitest.runtime.config.ts` 的 globalSetup（`test/runtime/global-setup.ts`）只编译一次；spec 里**不要**再调 `buildTestArtifact`。
- 取项目：`const project = createRuntimeProject({ request: [...] })`（`test/runtime/harness.ts`）；用 `beforeAll` / `afterAll` 建与 `project.close()`。
- 响应：`success(data)` / `failure(code, msg, meta?)` 返回 JSON 文本（模拟器对对象做深拷贝，不要返回对象）；解析请求体用 `bodyOf(options)`。
- 轮询：`waitFor(predicate, timeoutMs, { intervalMs, label })`，不要固定 sleep；超时带 label 报错。
- 会话：用 `createRuntimeTestSession()` + `withRuntimeSession(project, seed, () => project.renderPage(...), { installRandomValues: true })`，不要自己改 session 原型；RSA / aesKey 信封用 `rsaOaepEncrypt` / `encryptAesKeyEnvelope`。
- JWT：`makeAccessToken(payload)`；复杂握手 mock 可复用 `createSignHandshakeHostMocks()`；CSPRNG 注入用 `installRuntimeWxRandomValues`。
- 新增 spec 后跑 `pnpm --filter @walnut/miniapp test:runtime`；断言保持真实（路由 / 文案 / 载荷 / 存储），不为了快而放宽。
- 跑单文件用 `pnpm --filter @walnut/miniapp exec vitest run --config vitest.runtime.config.ts test/runtime/xxx.spec.ts`（globalSetup 会编译一次）；不要省略 `--config`。

## mobile：统一从 `src/test-support.ts` 取 helper

- 现有 helper：`makeJwt` / `accessTokenFor` / `makeAccessToken`（会话 AT，缺省 1h）、`createFakeClient`（全量方法 `vi.fn`）、`createFlushStore`（`withSession` / `withDevice` 开关）、`flushPromises`、`waitFor`、`createRecordingFetch` / `headerOf` / `bodyOf` / `jsonResponse` / `createTestStore` / `authSuccess`。
- 新测试**不要**再在 spec 里定义同名的 `makeAccessToken` / `fakeClient` / `createFlushStore` / `flushPromises` / `waitFor`；需要新能力先扩展 `src/test-support.ts` 并补自身测试。
- `test-support.ts` 只给测试 import；生产 `src/**` 不得依赖它。涉及 `vi.mock` / import 顺序时，记住 vitest 会把 `vi.mock` 提升到 import 之上，不要在 helper 里做模块级副作用。
- 跑 `pnpm --filter @walnut/mobile-app test`、`types:check`、`lint`。组件用例放 jsdom，逻辑用例保持 node 环境。

## E2E：先读不变量，再写 spec

- 动手前先读 `apps/e2e/AGENTS.md` 的不变量（单一 UA、XFF 只加 `/api/`、不 FLUSH、单标签页、不落 storageState、设备清理归 fixture、不伪造 token）。
- 用 `tests/fixtures.ts`、`lib/ui.ts`、`lib/protocol/client.ts`、`lib/account-fixtures.ts`、`uniqueLocalIp()`；不要另起一套登录 / 建号 / 清理。
- 不写固定 `waitForTimeout`；用 `waitForEnvelope` / `waitFor*` / 可观测状态。不新增 retries 或 `if: false`；flake 走 `quarantine.json`。
- 新增 project 要改 `playwright.config.ts` 并在 `stack-profiles.ts`（若独立栈）登记；`mobile` 是 device profile，共用 default 栈。
- 调试：先 `pnpm --filter @walnut/e2e e2e:doctor`，再跑定向 `--project=<project>`；改迁移 / seed 后加 `--rebuild-baseline`。

## server：真实 HTTP 与夹具

- 新增端点：controller / 权限码 / 装饰器 → OpenAPI 与 contract → `*.api-spec.ts` 正反 + 校验 → 需要时 `*.int-spec.ts` / controller coverage → 高敏 / 准入补 server-e2e。
- 用隔离库与现有 fixture（账号矩阵、设备 / MFA / OTP 造数）；`test:security` 的子集清单在 `apps/server/package.json`，新增关键 spec 同步登记。
- 不 mock controller / service；用真实 HTTP 证明授权与接线；权限拒绝与成功路径都要有。

## 清理、锁与反 flake 清单

- 数据自建自清：E2E 设备走 fixture `trackDevice`；server 集成用隔离库 / Redis 逻辑库；不 `FLUSHDB` / `FLUSHALL`，不写 dev 库。
- 锁：本地 E2E 全局单 run（`run.ts` 的 PG advisory lock）；测试中断后检查残留端口 / 浏览器 / Redis 键。
- 不用固定 sleep 等异步；用事件 / 轮询 `waitFor*`；等待要有明确超时与失败信息。
- 异步资源收尾：用例自己创建的定时器 / 流 / 监听器 / 未完成 Promise 在用例内收尾；改动异步路径后可用 `pnpm --filter @walnut/server test:leaks`（仅 server、可选、明显更慢）排查，已知假阳性与门禁取舍见 [测试总览](/content/testing/)「异步泄漏体检（可选，仅 server）」。
- 选择器稳定（`data-testid` / role / 文案语义），不依赖随机 class 或位置顺序；对时间敏感（TOTP 30s 时间步）用共享 helper 等新窗口。
- 不吞异常、不做空断言；每个断言要能在实现回退时真的红；不为了变绿削弱安全断言（CAP / MFA / step-up / 设备校验）。
- 不新增 retry 洗绿；flake 先进 `quarantine.json`（owner + reviewAt + issue）再查根因。
- 改断言前先区分「需求变化」还是「测试写错」；需求变化同步更新文档 / 错误码矩阵 / 证据。

## 增删合并与评审

- **删除**：只删重复 helper、失效的临时脚本、明确被替代的测试（写清替代者）；不为「减少文件数」删有效断言。
- **合并**：同一功能域的弱 spec 可并入现有 spec 的 `describe`，但保留独立失败定位；跨端不与 E2E 合并。
- **上移 / 下移**：纯逻辑下沉到 SDK / 业务包单测；端只留 adapter / UI 断言；真实协议上移到 api-spec / E2E。
- **Review checklist**：是否选对层；是否复用共享 helper；是否覆盖拒绝 / 边界；是否有清理与锁；是否影响既有不变量；是否更新门禁与文档；是否把未验写成通过。

## 相关

[测试总览](/content/testing/) ｜ [三套端测试架构与边界](/content/testing/architecture) ｜ [一推一测试](/content/testing/one-push-one-test) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [证据与视频归档](/content/testing/evidence)
