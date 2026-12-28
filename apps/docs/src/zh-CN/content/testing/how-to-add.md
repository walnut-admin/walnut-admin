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
3. **新 UI 组件 / 页面** → admin / mobile 默认用 jsdom + vue 测试；只有真实布局 / 横向滚动 / `ResizeObserver` / 折叠交互等 jsdom 证明不了的 admin 用例才走独立 Chromium Browser Mode project（见下节）；miniapp 纯逻辑用 vitest，真实页面 / 握手 / 路由用 `test/runtime/*.spec.ts`。
4. **跨端 / 真实协议流程** → Web 用 `apps/e2e/tests/<project>/`；miniapp 用 DevTools `*.e2e.spec.ts` 或 runtime spec；mobile 用 Maestro 首屏 / AVD runner（`apps/mobile-app/test/e2e/mobile-v3-flow.ts`）；Desktop 只补壳层接线 smoke。
5. **新认证 / 签名 / 设备流程** → 三套端各自单测 + 至少一套真实协议层（miniapp runtime / server api-spec / E2E）；真机证据按 [真机与真实运行时验证](/content/testing/real-device) 补。
6. **错误码 / UI 行为** → `@walnut/error-presentation` 单测登记策略；三套端分别断言 UI / 路由 / 文案落点；真实触发优先。

## 目录与命名

| 层                           | 路径与后缀                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------ |
| admin 单测 / 组件            | 同目录 `*.test.ts`；默认由 `unit` project 以 jsdom 运行（唯一例外见下节）      |
| mobile 单测 / 组件           | `src/**/*.test.ts`；组件用例文件头 `// @vitest-environment jsdom`              |
| miniapp 纯逻辑               | `src/**/*.test.ts` 或 `test/node/**/*.test.ts`（不引 jsdom / 不碰 wx 全局）    |
| miniapp runtime              | `apps/miniapp/test/runtime/*.spec.ts`（只收 `test/runtime/**/*.spec.ts`）      |
| miniapp DevTools             | `apps/miniapp/test/*.e2e.spec.ts`                                              |
| server api / 集成 / 真实进程 | `*.api-spec.ts` / `*.int-spec.ts` / `*.server-e2e.spec.ts`（各自 vitest 配置） |
| Web E2E                      | `apps/e2e/tests/<project>/*.spec.ts`；helper 在 `apps/e2e/lib/`                |
| harness 单测                 | 与实现同目录 `*.test.ts`                                                       |

## admin：默认 jsdom，Browser Mode 例外

- **默认 `unit` project**（jsdom）：收集 `apps/admin/src/**/*.test.ts` 与 `*.spec.ts`，排除 `BROWSER_TEST_FILE`；`isolate: true` 按文件隔离，最小 SFC 插件只负责测试所需的展示组件转换，不引入完整应用启动链。
- **唯一 `browser` project**（Playwright + headless Chromium）：当前只收集 `BROWSER_TEST_FILE`，即 `src/views/system/policy-center/__tests__/policy-catalog-groups.test.ts`（`PolicyCatalogGroups` 的可视布局、横向滚动、折叠交互与真实 `ResizeObserver`）。它使用 `environment: 'node'` 与 `extends: false`，在真实浏览器中渲染组件，不加载 jsdom。
- **新增 browser 用例时**：把文件同步进 `apps/admin/vitest.config.ts` 的 `BROWSER_TEST_FILE`，并保持 `unit` 的 `exclude` 排除它、`browser` 的 `include` 收集它，不能只改一处，否则同一文件会被两个 project 重复收集或漏收。`BROWSER_TEST_FILE` 当前是单文件路径常量；增加第二个 browser 文件时要把它扩展为列表（或改为多个显式 project）。
- **首次安装浏览器**：本地执行 `pnpm --filter @walnut/admin exec playwright install chromium`。CI 的 `quality` job 按 Playwright 版本缓存 `~/.cache/ms-playwright`，在 `Tests (affected)` 前执行 `pnpm --filter @walnut/admin exec playwright install --with-deps chromium`（见 `.github/workflows/ci.yml`）。
- **运行**：常规入口 `pnpm --filter @walnut/admin test` 会跑 `unit` 与 `browser` 两个 project；不要把 browser 用例放回 `unit` 再靠跳过或分支绕行，也不要把全部 admin 单测拖进 browser project。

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
