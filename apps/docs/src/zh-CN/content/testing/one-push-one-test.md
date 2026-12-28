---
docType: testing
owner: testing
---

# 一推一测试（推送 / PR 门禁）

> **读这一页能回答**：每次 push 到底跑什么；PR 绿灯覆盖到哪、没覆盖什么；fork PR 没有 secret 时怎么办；重链路（DB 集成 / E2E）在哪跑；如何新增一条门禁。
> **权威边界**：门禁表唯一真源是 `tooling/scripts/src/ci/prepush.ts`、各包 `package.json` 与 `.github/workflows/`；本页解释口径与缺口，不替代命令表。

## 定义

**一推一测试**：每一次 `git push` 都有对应的测试结论——本地 **pre-push** 保证可推送，**PR CI** 保证可合并（静态门禁 + 单测 + 构建 + 契约 / 生成物漂移）；需要真实后端 / 测试数据库 / 浏览器 / 独立进程的重链路（`test:security`、`test:integration`、`test:server:e2e*`、全链路 E2E）**不进 GitHub CI**，由**本地按需**运行，真端 / 真机由 **release 前 checklist** 负责。

**未执行 ≠ 通过**：跳过必须可见、可解释；`skip`、无 secret 的 notice、未跑过的真机都只能写「未验」，不能写成通过。门禁覆盖的是它实际执行的那部分；超过覆盖范围要按本文档手动补跑。

## 门禁表

| 触发                      | 实际内容                                                                                                                                                                                     | 覆盖                                                         | 谁跑 / 失败怎么办                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| pre-commit                | lint-staged：oxlint / eslint / oxfmt                                                                                                                                                         | 暂存文件                                                     | 本地；修复后重新提交                                                            |
| pre-push（本地）          | `pnpm prepush`：boundaries、循环依赖、lint、format、types、**turbo run test**（各包单测 / 组件 / harness 单测）、syncpack、workflow lint、docs 门禁、契约 / OpenAPI、依赖审计、版本锁步等    | 纯单测 + 静态；**不含** E2E、DB 集成、miniapp runtime、真端  | 本地；失败不 push。门禁表在 `prepush.ts`，不在此复制                            |
| PR CI · `quality`         | affected lint / format / types / `turbo run test --affected`、boundaries、docs、contract、audit 等                                                                                           | 受影响包的单测 / 静态                                        | GitHub Actions；红则不可合并                                                    |
| PR CI · `openapi`         | OpenAPI 导出 / 生成漂移、contract lint / 路由 / 权限 / i18n parity；部分段需 `ENV_KEYS`                                                                                                      | 契约与生成物                                                 | 同上；无 secret 时显式 notice 跳过需 secret 的段                                |
| PR CI · `build`           | server + 共享包构建；有 `ENV_KEYS` 时跳过 admin 构建缓存并冒烟 / 产物去密                                                                                                                    | 构建可用性                                                   | 同上                                                                            |
| PR CI · `miniapp-runtime` | `pnpm --filter @walnut/miniapp test:runtime`（真实 weapp-vite 编译 headless）                                                                                                                | miniapp 真实页面 / 握手 / MFA / 资料 / R2-B 恢复 / Sign v3   | 独立 job，fork PR 也跑；红则不可合并                                            |
| PR 非阻塞                 | `e2e-affected` job：`node scripts/affected.ts --base <base sha> --json` → job summary                                                                                                        | 仅提示受影响 profile；不执行 E2E                             | `continue-on-error: true`；不改 E2E 触发                                        |
| 本地重链路（不进 GitHub） | `pnpm -C apps/server test:security`（原 `auth-api`）；`test:integration`（原 nightly `integration`）；`test:server:e2e*`（原 `server-e2e`）；`pnpm walnut e2e` 各 profile（原 nightly 矩阵） | server DB-backed 授权 / 全量 API / 真实进程 / 真实浏览器 E2E | **本机按需**；改动面涉及后端 / 权限 / DB / 端到端链路时合并前补跑并在 PR 附结果 |
| release / 发版前          | 质量门禁 + 真机 checklist + 证据索引                                                                                                                                                         | 真微信、Android 真机、iOS（如可用）、Desktop 安装版、预发    | 见 [真机与真实运行时验证](/content/testing/real-device)                         |

> `ci.yml` 只在 `push main` + `pull_request` 触发：**feature 分支裸 push 不会跑 CI**，只有本地 pre-push。不要把「推了就有 CI」当默认。GitHub Actions 不再运行 DB-backed 集成测试与全链路 E2E（边界与本地入口见 [E2E 与全量集成测试（本地运行）](/content/infrastructure/ci/e2e)）。

## 每次 push 的最小集

1. 本地 `pnpm prepush` 通过。
2. PR 上 `quality` + `openapi` + `miniapp-runtime` 绿（受信环境还应有 `build` 的 admin 段；fork PR 的跳过不算验证）。
3. 改动涉及 server 端点 / 权限 / 会话 / 数据模型 / 端到端链路时，在本地补跑对应重链路并附命令与结果：
   - 授权 / 会话 / 设备 / 签名：`pnpm -C apps/server test:security`（或定向 `*.api-spec.ts`）；
   - 持久化 / 策略 / 迁移：`pnpm -C apps/server test:integration`（或定向 `*.int-spec.ts`）；
   - 启动配置 / 准入模式：`pnpm -C apps/server test:server:e2e*`；
   - 跨端真实浏览器：`pnpm walnut e2e --project=<profile>`。
4. 涉及真端 / 真机时按发版前 checklist 补证据。

## 跳过与假绿

- **`test:weapp` 默认宽松**：缺 dist / DevTools CLI 时 `describe.skip`，exit 0；控制台会打印 `SKIPPED ≠ PASS`。它**不是**证据 run。
- **strict 模式**：`MINIAPP_E2E_REQUIRE=1` 下任何 skip 原因都直接失败（缺 DevTools / dist、未开启 `MINIAPP_REAL_AUTH_E2E=1` 等）；证据 / 发版 run 必须带 strict。判据实现与单测在 `apps/miniapp/test/e2e-gate.ts`、`apps/miniapp/test/node/e2e-gate.test.ts`。
- **重链路不在 GitHub CI**：任何 PR 都不会自动跑 `test:security` / `test:integration` / `test:server:e2e*` / 全链路 E2E；不能把「PR 绿」当作这些套件已验证。合并前按上方最小集在本地补跑并写进 PR 说明。
- **无 retry 洗绿**：E2E `retries: 0`；flaky 走 `quarantine.json`（owner + reviewAt + issue），不要为了绿灯加重试。
- **`--no-verify`**：默认禁止。确需绕过（如紧急修复且已与 owner 对齐）时，必须在 PR / 报告里写明原因、补跑等价门禁，并尽快补回缺失检查；不得用绕过掩盖失败。

## 耗时预算（口径）

- pre-push 定位为**分钟级单测 + 静态**；不把 E2E / DB 集成塞进 pre-push（会拖慢每次 push 且依赖本机环境）。
- PR 的 `quality` 是半小时级的综合门禁；`miniapp-runtime` 是独立 job，超时上限 20 分钟（实测以 CI 日志为准）。
- 重链路（全量 `test:integration` / 全链路 E2E）是分钟到小时级，在本地按需运行；单个 profile 的耗时与预算以本地运行日志为准。超预算先拆执行范围，不砍断言、不加 retries。
- 文档不写会腐烂的耗时 / 用例计数；看日志与 `--list`。

## 如何新增一条门禁

1. **本地门禁**：改 `tooling/scripts/src/ci/prepush.ts` 的门禁表（id / label / argv），并在 `tooling/scripts/src/ci/__tests__/` 补测试；它是 prepush 唯一真源。
2. **PR job**：改 `.github/workflows/ci.yml`；若引用 `pnpm <script>`，脚本必须真实存在于对应 `package.json`（`gate-wiring.test.ts` 会校验）；新 job 要写清依赖、超时、是否需 secret。PR CI 不新增依赖真实后端 / 测试数据库的 job（重链路本地跑）。
3. **本地重链路**：`apps/e2e` 的 profile / project 改 `apps/e2e/scripts/stack-profiles.ts` 与 `playwright.config.ts`（同时改单测）；server 的集成 spec 放 `apps/server/apps/api/test/**` 并同步 `apps/server/package.json` 的 `test:security` / `test:integration` 清单。
4. **文档**：更新本页、[CI 流程总览](/content/infrastructure/ci/) 与 [测试总览](/content/testing/)；新增测试页要登记侧栏（`apps/docs/.vitepress/config/zh.ts`）。
5. **校验**：`pnpm walnut lint:workflows`、`pnpm walnut lint:workflows-shell`；跑 `tooling/scripts/src/ci/__tests__/gate-wiring.test.ts` 与相关 workflow 测试。

## 当前缺口（如实）

- 全量 `test:integration` 与 `test:security` 不在 GitHub CI；在本地按需运行。本地读数（较早期快照，非当前提交）：全量 `test:integration` 165/165 files、1445 passed / 1 skipped、约 18m21s；**当前提交上的 DB-backed 全套并未全绿**——统一账号-角色-权限模型改造后，`test:security` 固定清单里仍有若干 spec 停留在早期语义（visitor 需 MFA、默认注册角色改为 app-user 等），需在本地逐项修复后再作为「全套通过」的证据（详见该轮报告 / PR 说明）。
- `test:weapp`（真 DevTools）、mobile AVD tracked runner（`test:e2e:android:flow`）、Desktop Electron smoke 仍依赖本机 / 自托管环境，不在 GitHub Actions。其中 mobile AVD runner 已在本机 AVD 首跑 **6/6**（非 GitHub-hosted、非真机）；`test:weapp` 全量成功路径仍未见当前提交的新读数。
- `mobile` 是 Web admin 的 Pixel 7 布局 project，**不是** mobile-app 客户端的 AVD 测试。
- 真机、安装版、预发验证是发版前手工 checklist，不是每次 push 的自动门禁。
- `e2e:affected` 已接为 PR 非阻塞 `e2e-affected` job（只写 summary，不执行 E2E）。

## 相关

[测试总览](/content/testing/) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [E2E 与全量集成测试（本地运行）](/content/infrastructure/ci/e2e) ｜ [集成测试](/content/testing/integration-testing) ｜ [真机与真实运行时验证](/content/testing/real-device) ｜ [证据与视频归档](/content/testing/evidence) ｜ [如何新增 / 维护测试](/content/testing/how-to-add)
