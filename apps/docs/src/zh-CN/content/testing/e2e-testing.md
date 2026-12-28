---
docType: testing
owner: testing
---

# E2E 测试（Web / Desktop 共用）

> **读这一页能回答**：`apps/e2e` 一轮 run 的顺序；stack profile 与 Playwright project 的关系；封板、隔离、安全闸怎么工作；本地怎么按 profile 跑；怎么加一条 E2E。
> **权威边界**：操作手册是 `apps/e2e/README.md`，改代码必须守的规则是 `apps/e2e/AGENTS.md`；本页只写体系、入口与缺口，不复制全文。

## 全景：一轮 run 的固定顺序

`apps/e2e/scripts/run.ts` 是唯一编排入口。顺序是硬约束：

1. **抢锁**：全局 run 锁（一台机器同一时间一个全量 run）→ profile 锁（嵌套）。
2. **preflight**：`apps/e2e/scripts/preflight.ts` 检查 env、产物、端口、数据栈。
3. **基线决策**：`apps/e2e/scripts/baseline.ts` 在隔离库上 restore 封板或全量 prepare + seal。
4. **Redis 设备键对账**：`apps/e2e/scripts/redis-gc.ts`（只 SCAN + 精确 DEL，不 FLUSH）。
5. **stack-info**：写 `.e2e/<profile>/stack.json`（产物 mtime、端口等）。
6. **Playwright**：`playwright test` 按 project 跑 spec。

```bash
pnpm walnut e2e                 # 全量（default 面 + pages + journey；10 分钟级）
pnpm walnut e2e:default         # 日常：smoke + risk + network + mobile
pnpm walnut e2e:smoke           # smoke
pnpm walnut e2e:risk            # risk（不含 @network）
pnpm walnut e2e:network         # 只跑 @network（真实外网）
pnpm walnut e2e:affected -- --json   # 只打印受影响 project 计划（PR 的 e2e-affected job 用同一脚本）
```

## stack profile（库 / 端口 / 基线）与 Playwright project

**stack profile 与同名 project 1:1**；命名 profile 跑别的 project 会被 `run.ts` 按退出码 2 拒绝。`default` 是本地全量栈（库 `walnut_e2e`，403 根基线），其余 profile 各有独立库、端口、IP 段与基线目录：

| profile                               | 库               | 后端 / socket / 静态代理          | IP 段           | 基线目录    |
| ------------------------------------- | ---------------- | --------------------------------- | --------------- | ----------- |
| `default`（不设 `E2E_STACK_PROFILE`） | `walnut_e2e`     | 3001 / 3002 / 4173                | `127.0.{1,2}.*` | `.e2e/`     |
| `smoke` / `risk` / `network`          | `walnut_e2e_<p>` | 3101–3103 / 3011–3013 / 4181–4183 | 各自槽位        | `.e2e/<p>/` |
| `pages` / `journey`                   | `walnut_e2e_<p>` | 3104–3105 / 3014–3015 / 4184–4185 | 各自槽位        | `.e2e/<p>/` |

`mobile` **不是 stack profile**：它是 device profile（Pixel 7 视口 / UA），共用 `default` 栈、不占独立库 / 端口；`e2e:default` 把它和 smoke / risk / network 一起跑。E2E 只在本地按需运行（GitHub Actions 不再跑全链路 E2E）；按 profile 跑用 `pnpm walnut e2e --project=<profile>`。

## project 表（结构，不以本表计数）

| project       | spec 位置                                      | 依赖        | 本地运行方式                                      | 说明                                                                                     |
| ------------- | ---------------------------------------------- | ----------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `stack-setup` | `tests/setup/stack.setup.ts`                   | —           | 所有 project 前置                                 | 后端就绪 + admin 绑定 TOTP + root 权限                                                   |
| `auth-setup`  | `tests/setup/auth.setup.ts`                    | stack-setup | smoke / pages / journey                           | 真实 UI 登录（CAP + MFA）；不落 storageState                                             |
| `smoke`       | `tests/smoke`、`tests/system`                  | auth-setup  | `e2e:smoke` / `e2e:default`                       | 首页、缓存清理、菜单、角色、设置、用户 CRUD                                              |
| `risk`        | `tests/risk`                                   | stack-setup | `e2e:default` / `--project=risk`                  | 设备生命周期、CAP、认证矩阵、敏感操作、信任、IP、设备管理（排除 `@network`）             |
| `network`     | `tests/risk/device.spec.ts` 的 `@network` 子集 | stack-setup | `e2e:network` / `--project=network`               | 真实外网 `api.ip.sb`                                                                     |
| `mobile`      | `tests/mobile/layout.spec.ts`                  | stack-setup | `e2e:default` / `--project=mobile`                | Pixel 7 响应式布局回归；共用 default 栈                                                  |
| `pages`       | `tests/pages`                                  | auth-setup  | `--project=pages` / `E2E_STACK_PROFILE=pages`     | 全站页面可达链                                                                           |
| `journey`     | `tests/journey`                                | auth-setup  | `--project=journey` / `E2E_STACK_PROFILE=journey` | 锁屏、强踢、WebAuthn、权限可见性、角色切换、回收站、MFA 强制绑定、桌面一键登录等跨端旅程 |

精确用例数 / 标题以 `node node_modules/@playwright/test/cli.js test --list`（cwd `apps/e2e`）为准；文档不写易腐计数。

## 封板（baseline）：seal once / restore every run

- 封板三件套：`baseline.dump` + `baseline.manifest.json` + `baseline.credentials.json`，位于 `apps/e2e/.e2e/<profile>/`（default 在 `.e2e/` 根），gitignored。
- 清单记录 `profile` / `database` / `dataKey`（数据路径树哈希）/ dump 与 credentials 的 sha；restore 前逐个校验，profile 不匹配、dataKey 变了或数据路径有未提交改动 → 退出码 2，要求 `--rebuild-baseline`。
- 快照 = 迁移 + seed + 提升 root + CAP 放宽后的**库内数据**；运行时重置（`walnut_app` 口令、Redis 设置缓存、`.auth/credentials.json`）每轮重做，不写入快照。
- 基线按 `(profile, dataKey)` 分离：首次 miss 时自动全量 prepare + seal，之后 restore；迁移 / seed 改动后 dataKey 变化必然 miss。
- 改迁移或 seed 后必须 `pnpm --filter @walnut/e2e e2e -- --rebuild-baseline`；`E2E_SKIP_BASELINE=1` 只是本地排查基线用的逃生口（`run.ts` 读取：忽略基线、全量 prepare、不封板），不要写进任何 workflow。

## 真实协议与 helper

- **登录**：`lib/ui.ts#loginViaUI` 走真实 UI（CAP + MFA），`lib/protocol/client.ts` 是真实 fetch 协议客户端；协议登录与 UI 登录不能互相替代。
- **签名 / 设备**：E2E 使用真实 Sign v3（已登录 `sk1-`）/ v3-pre（未登录 / MFA-pending `pk1-`）、设备 RSA PoP、响应签（v3-only，无 v2 请求头）；protocol 客户端在 `lib/protocol/client.ts` 里登记 `pk1-`、按需懒登记 `sk1-`（`lib/protocol/sign-v3.ts`）；唯一的 `SIGN_USER_AGENT` 真源在 `lib/protocol/sign.ts`（`playwright.config.ts` 与 `newBrowserContext` 必须 import 同一份）。
- **设备 IP**：每个协议客户端 / 用例一个独立 `127/8` 地址（`uniqueLocalIp()`），`POST /system/device/initial` 每 realIp 限流；`bootstrap()` 撞 42900 会换地址重放。
- **TOTP**：`lib/totp-step.ts#freshTotpCode` 避免同一 30s 时间步重复用码；服务端 `claimTotpTimeStep` 防重放不削弱。
- **封包观测**：`captureEnvelopes` / `waitForEnvelope` 等 helper 统一断言真实 envelope；spec 不使用固定 `waitForTimeout`。
- **安全断言**：协议侧优先走真实登录拿 AT，不伪造 JWT / 会话；确需直接协议调用时带齐 `X-Sign-Ticket` 等一次性凭据。

## quarantine 与 flake

- `apps/e2e/quarantine.json` 是唯一 flake 例外清单；条目必须带稳定标题、owner、`reviewAt` 与 issue，过期会告警。
- **不用 `retries` 洗绿**：`workers: 1` / `retries: 0` / `fullyParallel: false` 是「看真话」的设计；flaky 先查隔离 / 时序 / 协议，再考虑 quarantine。
- 新 flake 先看当次运行的诊断 artifact（junit / results.json / 脱敏 backend.log / stack.json / baseline.manifest.json）。

## 运行方式（本地按需，不进 GitHub CI）

- GitHub Actions 不再运行全链路 E2E 与全量 `test:integration`：原 `e2e.yml`（`prepare` + 按 profile 的 matrix + `integration` job）不在仓库 workflow 中，PR CI 也不跑。运行边界与入口见 [E2E 与全量集成测试（本地运行）](/content/infrastructure/ci/e2e)。
- 本地按 profile 运行：`pnpm walnut e2e --project=<smoke|risk|network|pages|journey|mobile>`，或 `pnpm walnut e2e`（全量）/ `pnpm walnut e2e:default`（default 面）。命名 profile 用 `E2E_STACK_PROFILE=<profile>`，库 / 端口 / 基线目录互不重叠；同一台机器同一时间只允许一轮全量 run（全局锁）。
- profile 的矩阵口径不变：`smoke` / `risk` / `network` / `pages` / `journey` 是 stack profile，`mobile` 是 device profile（共用 `default` 栈）；一个 project 红不影响其余（本地逐个跑时自行排序）。
- 本地诊断文件：`junit.xml`、`results.json`、脱敏 `backend.log`、`stack.json`、`baseline.manifest.json` 留在 `apps/e2e/test-results/` 与 `.e2e/<profile>/`（gitignored）；trace / 截图 / HTML 报告留本机、不上传（GitHub artifact 上传已随 workflow 移除）。
- `e2e:affected` 计划仍作为 PR 非阻塞 `e2e-affected` job 写进 job summary（只做 git diff + 映射，不执行 E2E、不碰 DB）；`--json` 路径不 import `env.ts`，CI 里无需 install / build。
- 全量 `test:integration` 与 `test:security` / `test:server:e2e*` 同样在本地运行：`pnpm -C apps/server test:integration` / `test:security` / `test:server:e2e*`（隔离库 / Redis 逻辑库与 teardown 见 [集成测试](/content/testing/integration-testing)）。

## 怎么加一条 E2E

1. 先确认该断言应在哪一层：纯函数 / 组件 / API spec 能证明的，不写 E2E；跨进程接线或真实浏览器才写。
2. 把 spec 放进 `apps/e2e/tests/<project>/`；需要新 project 时同时改 `playwright.config.ts` 与（若需独立栈）`apps/e2e/scripts/stack-profiles.ts`。
3. 使用现有 fixture（`tests/fixtures.ts` 的设备 track / 清理、`lib/account-fixtures.ts` 的账号）与 `uniqueLocalIp()`；不要手写固定 IP / sleep / 手动 `cleanupDevices`。
4. 需要新 helper 放 `apps/e2e/lib/`（纯函数优先）并在同目录补单测；不要复制 server 的 supertest 客户端。
5. 本地跑定向：`pnpm --filter @walnut/e2e e2e -- --project=<project>`；改迁移 / seed 时加 `--rebuild-baseline`。
6. 若改 baseline / 锁 / 清理 / redact / stack 逻辑，补 `apps/e2e/{lib,scripts}/**/*.test.ts` 并跑 `pnpm --filter @walnut/e2e test`。

排障树与常见坑（端口占用、5433 / 6380 连不上、登录框不出来、40109 重复认证、缓存键改名）见 `apps/e2e/README.md` 与 `apps/e2e/AGENTS.md`，本页不复制。

## 相关

[测试总览](/content/testing/) ｜ [三套端测试架构与边界](/content/testing/architecture) ｜ [一推一测试](/content/testing/one-push-one-test) ｜ [证据与视频归档](/content/testing/evidence) ｜ [真机与真实运行时验证](/content/testing/real-device)
