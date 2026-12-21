---
docType: testing
owner: testing
---

# 一推一测试（推送 / PR 门禁）

> **读这一页能回答**：每次 push 到底跑什么；PR 绿灯覆盖到哪、没覆盖什么；fork PR 没有 secret 时怎么办；如何新增一条门禁。
> **权威边界**：门禁表唯一真源是 `tooling/scripts/src/ci/prepush.ts`、各包 `package.json` 与 `.github/workflows/`；本页解释口径与缺口，不替代命令表。

## 定义

**一推一测试**：每一次 `git push` 都有对应的测试结论——本地 **pre-push** 保证可推送，**PR CI** 保证可合并；重链路（全量 E2E / 真端 / 真机）由 **nightly** 与 **release 前 checklist** 负责。

**未执行 ≠ 通过**：跳过必须可见、可解释；`skip`、无 secret 的 notice、未跑过的真机都只能写「未验」，不能写成通过。门禁覆盖的是它实际执行的那部分；超过覆盖范围要按本文档手动补跑。

## 门禁表

| 触发                      | 实际内容                                                                                                                                                                                  | 覆盖                                                          | 谁跑 / 失败怎么办                                             |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------- |
| pre-commit                | lint-staged：oxlint / eslint / oxfmt                                                                                                                                                      | 暂存文件                                                      | 本地；修复后重新提交                                          |
| pre-push（本地）          | `pnpm prepush`：boundaries、循环依赖、lint、format、types、**turbo run test**（各包单测 / 组件 / harness 单测）、syncpack、workflow lint、docs 门禁、契约 / OpenAPI、依赖审计、版本锁步等 | 纯单测 + 静态；**不含** E2E、DB 集成、miniapp runtime、真端   | 本地；失败不 push。门禁表在 `prepush.ts`，不在此复制          |
| PR CI · `quality`         | affected lint / format / types / `turbo run test --affected`、boundaries、docs、contract、audit 等                                                                                        | 受影响包的单测 / 静态                                         | GitHub Actions；红则不可合并                                  |
| PR CI · `openapi`         | OpenAPI 导出 / 生成漂移、contract lint / 路由 / 权限 / i18n parity；部分段需 `ENV_KEYS`                                                                                                   | 契约与生成物                                                  | 同上；无 secret 时显式 notice 跳过需 secret 的段              |
| PR CI · `miniapp-runtime` | `pnpm --filter @walnut/miniapp test:runtime`（真实 weapp-vite 编译 headless）                                                                                                             | miniapp 真实页面 / 握手 / MFA / 资料 / R2-B 恢复 / Sign v3    | 独立 job，fork PR 也跑；红则不可合并                          |
| PR CI · `auth-api`        | `pnpm test:security`                                                                                                                                                                      | server DB-backed 授权矩阵子集（非全量 `test:integration`）    | 需 `ENV_KEYS`；fork PR 显式 notice 跳过，合并前需受信环境补跑 |
| PR CI · `server-e2e`      | `test:server:e2e` 及 `:entry` / `:all` / `:default-deny` / `:admin-native`                                                                                                                | 真实 server 进程 + 真实 HTTP 的五种准入模式                   | 需 `ENV_KEYS`；fork PR 显式 notice 跳过                       |
| PR 非阻塞                 | `e2e-affected` job：`node scripts/affected.ts --base <base sha> --json` → job summary                                                                                                     | 仅提示受影响 profile；不执行 E2E                              | `continue-on-error: true`；不改 E2E 触发                      |
| nightly                   | Web E2E 矩阵：`smoke` / `risk` / `network` / `pages` / `journey` + `mobile`；全量 `test:integration`（DB-backed）                                                                         | 真实 Chromium × stage 后端 × 独立 PG/Redis；剩余 API/集成文件 | `e2e.yml`；定时 + 手动 dispatch。`fail-fast: false`           |
| release / 发版前          | 质量门禁 + 真机 checklist + 证据索引                                                                                                                                                      | 真微信、Android 真机、iOS（如可用）、Desktop 安装版、预发     | 见 [真机与真实运行时验证](/content/testing/real-device)       |

> `ci.yml` 只在 `push main` + `pull_request` 触发：**feature 分支裸 push 不会跑 CI**，只有本地 pre-push。不要把「推了就有 CI」当默认。

## 每次 push 的最小集

1. 本地 `pnpm prepush` 通过。
2. PR 上 `quality` + `openapi` + `miniapp-runtime` 绿；受信环境 / 同仓分支还需 `auth-api` + `server-e2e` 绿（fork PR 的跳过不算验证）。
3. 涉及 Web E2E 覆盖范围时，等 nightly 或手动跑对应 project；涉及真端 / 真机时按发版前 checklist 补证据。

## 跳过与假绿

- **`test:weapp` 默认宽松**：缺 dist / DevTools CLI 时 `describe.skip`，exit 0；控制台会打印 `SKIPPED ≠ PASS`。它**不是**证据 run。
- **strict 模式**：`MINIAPP_E2E_REQUIRE=1` 下任何 skip 原因都直接失败（缺 DevTools / dist、未开启 `MINIAPP_REAL_AUTH_E2E=1` 等）；证据 / 发版 run 必须带 strict。判据实现与单测在 `apps/miniapp/test/e2e-gate.ts`、`apps/miniapp/test/node/e2e-gate.test.ts`。
- **fork PR 无 secret**：`auth-api` / `server-e2e` 会输出 `::notice::` 并跳过；不能把这种绿当「已跑过 DB 集成」。合并前在受信环境跑 `pnpm -C apps/server test:security` 与 `test:server:e2e*`。
- **无 retry 洗绿**：E2E `retries: 0`；flaky 走 `quarantine.json`（owner + reviewAt + issue），不要为了绿灯加重试。
- **`--no-verify`**：默认禁止。确需绕过（如紧急修复且已与 owner 对齐）时，必须在 PR / 报告里写明原因、补跑等价门禁，并尽快补回缺失检查；不得用绕过掩盖失败。

## 耗时预算（口径）

- pre-push 定位为**分钟级单测 + 静态**；不把 E2E / DB 集成塞进 pre-push（会拖慢每次 push 且依赖本机环境）。
- PR 的 `quality` 是半小时级的综合门禁；`miniapp-runtime` 是独立 job，超时上限 20 分钟（实测以 CI 日志为准）。
- nightly E2E 是小时级；单个 profile 的耗时与预算以 `e2e.yml` / 运行日志为准。超预算先拆 job 或降频，不砍断言、不加 retries。
- 文档不写会腐烂的耗时 / 用例计数；看日志与 `--list`。

## 如何新增一条门禁

1. **本地门禁**：改 `tooling/scripts/src/ci/prepush.ts` 的门禁表（id / label / argv），并在 `tooling/scripts/src/ci/__tests__/` 补测试；它是 prepush 唯一真源。
2. **PR job**：改 `.github/workflows/ci.yml`；若引用 `pnpm <script>`，脚本必须真实存在于对应 `package.json`（`gate-wiring.test.ts` 会校验）；新 job 要写清依赖、超时、是否需 secret。
3. **nightly**：改 `.github/workflows/e2e.yml` 的 matrix（新 stack profile 还要改 `apps/e2e/scripts/stack-profiles.ts` 与单测）；`mobile` 这类 device profile 不新增 stack profile。
4. **文档**：更新本页与 [测试总览](/content/testing/)；新增测试页要登记侧栏（`apps/docs/.vitepress/config/zh.ts`）。
5. **校验**：`pnpm walnut lint:workflows`、`pnpm walnut lint:workflows-shell`；跑 `tooling/scripts/src/ci/__tests__/gate-wiring.test.ts` 与相关 workflow 测试。

## 当前缺口（如实）

- 全量 `test:integration` 仍未进 PR（PR 只跑 `test:security` 子集）；**nightly 的 `integration` job 已本地首跑**：165/165 files、1445 passed / 1 skipped、约 18m21s（60min timeout 余量约 3.2×），teardown 正常；**GitHub-hosted nightly 尚未真实触发**，首次夜间读数 / artifact 待观测。
- `test:weapp`（真 DevTools）、mobile AVD tracked runner（`test:e2e:android:flow`）、Desktop Electron smoke 仍依赖本机 / 自托管环境，不在 GitHub-hosted PR / nightly 矩阵。其中 mobile AVD runner 已在本机 AVD 首跑 **6/6**（非 GitHub-hosted、非真机）；`test:weapp` 全量成功路径仍未见当前提交的新读数。
- nightly 的 `mobile` 是 Web admin 的 Pixel 7 布局 project，**不是** mobile-app 客户端的 AVD 测试。
- 真机、安装版、预发验证是发版前手工 checklist，不是每次 push 的自动门禁。
- `e2e:affected` 已接为 PR 非阻塞 `e2e-affected` job（只写 summary，不执行 E2E）。

## 相关

[测试总览](/content/testing/) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [真机与真实运行时验证](/content/testing/real-device) ｜ [证据与视频归档](/content/testing/evidence) ｜ [如何新增 / 维护测试](/content/testing/how-to-add)
