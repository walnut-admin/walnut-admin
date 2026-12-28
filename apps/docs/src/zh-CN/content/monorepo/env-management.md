---
docType: reference
owner: monorepo
stability: iterating
stabilityReason: 环境治理随工具链调整，页内含轮次与日期注记，待收口后转稳定
---

# 环境变量加密管理

## 概述

Walnut Admin 是公开的 GitHub 仓库，但项目实际在运营——数据库密码、JWT secret、OAuth key、云服务 AK/SK 等敏感密钥不能暴露在仓库中。传统做法是 `.env.local` 放真实值、gitignore 掉、新成员入职手动发文件，效率低且容易泄露。

我们的方案：用 **dotenvx** 对 `.env` 文件做 ECIES 椭圆曲线加密（AES-256 + Secp256k1），每个变量值独立加密。密文直接提交 Git，团队成员只需一个私钥即可解密。

## 我们做了什么

### 1. 两层目录结构

```
walnut-admin/
├── .env.keys                                  ← gitignored（私钥，1Password 分发）
├── tooling/scripts/src/env/setup-env.ts       ← 加解密脚本（bin：walnut-setup-env，@walnut/scripts）
│
├── apps/admin/
│   ├── env-encrypted/     ← 加密后的真实值，文件内注释即模板（安全提交 Git）
│   └── env-local/         ← 明文真实值（gitignored，脚本生成）
│
└── apps/server/
    ├── env-encrypted/     ← 加密后的真实值，文件内注释即模板
    └── env-local/         ← 明文真实值
```

| 目录             | 内容                                   | 提交 Git?     | 谁生成                    |
| ---------------- | -------------------------------------- | ------------- | ------------------------- |
| `env-encrypted/` | `encrypted:...` 密文，文件内注释即模板 | ✅ 是（安全） | `pnpm walnut encrypt-env` |
| `env-local/`     | 明文真实值                             | ❌ 否         | `pnpm setup-env`          |

### 2. 多环境密钥

4 个 key 行：基础 `.env` 单独一行（无环境后缀，key 名为 `DOTENV_PRIVATE_KEY`），三个环境每行 2 个 key（同环境的 admin 和 server key 用逗号合并）：

```
.env.keys:
  DOTENV_PRIVATE_KEY="基础 .env 的 key"
  DOTENV_PRIVATE_KEY_DEVELOPMENT="admin的key,server的key"
  DOTENV_PRIVATE_KEY_PRODUCTION="admin的key,server的key"
  DOTENV_PRIVATE_KEY_STAGE="admin的key,server的key"
```

解密时 dotenvx 逐个尝试，哪个能解开就用哪个。

::: info 2026-08-09 encrypt 行为变更
`pnpm walnut encrypt-env` 每次对全部 7 个文件生成**全新密钥**，并从零重建 `.env.keys`
（基础 .env 1 行 + 每环境 2 个 key，**不会累积**历史密钥）。旧密钥立即作废，改完需将
新 `.env.keys` 同步到 1Password，并提交 `env-encrypted/` 到 Git。加密先在临时
目录完成、校验可解密后才原子替换正式文件，任一步失败都不会改动现有内容。
:::

### 3. 日常命令

```bash
pnpm setup-env            # 一键解密 env-encrypted/ → env-local/（根脚本）
pnpm walnut encrypt-env   # 修改 env-local/ 后重新加密（每次全量重建 .env.keys，旧密钥作废）
```

> **dotenvx CLI 从哪来**：`@dotenvx/dotenvx` 是 `@walnut/scripts` **自己的 dependency**（不再挂在根
> devDependencies 上）。`setup-env.ts` 从它的 `package.json#bin` 解析出 CLI 入口，用 `process.execPath`
> 以 argv 拉起——**不走 `npx`，也不经 shell**。原来的 `npx dotenvx` 形态依赖「cwd 的 node_modules 里恰好
> 能找到 dotenvx」，依赖一下沉就会**静默退化成联网下载**，而且在 Windows 上还要额外处理 `.cmd`。
> 排查见 `tooling/scripts/README.md`。

### 4. 前后端差异化

| 环境变量加载方式 | 前端（Vite）                                        | 后端（NestJS）                                            |
| ---------------- | --------------------------------------------------- | --------------------------------------------------------- |
| 时机             | 构建时静态替换（`import.meta.env.VITE_*`）          | 运行时加载（`@nestjs/config` + `ConfigModule.forRoot()`） |
| 影响缓存         | 是——`turbo.json` 声明了 `"env": ["VITE_*", "MODE"]` | 否——构建产物不包含 env 值                                 |
| 新增变量后       | 更新 `tooling/vite-config/src/env/` 中的 Zod schema | 更新 `libs/config/src/validation.ts`                      |

### 5. CI 用法（2026-08-08 起，2026-09-21 更新 secret 名）

CI（`.github/workflows/ci.yml`）复用同一套加解密流程：

1. 仓库 Settings → Secrets and variables → Actions 新增 **`ENV_KEYS`**，内容即本地 `.env.keys` 文件**全文**（多行，含各环境密钥行）。旧文档里的 `DOTENVX_KEYS_FILE` 已废弃；
2. 使用它的 job（`ci.yml` 的 `build`、`release.yml` 的 `images` / `desktop`、`deploy.yml`）先把 secret 绑到 **job 级 `env`**（变量名 `DOTENVX_KEYS`，值取 `secrets.ENV_KEYS`），再用 `env.DOTENVX_KEYS != ''` 判断是否执行 —— ⚠️ `secrets` 上下文不允许出现在 step/job 的 `if` 里，否则整个 workflow 被判 `Invalid workflow file`（启动即失败、0 个 job）。写法示例见 [CI/CD 与容器构建](./ci-cd.md) 的硬约束 §1；`ci.yml` 的 `openapi` job 不绑定 secret，只跑不需要数据库 / env 的 schema 漂移与契约检查。
3. 命中后走 composite action `.github/actions/decrypt-env`（ci / release / deploy 三处共用）：写入 `.env.keys` → `pnpm setup-env` 解密 → 立即 `rm .env.keys`；
4. 未配置 secret 时 admin 构建步骤自动跳过（server 构建无需 env，编译期不加载）。

`.env.keys` 本身仍 gitignore、经 1Password 团队共享——secret 与本地文件是同一份内容，轮换密钥后需同步更新。

### 6. 重链路的 env 绑定（本地运行，不进 GitHub Actions）

GitHub Actions 不运行全链路 E2E、全量 `test:integration`、迁移与 worker 冒烟（nightly workflow 与 `ci.yml` 的 DB-backed job 不在 CI 中；`openapi` job 只跑不需要数据库 / env 的 schema 漂移与契约检查），因此没有 workflow 侧的 env 绑定。本地按需跑 E2E、集成套件或 `pnpm walnut ci:local` 的 `migration-run` / `worker-smoke` 前先 `pnpm setup-env` 得到 `env-local`：admin 的 stage 构建要 `VITE_*`（zod fail-fast），后端 stage 要根密钥（OPAQUE / cookie / JWT）；硬约束与写法见上面 §5.2（`secrets` 不写进 `if`、解密后立即 `rm .env.keys`）。

它另有一套**不是 secret** 的固定明文：独立数据栈的端口 / 库名 / 凭据（5433 / 6380；库名默认 `walnut_e2e`，`E2E_STACK_PROFILE=<profile>`（`smoke` / `risk` / `network` / `pages` / `journey`）时为 `walnut_e2e_<profile>`），真源是 `apps/e2e/scripts/stack-profiles.ts`（profile 表）与 `apps/e2e/scripts/env.ts`（派生常量），本地 compose 照它对齐。基线 sealed once / restore 口径与切回见 [E2E 优化计划](../plans/e2e-optimization-plan.md) 的 P1-1 / P1-6 与 [E2E 测试](/content/testing/e2e-testing)。

## 没做什么 / 为什么

### admin 基础 `.env` 已纳入加密管理（2026-08-09 起）

admin 的基础 `.env`（无环境后缀）存放构建必填的 `VITE_*` 变量（`VITE_APP_TITLE`、`VITE_GA_ID`、`VITE_GOOGLE_CLIENT_ID`、`VITE_SERVER_STATIC_PUBLIC_KEY`、`VITE_SECONDS_*`）。此前它是 setup-env 不管理的本地明文文件（gitignored），CI 全新 checkout 构建时缺失这些变量而失败。现已由 setup-env 统一管理：`ENTRIES` 包含 `{ app: 'admin', env: '' }`，加密产物为 `apps/admin/env-encrypted/.env`，dotenvx 对其使用无后缀的 `DOTENV_PRIVATE_KEY` 密钥行。server 无基础 `.env`（ConfigModule 只按环境加载），仍只加密三个环境文件。文件内注释承担模板职责。

### 不把加密文件放在 monorepo 根目录

每个 app 有自己的 `env-encrypted/` 目录，而不是集中在根目录。原因是 admin 和 server 的部署方式完全不同、环境变量数量和敏感度也不同——分开管理更清晰。

---

## 注意事项

::: warning 禁止修改的密钥
以下密钥修改后会导致历史数据不可用（「关键密钥」清单以 `libs/config/README.md` 为准）：

- `AUTH_OPAQUE_SECRET` — OPAQUE 协议密钥
- `MFA_ENCRYPTION_KEY` — MFA 数据加密
- `RT_ENCRYPTION_KEY` — Refresh Token 加密
- `USER_ID_ENCRYPTION_KEY` — 用户身份加密
- `USER_ID_HASH_SALT` — 用户 ID 哈希盐
:::

::: info 2026-11-04 退役
`DEVICE_ID_ENCRYPTION_KEY` **已删除**：env 模板、dotenvx 密文、启动必填校验与类型声明同一批删干净。
它只当过「指纹 → device_id」的单向 HMAC 盐、从没加密过数据，B5 起设备 ID 由服务端随机签发后就是
0 个消费者 —— 所以不再属于「禁止修改的密钥」，而是根本不存在了。改造前后的来龙去脉见
`apps/server/libs/system/src/device/device-id.ts` 的注释。
:::

::: tip 2026-11-26：单文件重加密必须带着 `DOTENV_PUBLIC_KEY_*` 头
`dotenvx encrypt -f <file> -fk .env.keys` 对**没有** `DOTENV_PUBLIC_KEY_*` 头的明文会生成
**新的密钥对并追加进 `.env.keys`**（等于悄悄轮换环境主密钥）。只想轮换单个值时，要把原
密文解出的明文连同 `DOTENV_PUBLIC_KEY_*` 头一起喂回 encrypt（F2 轮换 `APP_COOKIE_SECRET`
的做法，见 2026-11-26 提交说明）；全量轮换走 `pnpm walnut encrypt-env`。
:::

::: tip 2026-11-26：值里不要有未加引号的 `#`
dotenv（`@nestjs/config`）对**未加引号**的值在第一个 `#` 处截断，而仓库里其它自写 env
解析器（E2E 的 `parseEnvFile`、seed / db 通道）是原样读取 —— 同一个 key 会被两边读成
不同的值。`APP_COOKIE_SECRET` 曾是一条含 `#` 的随机串（服务端一直用截断后的前缀签名，
E2E 为复现 40111 还专门复刻了那套截断解析），F2 已换成 64 位十六进制高熵串并删掉
E2E 的特殊分支。新增 / 轮换的值沿用「无 `#`」的口径，或用引号显式包住。
:::

::: info 2026-08-08 修复
production / stage 此前缺失 `USER_ID_ENCRYPTION_KEY` 与 `USER_ID_HASH_SALT`，已与 development 对齐补上并重新加密。
:::

::: info 后端运行路径
服务器必须从 `apps/server/` 目录运行，因为 `ConfigModule` 使用 `process.cwd()` 定位 `env-local/` 目录。
:::

::: warning 不要对正在使用的 `env-local/` 直接跑 `setup-env`
`pnpm setup-env` 会用 `env-encrypted/` 的解密结果**整体覆盖** `env-local/`。如果本地已经填了仓库里没有的值（例如微信 AppID / Secret 等只在本机联调用的凭据），覆盖后只能由 owner 从自己的来源重填。

需要解密时先备份 `apps/server/env-local/`，或在独立 worktree 里跑；覆盖前确认该目录没有未提交的本地修改。CI / 集成测试需要 `env-local` 时按既有流程解密，不需要把本机值提交回仓库。
:::

::: info Auth R1 的开关与 key ring 键
`AUTH_ADMISSION_MODE` / `AUTH_ADMISSION_COVERAGE_MANIFEST`、`JWT_*_KID` / `JWT_*_PREVIOUS_KEYS` 等键的默认值、生产口径与回滚方式见 [认证与会话](../backend/configuration.md) 与 [认证运维 Runbook](../backend/permissions/runbook.md)。生产长期值由仓库 `apps/server/env-encrypted/.env.production` 解密并随 `deploy.yml` 同步（每次部署覆盖服务器上的 `env/.env.production`）；改长期值用 dotenvx 单值加密并保留现有 `.env.keys`，不要用 `encrypt-env` 轮换全部密钥；临时观察 / 回滚走 Runbook 的限时豁免。`deploy.yml` 在解密后、上传前做生产 env preflight：正常发版只允许 `all` / `default-deny` + 非空 `AUTH_ADMISSION_COVERAGE_MANIFEST` + 未启用 `AUTH_ALLOW_OBSERVE_IN_PROD`；`observe` / `entry` 回滚须直接手动触发 `workflow_dispatch` 并勾选 `allow_auth_observe_exemption=true`（同时 env 满足 `AUTH_ALLOW_OBSERVE_IN_PROD=1` 且 mode 匹配）。后端 env 的单一注册表（分类 / 模板期望 / retired 账本）是 `apps/server/libs/config/src/env-registry.ts`，见 [ADR 0046](../adr/0046-backend-env-config-governance.md)。`旧准入强制开关` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS`、`AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*`、`AUTH_RT_REUSE_GRACE_SECONDS` / `AUTH_DEVICE_TRUST_DAYS`、cleanup 三个内部过渡 env（`AUTH_RT_RETENTION_DAYS` / `AUTH_LOG_RETENTION_DAYS` / `AUTH_CLEANUP_DRY_RUN`）、event-bus 两个调参 env（`AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS` / `AUTH_SOCKET_RECONCILE_INTERVAL_MS`）以及 `AUTH_EVENT_BUS_CHANNEL` / `INSTANCE_ID` / `APP_INSTANCE_ROLE` 已从代码、schema 与模板移除（2026-12-16 快照：91 条活跃 + 24 条 retired；运行期调参改由 Policy Center preview 族 / 代码默认提供，通道与实例身份改为派生 / 自动生成并在启动摘要打印，`AUTH_EVENT_BUS_ENABLED` 保留为应急 env；旧 env 按未知 env 忽略且不再打 warn）。
:::

---

## 关键文件

| 文件                                                                                                                                | 作用                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| [tooling/scripts/src/env/setup-env.ts](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/env/setup-env.ts) | 加解密脚本（`decrypt` / `encrypt` 子命令，经 `walnut-setup-env` bin 调用；归属于 `@walnut/scripts`，根 `scripts/` 目录已不存在） |
| [apps/admin/env-encrypted/](https://github.com/walnut-admin/walnut-admin/tree/main/apps/admin/env-encrypted)                        | admin 加密环境变量（注释即模板）                                                                                                 |
| [apps/server/env-encrypted/](https://github.com/walnut-admin/walnut-admin/tree/main/apps/server/env-encrypted)                      | server 加密环境变量（注释即模板）                                                                                                |
| [.env.keys](https://github.com/walnut-admin/walnut-admin/blob/main/.env.keys)（gitignored）                                         | 私钥，通过 1Password 分发                                                                                                        |

## 相关 ADR

- [ADR-0003: No `import.meta.env` / `process.env` defaults in shared code](/content/adr/0003-no-env-defaults.md)
- [ADR-0012: Frontend-Backend Toolchain Divergence](/content/adr/0012-toolchain-divergence.md)（Decision 2: Environment Variable Loading）
