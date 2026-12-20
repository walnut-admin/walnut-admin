---
docType: reference
owner: monorepo
---

# 三端闭环人工验证手册（Web 外部端 / 桌面端 / 小程序 DevTools）

> **定位**：把「真实后端 + 隔离 PG / Redis + 三端真实客户端」的手工闭环验证固化成一份可重复执行的工程手册：每端怎么起、怎么操作、日志与截图放哪、证据怎么对账，以及已知工具边界。
> **读者**：需要做发布前验收、鉴权 / Policy Center 回归、三端手工取证的主会话与后续 agent。
> **权威边界**：隔离夹具的代码真源是 [`apps/server/apps/api/test/server-e2e/helpers/setup.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/apps/api/test/server-e2e/helpers/setup.ts) 与 [`apps/docs/src/zh-CN/content/backend/testing.md`](../backend/testing.md)；桌面壳打包口径见 [`apps/desktop/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/desktop/README.md)；小程序链路见 [`apps/miniapp/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/miniapp/README.md)。本页只规定**手工验证的编排与留证**，不替代自动门禁。
>
> **建立日期**：2026-12-16 · **修订：2026-12-17（最终三端闭环证据与实测修正）**。本轮真实执行结果见文末
> 「本轮验证记录」§8；未执行的条目不填「通过」。最终证据位于 gitignored 的
> `verification-artifacts/2026-12-17-auth-closure/`（本机保留、不提交），旧轮次证据在 `round1/` 下。

## 一、目的与不可协商的证据规则

三端闭环验证要回答的不是「代码看起来对不对」，而是：**在真实后端、隔离数据、真实客户端环境下，用户路径能不能走通，并且留下可复核的证据**。

### 1.1 每个测试点必须三件套齐全

| 要素         | 必须写什么                                                                                                                                                                                        | 反例                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| **操作逻辑** | 前置状态、逐步操作（点击 / 输入 / 导航 / API / 页面方法）、预期结果                                                                                                                               | 只写「登录成功」               |
| **日志**     | 后端日志文件路径 + 关键行（错误码 / 请求路径 / 状态），以及对应端的客户端日志（浏览器 console、Electron main/renderer、DevTools console）；密码、token、cookie、OTP、ticket、TOTP secret 一律脱敏 | 只贴「无报错」或贴出原始 token |
| **截图**     | 实际落盘的图片路径 + 画面说明（页面 / 状态 / 关键控件）                                                                                                                                           | 「页面正常」但没有截图文件     |

**硬规则**：

1. **没有三件套，不得写「通过」**。缺任意一项只能记「阻塞 / 未取证 / 未采集（原因）」，不能把自动测试通过或肉眼看过当成闭环通过。
2. **日志是主证据**：后端日志证明服务端真的收到并处理了请求（状态码 / 业务码 / 授权判定 / 策略值），前端截图证明用户看到的状态，两者必须能互相解释。
3. **区分验证层级**，并在结果旁边标注：
   - **真实后端集成**：真实 NestJS 进程 + 隔离 PG / Redis + 客户端真实 HTTP 请求（Web / 桌面 / DevTools 真链路 e2e）。
   - **DevTools 自动化**：微信开发者工具 automator（模拟器，不是真机；`callPageMethod` / `page.data` 探针不等价于真实触摸）。
   - **手动 UI**：在浏览器 / Electron 窗口 / DevTools 模拟器里由人点击，截图与日志由工具或人工采集。
   - **mock / stub**：mock `wx.scanCode`、mock 请求、stub token 等只算局部验证，必须显式标注。
4. **结果枚举**：`通过` / `失败` / `阻塞` / `不适用`。失败必须附复现步骤与首个异常证据；阻塞写清缺什么。
5. **脱敏**：证据目录只留本机，原始日志与截图**不得提交进 git**，也不得放进公开位置。需要引用时只写脱敏摘要与路径指针。

### 1.2 推荐留存顺序

对每个测试点按「截图前 → 操作 → 等目标状态 → 截图后 → 日志摘录」在同一批次内完成，避免状态过期；短命态（toast、CAP 弹层、弹窗、倒计时）在同一调用里连拍。

## 二、安全与隔离（所有端共用）

### 2.1 永不触碰的边界

- **不碰 dev 数据库**：`DATABASE_PG_NAME` 指向的库（默认开发库）绝不能被写入、清理或 drop。
- **不碰 Redis DB 0**：dev 缓存固定在 DB 0；手工验证只用隔离逻辑库（1–15 中未被占用的一个）。
- **绝不执行 `FLUSHDB` / `FLUSHALL`**，也不做 `*` 全库清理；清理只按本轮前缀 / 本轮唯一标识 `SCAN` + `UNLINK`。
- **不改 `env-local/`**：隔离通过**进程环境变量**与 seed CLI 的 `--pg-db` / `--env-file` 覆盖，不复制、不改写 env 文件。
- **不把密钥 / 口令 / token 写进文档、日志摘录或截图**：测试口令只在本地 shell 变量和本地 env 中，文档与证据里用 `<redacted>` 替代。
- **截图避开真实账号资料、完整 token、完整二维码 ticket**：测试账号尽量用本地隔离库生成的一次性账号；截图前确认没有 DevTools / 网络面板暴露 Authorization 头。
- **`pnpm migration:run` 不能直接用于隔离库**：`data-source.cli.ts` 读取 `env-local/.env.development` 的 `DATABASE_PG_NAME`，不会吃进程环境变量覆盖；手工隔离请用下面的 TypeORM 脚本（与 `test:server:e2e` 的 Programmatic DataSource 同口径）。

### 2.2 生成一轮隔离身份

在仓库根用 Git Bash 设置（`VERIFY_RUN_ID` 每次重启换一个；`VERIFY_REDIS_DB` 选 1–15 中当前无其他 run 使用的 index）：

```bash
export VERIFY_RUN_ID="$(date -u +%Y%m%d%H%M%S)_manual_$$"
export VERIFY_DB="walnut_admin_manual_${VERIFY_RUN_ID}"
export VERIFY_REDIS_DB=14
export VERIFY_CACHE_PREFIX="WALNUT_CACHE_MANUAL_${VERIFY_RUN_ID}"
export VERIFY_HTTP_PORT=3300
export VERIFY_SOCKET_PORT=5199
export VERIFY_ARTIFACTS=".tmp/verification-artifacts/$(date -u +%Y%m%d)-${VERIFY_RUN_ID}"
mkdir -p "$VERIFY_ARTIFACTS/logs" "$VERIFY_ARTIFACTS/screenshots/web" \
  "$VERIFY_ARTIFACTS/screenshots/desktop" "$VERIFY_ARTIFACTS/screenshots/miniapp"

# 不要打印 env-local 内容；以下只检查冲突与前置
test -f apps/server/env-local/.env.development || { echo '先跑 pnpm setup-env'; exit 1; }
echo "本轮隔离：DB=$VERIFY_DB RedisDB=$VERIFY_REDIS_DB Prefix=$VERIFY_CACHE_PREFIX Artifacts=$VERIFY_ARTIFACTS"
```

> 端口 `3300 / 5199` 是桌面 `test:smoke`、小程序 `.env` 与 `auth-wasm.e2e.spec.ts` 共同约定的非 dev 端口（根 `pnpm dev` 用 3000 / 5173）。启动前确认这两个端口上跑的是**本轮隔离后端**而不是旧的 dev / 上次 run 进程：先 `curl` 健康探针并核对你自己的后端日志，不要在端口被旧进程占用时复用。

### 2.3 创建隔离 PG 库并跑迁移

先构建后端产物（需要 workspace 包 dist）：

```bash
pnpm exec turbo run build --filter=@walnut/server...
```

在 `apps/server` 目录下创建本轮库（只允许 `walnut_admin_manual_*`，拒绝等于 dev 库名）：

```bash
cd apps/server
DEV_PG_NAME="$(node --env-file=env-local/.env.development -e 'process.stdout.write(process.env.DATABASE_PG_NAME ?? "")')"
DEV_PG_NAME="$DEV_PG_NAME" DATABASE_PG_NAME="$VERIFY_DB" node --env-file=env-local/.env.development --input-type=module -e '
import { Client } from "pg"
const name = process.env.DATABASE_PG_NAME ?? ""
if (!name.startsWith("walnut_admin_manual_")) throw new Error("拒绝创建非 manual 前缀库：" + name)
if (name === process.env.DEV_PG_NAME) throw new Error("拒绝使用 dev 库：" + name)
const c = new Client({
  host: process.env.DATABASE_PG_HOST,
  port: Number(process.env.DATABASE_PG_PORT),
  user: process.env.DATABASE_PG_USER,
  password: process.env.DATABASE_PG_PASS,
  database: "postgres",
})
await c.connect()
try {
  const exists = await c.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])
  if (exists.rowCount === 0) await c.query(`CREATE DATABASE "${name.replaceAll("\"", "\"\"")}"`)
} finally { await c.end() }
'
```

跑迁移（TypeORM DataSource 显式连本轮库；migration 文件由 Node 24 原生类型剥离加载）：

```bash
cd apps/server
DEV_PG_NAME="$(node --env-file=env-local/.env.development -e 'process.stdout.write(process.env.DATABASE_PG_NAME ?? "")')"
DEV_PG_NAME="$DEV_PG_NAME" DATABASE_PG_NAME="$VERIFY_DB" node --env-file=env-local/.env.development --input-type=module -e '
import path from "node:path"
import { DataSource } from "typeorm"
const name = process.env.DATABASE_PG_NAME ?? ""
if (!name.startsWith("walnut_admin_manual_")) throw new Error("拒绝迁移非 manual 前缀库：" + name)
if (name === process.env.DEV_PG_NAME) throw new Error("拒绝迁移 dev 库：" + name)
const ds = new DataSource({
  type: "postgres",
  host: process.env.DATABASE_PG_HOST,
  port: Number(process.env.DATABASE_PG_PORT),
  username: process.env.DATABASE_PG_USER,
  password: process.env.DATABASE_PG_PASS,
  database: name,
  synchronize: false,
  migrations: [path.resolve(process.cwd(), "apps/api/migrations/*.ts")],
  logging: ["error"],
})
await ds.initialize()
try { await ds.runMigrations({ transaction: "each" }) } finally { await ds.destroy() }
'
```

### 2.4 播种参考数据与测试账号

`db:seed:pg` 走与部署相同的 CLI 通道，按主键 upsert（幂等）；`--pg-db` 只改库名，`--env-file` 指向本地 `env-local` 用于连接与 OPAQUE 密钥：

```bash
cd <仓库根>
# 先生成只存在于本机 shell 的临时口令（不要写进文档 / 截图 / 提交）
export VERIFY_ADMIN_PASSWORD="$(node -e 'console.log(`M-${crypto.randomUUID()}`)')"
SEED_ADMIN_PASSWORD="$VERIFY_ADMIN_PASSWORD" pnpm walnut db:seed:pg \
  --pg-db "$VERIFY_DB" \
  --env-file apps/server/env-local/.env.development \
  --admin admin
```

- seed 只提供 `admin` / `visitor` 两个演示账号**档案**（无口令凭证）与内置角色（`root` / `developer` / `admin` / `visitor` 等）；`--admin <userName> --password`（或 `SEED_ADMIN_PASSWORD`）会对已存在账号跑真实 OPAQUE 注册并自验。给其他已有账号建口令同理，换 `--admin` 的账号名即可。
- 需要 `developer` 账号时：先以 `admin` 登录管理端，在用户管理里创建 `developer` 并分配内置 `developer` 角色，再跑一次上面的 `db:seed:pg --admin developer` 给它建口令身份（CLI 只给已存在账号建凭证，不创建用户）。
- 需要 app realm 普通账号时：用小程序 OTP 注册流程新建（邮箱收码 / 从隔离 Redis 读码，见 §5）；或管理端创建后走 OTP 登录。
- 权限矩阵以 [`apps/server/db/seed/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/db/seed/README.md) 为准：`admin` 对 Policy Center 为只读 + simulate；`developer` 含 update / rollback；`visitor` 被 VisitorDeny 拒绝并显示只读提示；`root` 走全权限短路。

### 2.5 启动隔离后端（真实进程 + 独立日志）

在 `apps/server` 下用生产构建入口运行（与 `test:server:e2e` 同一条 `dist/apps/api/src/main.js` 路径；不读 dev 库 / DB0）：

```bash
cd apps/server
APP_PORT="$VERIFY_HTTP_PORT" \
SOCKET_SERVER_PORT="$VERIFY_SOCKET_PORT" \
DATABASE_PG_NAME="$VERIFY_DB" \
APP_REDIS_DB="$VERIFY_REDIS_DB" \
APP_CACHE_PREFIX="$VERIFY_CACHE_PREFIX" \
APP_TRUST_PROXY_HOPS=0 \
NODE_ENV=development \
APP_CORS_ALLOW_ORIGINS="https://127.0.0.1:3110" \
node --env-file=env-local/.env.development dist/apps/api/src/main.js \
  > "../$VERIFY_ARTIFACTS/logs/backend.log" 2>&1 &
echo $! > "../$VERIFY_ARTIFACTS/logs/backend.pid"

# 就绪探针（PG / Redis 都 up 才返回 200）
for i in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:$VERIFY_HTTP_PORT/health/ready" && break
  sleep 1
done
```

说明：

- `--env-file=env-local/.env.development` 把解密后的本地配置注入 `process.env`；**同名进程环境变量优先于 env 文件**（已实测），因此上面的覆盖真正生效。
- **日志路径模板**：上面示例重定向到 `$VERIFY_ARTIFACTS/logs/backend.log`（早期单目录共享模板）；2026-12-17 分端证据采用每端目录根 `web/backend.log`、`desktop/backend.log`、`miniapp/backend.log`，`logs/` 只放该端辅助日志，见 §6.1 注与 §8。按分端方式组织证据时把头两行改到 `<端>/backend.log` / `<端>/logs/backend.pid`。
- **`NODE_ENV=development` 用于小程序 DevTools 手工闭环**：`UserAgentMiddleware` 用 `isDev` 放行
  `wechatdevtools/` UA；不带该环境变量时 DevTools 请求会被 `isbot` 判为 bot，`/auth/capabilities`
  等返回 40608（实测）。Web 端 / Desktop 端可使用 development 或按构建环境；**生产不可暴露 dev**。
- **`APP_CORS_ALLOW_ORIGINS` 用于手工 HTTPS 代理源**：当 admin dev 起在 `https://127.0.0.1:3110`
  （Vite HTTPS + 代理到 HTTP 后端）时，`AuthRequestOriginGuard` 会因 3110 不在默认白名单且代理后协议 /
  Origin 不一致而把 `POST /auth/signout` 拒为 40000（实测）。手工环境把
  `APP_CORS_ALLOW_ORIGINS=https://127.0.0.1:3110` 传给后端（或让代理保持同源 / 对齐协议），并同步检查
  `refresh` 等 Origin 守卫端点；生产同域 / 桌面 loopback 注入信号不受影响。
- 不要设置 `WORKER_STANDALONE=true`，除非你确实另起了 worker；否则 API 会让出 cron / bootstrap 预热。若只想复刻 `test:server:e2e` 的最小副作用，可额外加 `WALNUT_ADMIN_BOOTSTRAP_TASKS=off`，但记录该标注。
- **健康探针在根路径 `/health/ready`、`/health/live`**；loopback `/api` 反代会把请求拼到
  `/w/v1`（因此 `http://127.0.0.1:<loopback>/api/health/ready` 会 40400，见 §4.3）；核对后端就绪请直接
  curl 根探针，不要用 loopback 的 `/api` 反代路径。
- 需要与 `auth-wasm.e2e.spec.ts` 联跑时，把 `APP_CACHE_PREFIX` 改为默认 `WALNUT_CACHE` 再启动（原因见 §5.3；此时隔离仍由 `APP_REDIS_DB` 与 `DATABASE_PG_NAME` 保证），或另起一个只给该用例用的后端实例。
- 后端日志本身可能含授权审计信息，**只在本机使用**；证据摘录前逐行脱敏（见 §2.7）。

### 2.6 Redis 隔离检查与清理（无 FLUSH）

启动前后做**只读**探针：确认 DB 0 键数不变、隔离库是本轮独占。清理只删本轮前缀 / 本轮键：

```bash
# 只读：DB0 键数（前后应一致）与隔离库键数（不要打印键名 / 值）
VERIFY_REDIS_DB="$VERIFY_REDIS_DB" node --env-file=apps/server/env-local/.env.development --input-type=module -e '
import { createClient } from "redis"
const base = {
  socket: { host: process.env.APP_REDIS_HOST, port: Number(process.env.APP_REDIS_PORT) },
  password: process.env.APP_REDIS_PASS || undefined,
}
const dev = createClient({ ...base, database: 0 })
const iso = createClient({ ...base, database: Number(process.env.VERIFY_REDIS_DB) })
await dev.connect()
await iso.connect()
console.log({ devDb0: await dev.dbSize(), isolatedDb: Number(process.env.VERIFY_REDIS_DB), isolatedSize: await iso.dbSize() })
await dev.quit()
await iso.quit()
'
```

> **不要**用 `FLUSHDB` / `FLUSHALL` 或 `*` 清理任何库；清理用 SCAN + UNLINK 匹配本轮前缀。

清理 Redis（只删本轮前缀；需要默认前缀场景则改为按本轮唯一 email / deviceId / userId 定位，仍禁止通配全库）：

```bash
node --env-file=apps/server/env-local/.env.development --input-type=module -e '
import { createClient } from "redis"
const prefix = process.env.VERIFY_CACHE_PREFIX ?? ""
if (!prefix.startsWith("WALNUT_CACHE_MANUAL_")) throw new Error("拒绝清理非本轮前缀：" + prefix)
const c = createClient({
  socket: { host: process.env.APP_REDIS_HOST, port: Number(process.env.APP_REDIS_PORT) },
  password: process.env.APP_REDIS_PASS || undefined,
  database: Number(process.env.VERIFY_REDIS_DB),
})
await c.connect()
try {
  for await (const keys of c.scanIterator({ MATCH: `${prefix}*`, COUNT: 200 })) {
    if (keys.length > 0) await c.unlink(keys)
  }
} finally { await c.quit() }
'
```

### 2.7 清理本轮后端与 PG 库

```bash
# 1) 停后端进程（确认 PID 是本轮的）
kill "$(cat "$VERIFY_ARTIFACTS/logs/backend.pid")" 2>/dev/null || true

# 2) drop 本轮库：必须 manual 前缀，且绝不能等于 env-local 的 DATABASE_PG_NAME
cd apps/server
DEV_DB="$(node --env-file=env-local/.env.development -e 'process.stdout.write(process.env.DATABASE_PG_NAME ?? "")')"
VERIFY_DB_GUARD="$VERIFY_DB" DEV_DB_GUARD="$DEV_DB" node --env-file=env-local/.env.development --input-type=module -e '
import { Client } from "pg"
const name = process.env.VERIFY_DB_GUARD ?? ""
const dev = process.env.DEV_DB_GUARD ?? ""
if (!name.startsWith("walnut_admin_manual_")) throw new Error("拒绝 drop 非 manual 前缀库：" + name)
if (name === dev) throw new Error("拒绝 drop dev 库：" + name)
const c = new Client({
  host: process.env.DATABASE_PG_HOST,
  port: Number(process.env.DATABASE_PG_PORT),
  user: process.env.DATABASE_PG_USER,
  password: process.env.DATABASE_PG_PASS,
  database: "postgres",
})
await c.connect()
try { await c.query(`DROP DATABASE IF EXISTS "${name.replaceAll("\"", "\"\"")}" WITH (FORCE)`) }
finally { await c.end() }
'
```

清理完成再跑一遍 §2.6 的只读探针：隔离库键数应回到基线，DB 0 键数前后一致；本轮库已不存在。

## 三、Web 外部端（Browser Use + 真实后端）

### 3.1 前置与启动

- 隔离后端已按 §2 起在 `3300 / 5199`，日志落在 `$VERIFY_ARTIFACTS/logs/backend.log`（早期单目录模板路径；2026-12-17 分端证据改为每端目录根 `web/backend.log`、`desktop/backend.log`、`miniapp/backend.log`，见 §6.1 注）。**若 admin dev 使用
  HTTPS `https://127.0.0.1:3110`，后端启动时需带 `APP_CORS_ALLOW_ORIGINS=https://127.0.0.1:3110`**
  （否则 signout / refresh 的 Origin/Referer 校验返回 40000；见 §2.5 与 §8 验证记录）。
- 管理端开发服务器（推荐；改 admin 源码后即时生效）：

```bash
cd <仓库根>
ADMIN_DEV_READY_URL="http://127.0.0.1:$VERIFY_HTTP_PORT/health/ready" \
VITE_PORT=3110 \
VITE_PROXY='[[1,"/api","http://127.0.0.1:3300/w/v1"],[1,"/socket","http://127.0.0.1:5199","/walnut-path","walnut-namespace"]]' \
pnpm --filter @walnut/admin dev \
  > "$VERIFY_ARTIFACTS/logs/admin-dev.log" 2>&1 &
echo $! > "$VERIFY_ARTIFACTS/logs/admin-dev.pid"

# 等 Vite 就绪后再打开 https://127.0.0.1:3110/（vite-plugin-mkcert 自签证书，浏览器/驱动需忽略证书错误）
```

要点：

- `VITE_*` 进程环境变量会覆盖 `apps/admin/env-local/.env.development`（已用 `loadEnv` 实测）；`ADMIN_DEV_READY_URL` 把 `wait-backend-ready.ts` 从默认 3000 改指本轮后端。
- 默认 `VITE_PROXY` 指向 3000 / 5173；不改会被带到 dev 后端，**等于没隔离**。
- 手工闭环若用 Playwright 驱动真实 Chrome，需设置 `ignoreHTTPSErrors: true`、显式 Chrome UA，并处理页面登录后
  自动弹出的 driver.js 新手引导遮罩（用可见按钮走完，不做 JS 注入）。
- 若要验**生产构建**：`pnpm --filter @walnut/admin build` 产出 `apps/admin/dist` 后，必须经具备 `/api` → `/w/v1`、`/socket` → `/walnut-path` 反代的边缘或桌面 loopback 提供访问（`vite preview` 自身没有 `/api` 代理）；同时记录宿主进程日志。日常手工闭环以 dev server 为首选。

### 3.2 Browser Use 工作流与截图

外部 Web 的交互与截图主证据用 **Browser Use**（ZCode 主会话的 `mcp__node_repl__js` + `browser-use:control-browser` / `browser-use:web-gui-tester` skill）：

1. 每个 `js` cell 先执行 `control-browser` 的 bootstrap（从 `process.env.ZCODE_PLUGIN_ROOT` 解析插件根下的 `browser-client.mjs`，调用 `setupBrowserRuntime`），再按目标 URL 选后端（本地页面用 `agent.browsers.getForUrl('http://127.0.0.1:3110/')` 或用户指定浏览器）。
2. 操作批次前先 `await browser.tabs.list()` 并验证 tab；用 `tab.playwright.domSnapshot()` 读取页面事实，再按 snapshot 里的 role / name / `data-testid` 构造定位器，不猜选择器。
3. 每次交互用定位器终端方法完成，例如 `getByTestId('login-username').fill(...)`、`getByTestId('login-password').fill(...)`、`getByTestId('login-submit').click()`；定位器不唯一先收紧 scope，找不到就重新 `domSnapshot()`，不要猜选择器硬试。
4. 每次 `goto` 后显式 `await tab.playwright.waitForLoadState({ state: 'domcontentloaded' })`。
5. 截图必须**同时落盘并 emit**（同一个 JS cell 内）：

```js
const { writeFile } = await import('node:fs/promises')
const png = await tab.screenshot({ fullPage: true })
await writeFile(artifactPath, png)
nodeRepl.emitImage(png)
```

- 若 runtime 直接返回了持久化 artifact 路径（例如 `Browser screenshot saved to: ...`），把该文件复制/移动到 `$VERIFY_ARTIFACTS/screenshots/web/<case-id>.png` 并记录实际路径；不要凭空编造路径。
- 截图命名：`web-<场景>-<序号>-<状态>.png`，例如 `web-login-01-form.png`、`web-policy-03-save.png`。

**日志采集（Browser Use 的能力边界）**：

- Browser Use 当前没有 console / network 监听 API（其 API 清单只有 DOM snapshot、截图、video recording 等）。后端日志照常从 `backend.log` 取；浏览器 console / network 日志用以下任一方式补齐，并在 evidence 里写明来源：
  1. **推荐**：同一隔离环境下开一个本地 Playwright 只读日志观察脚本（复用 `@playwright/test` 的 Chromium），监听 `console` / `pageerror` / `requestfailed`，把输出写到 `$VERIFY_ARTIFACTS/logs/web-console.log`；交互与截图主证据仍由 Browser Use 产生，两边共用同一隔离后端与同一账号。
  2. 或手工打开浏览器 DevTools 的 Console 面板，截图保存为 `screenshots/web/console-<case>.png`，并在日志列注明。
  3. 若两者都无法执行，日志列写「浏览器 console 未采集（Browser Use 无监听 API）」，**该测试点不得标记为三件套齐全的通过**。
- 不要为了补日志把可执行 JS 注入到被测页面；`tab.playwright.evaluate` 只做只读取值。

**已知 Browser Use / IAB UA 限制（实测）**：ZCode In-app Browser 的 UA 含
`ZCode/... Electron/...`，会被隔离后端的 `WalnutAdminGuardSecurity` 识别为 `browser=Electron` 并返回
**40602**。安全策略 / UA 白名单不应为此改动；遇到时**回退到 Playwright + 本机真实 Chrome（显式 Chrome UA
`Mozilla/5.0 (...) Chrome/158.0.0.0 Safari/537.36`）**，并保留 Browser Use 作为可选交互入口（若其后端不是 IAB
UA）。验证证据需写明实际驱动（与 §8 一致）。

### 3.3 Web 场景清单与观察点

| 场景                                            | 操作逻辑                                                                                                                                                         | 预期与关键日志                                                                                                                       | 截图 / 日志方案                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| 登录页能力与表单                                | 打开首页 → 看登录 tabs（OPAQUE / 邮箱 / 短信 / QR 按能力显示）→ 截图                                                                                             | `GET /auth/capabilities` 20000；页面无白屏                                                                                           | `web-login-01-capabilities.png`；backend + admin-dev                      |
| OPAQUE 登录（含 CAP）                           | 在账号 tab 填 `login-username` / `login-password` → 出现 `cap-widget` 时点击求解 → 提交                                                                          | `POST /auth/opaque/user/login/start` 与 `/finish` 20000；CAP 相关 40116/40117 后重试成功；进入首页                                   | `web-login-02-opaque-home.png`；backend 日志含 finish 成功行              |
| OTP 登录                                        | 切邮箱 tab → 输邮箱 → 获取验证码 → 从隔离 Redis 读本轮 OTP（`${APP_CACHE_PREFIX}_AUTH:VERIFY_CODE:visitor:login:<identifier>`，不要打印）→ 填码并同意协议 → 提交 | `POST /auth/otp/send` 与 `/verify` 20000；错码 40000；成功进入首页                                                                   | `web-login-03-otp.png`；backend 日志 + 浏览器日志                         |
| 扫码登录 / 确认                                 | 切 QR tab → 截图二维码与 6 位短码 → 轮询 `ATTACHED` → 用另一会话（同域 admin 或小程序）确认 → 回到 Web 点进入                                                    | create/status/scan/confirm/exchange 链路 20000；ticket 不进 URL / storage / 日志摘录；50301 时不渲染二维码                           | `web-qr-01-ticket.png`、`web-qr-02-approved.png`；backend 日志（脱敏）    |
| 自助改密（`/app/self-service` 或 `/me` 安全页） | 进自助页 → 口令卡触发改密 / OTP 初始化 → 提交 → 回登录页重新登录                                                                                                 | `opaque/password/status`、改密 / 设置接口成功；改密后旧会话失效 / 重新登录成功；弱口令与错误旧口令有明确提示                         | `web-self-pass-01-before.png`、`web-self-pass-02-done.png`；backend 日志  |
| Policy Center 目录与有效值                      | 用 admin / developer 打开策略中心 → Catalog tab → 按 key / realm / clientType 筛选 → 切换分组方式                                                                | `/system/policy-center/catalog` 与 `/effective` 20000；`admin` 显示只读标识、可 simulate；`visitor` 显示访客只读提示且无被拒请求堆积 | `web-policy-01-catalog.png`；backend 日志；权限点错误码                   |
| Policy Center 策略族编辑与版本冲突              | developer 打开某可编辑策略族 → Edit → 改值 → 填 reason（长度约束）→ 保存；再用并发旧版本提交一次                                                                 | 保存成功且有 audit / revision；旧 `expectedVersion` 冲突提示并刷新（409 类受控错误）；`admin` 的保存按钮不可用 / 被拒                | `web-policy-02-edit.png`、`web-policy-03-conflict.png`；backend 日志      |
| Policy Center 历史 / 回滚                       | Revisions tab → 查看 revision 详情 / diff → 选一条执行 Rollback（填 reason / expectedVersion）                                                                   | 回滚后有效值回到目标版本并生成新 revision；`admin` 无 rollback 权限按钮禁用 / API 拒绝                                               | `web-policy-04-revisions.png`、`web-policy-05-rollback.png`；backend 日志 |
| Policy Center 模式 / 限时例外                   | developer 在 Modes tab 对 `observeAllowed` 策略切 observe / enforce 并设过期时间；Exceptions tab 查看限时例外计数与条目                                          | 模式更新成功且目录 effective 反映；到期回落 enforce；`admin` 不可改 mode；只读/到期标签正确                                          | `web-policy-06-modes.png`、`web-policy-07-exceptions.png`；backend 日志   |
| Policy Center 仿真干跑                          | Simulate tab 填各 section JSON（如 `clientPolicies` patch）→ 运行仿真 → 看变更前后表                                                                             | `/system/policy-center/simulate` 20000；不写库；输入非法有校验错误；无 simulate 权限被禁用 / 拒绝                                    | `web-policy-08-simulate.png`；backend 日志                                |
| 边界与错误态                                    | 未登录访问受保护页被重定向登录；`visitor` 访问管理面；backend 停掉后刷新页面（可复现 502 / 错误态）；长 reason / 非法 JSON / 重复提交                            | 受控错误码 / 提示文案；无假成功；后端日志有对应请求与错误码                                                                          | 每态一张截图；backend 日志（记录停进程时间点）                            |
| 登出与会话刷新                                  | 退出登录 → 回登录页 → 受保护页不可回退；重新登录；等待 / 触发 AT 刷新（受保护请求 40120 后自动 refresh 重放）                                                    | 登出后 AT 不可再用；refresh 轮换成功；旧 RT 重用被拒（受控错误）；无残留会话页可进                                                   | `web-session-01-logout.png`；backend 日志                                 |

> 具体可见文案来自服务端语言包，可能随 seed 更新；操作时以 `domSnapshot` 的真实可访问名称为准，不要把这里的描述当 CSS 选择器。稳定测试锚点：登录表单 `login-username`、`login-password`、`login-submit`，找回口令 `forget-identifier`、`forget-verify-code`、`forget-send-code`、`forget-new-password`、`forget-new-password-confirm`、`forget-submit`，扫码确认页 `qr-confirm-realm`。

### 3.4 Web 证据对账表模板

见 §6 表格模板；每个测试点必须同时填后端日志路径 + 关键行、浏览器日志来源、截图路径。

## 四、桌面端（Electron + Playwright + 真实 NSIS 安装链）

桌面端有两条必须分开记账的链路：**开发态 Electron 启动**（`test:smoke` / 自定义 `_electron`）与**打包态安装 / 未打包 exe 启动**（`dist:pack` → NSIS 安装 → 安装目录 / `win-unpacked`）。**只有真正执行过的链路才能写通过**；本轮是否执行 NSIS 安装以文末记录为准。

### 4.1 构建 admin dist 与桌面三段产物

```bash
cd <仓库根>
pnpm --filter @walnut/admin build
pnpm --filter @walnut/desktop build
```

- 打包：`pnpm --filter @walnut/desktop dist:pack`（等价 `electron-vite build && electron-builder --win --publish never --config build/electron-builder.yml`）。
- 首次打包会下载 Electron / NSIS / 7zip 资源；网络受限时只在命令环境设置镜像（例如 `ELECTRON_MIRROR`、`ELECTRON_BUILDER_BINARIES_MIRROR`），不要写进仓库配置。
- 记录打包日志到 `$VERIFY_ARTIFACTS/logs/desktop-dist-pack.log`，并确认出现 `[desktop/fuses] 已烧制并校验 ...` 行（若失败，安装包不完整）。

### 4.2 NSIS 安装器与未打包目录

`dist:pack` 在 `apps/desktop/release/` 产出（该目录已 gitignore）：

- `WalnutAdmin-<version>.exe`：NSIS assisted 安装器（按用户安装、可改安装目录、创建桌面 / 开始菜单快捷方式、`runAfterFinish: true`）。
- `WalnutAdmin-<version>.exe.blockmap` 与 `latest.yml`：自动更新资产（本地验证不发布）。
- `win-unpacked/`：未打包目录，可直接运行 `Walnut Admin.exe`。

**实际 NSIS 安装步骤（必须记录每一步截图 / 日志）**：

1. 双击或命令行运行 `apps/desktop/release/WalnutAdmin-<version>.exe`；遇到 SmartScreen（未签名）按 `apps/desktop/README.md` 放行步骤操作，并截下提示与放行页。
2. assisted 安装器选择**专用测试目录**（例如 `D:\walnut-verify\installed`，避免污染正式安装）；记录实际安装目录。
3. 安装完成后核对：安装目录内有 `Walnut Admin.exe`、`resources/admin/dist/index.html`、`resources/app.asar`、`resources/app-update.yml`（打包态路径）；桌面 / 开始菜单快捷方式出现；卸载器存在（通常为安装目录下的 `Uninstall Walnut Admin.exe`，以实际为准）。
4. 可选静默安装（不替代人工截图证据；是否支持以本机 electron-builder NSIS 版本为准）：`apps/desktop/release/WalnutAdmin-<version>.exe /S /D=D:\walnut-verify\installed`（`/D=` 放最后；`runAfterFinish` 可能自动拉起应用，需要时先关掉）。**不要把静默安装当成已验证的结论**，执行后同样要核对安装目录并截图 / 记录日志。
5. 卸载清理：关闭应用后运行安装目录中的卸载器（可尝试 `/S` 静默卸载），核对快捷方式与安装目录移除；`deleteAppDataOnUninstall: false` 意味着 `%APPDATA%\Walnut Admin` 下的用户数据（含持久化分区会话 / 设备密钥）可能保留——测试目录可显式记录后清理，**不要**误删非测试环境的同一路径。

### 4.3 启动已安装 / 未打包应用并接隔离后端

使用进程环境变量把 loopback 反代指向本轮隔离后端（打包态默认指向生产演示站，必须覆盖）：

```bash
export DESKTOP_BACKEND_ORIGIN="http://127.0.0.1:$VERIFY_HTTP_PORT/w/v1"
export DESKTOP_SOCKET_ORIGIN="http://127.0.0.1:$VERIFY_SOCKET_PORT/walnut-path"

# 未打包目录（或把路径换成上面的实际安装目录，如 D:\walnut-verify\installed）
cd apps/desktop/release/win-unpacked
DESKTOP_BACKEND_ORIGIN="$DESKTOP_BACKEND_ORIGIN" \
DESKTOP_SOCKET_ORIGIN="$DESKTOP_SOCKET_ORIGIN" \
"./Walnut Admin.exe" --remote-debugging-port=9333 \
  > "../../../../$VERIFY_ARTIFACTS/logs/desktop-main.log" 2>&1 &
echo $! > "../../../../$VERIFY_ARTIFACTS/logs/desktop-app.pid"
```

- 安装目录下的启动同理：`DESKTOP_BACKEND_ORIGIN=... DESKTOP_SOCKET_ORIGIN=... "<安装目录>/Walnut Admin.exe" --remote-debugging-port=9333 > .../logs/desktop-main.log 2>&1 &`。
- 2026-12-16 实测：NSIS 0.2.8 静默安装到 `D:\walnut-verify\installed`（`WalnutAdmin-0.2.8.exe /S /D=...`，安装目录含
  `Walnut Admin.exe` / `resources/admin/dist/index.html` / `resources/app.asar` / `resources/app-update.yml` /
  `Uninstall Walnut Admin.exe`）；本机 47821 被占用时实际绑定 **`47822`**（日志 `port=47821 skipped reason=in-use`）。
  不要把 47821 写死，始终以 `desktop-main.log` 的 `[desktop/loopback]` 行为准。
- `DESKTOP_LOCAL_API=0` 可验证发现面关闭降级（`/v1/desktop/**` 404，页面走随机端口）；`DESKTOP_LOCAL_PORTS` 可验证固定端口顺延（默认候选见 `@walnut/contract` 的桌面 ports 契约）。主进程日志里的 `[desktop/loopback]` / `[desktop]` 行是端口与静态根的直接证据。
- 只看 **main 进程 stdout/stderr** 不够：还要 renderer console（见 §4.4/§4.5）与 Playwright trace / 截图。

**loopback 自检（每条都要日志 + 截图或请求摘要）**：

```bash
# 静态页 / SPA fallback / 本地发现面（默认固定端口，实际端口看 desktop-main.log 的 [desktop/loopback] 行）
curl -i "http://127.0.0.1:47821/"
curl -i "http://127.0.0.1:47821/desktop-smoke/route"
curl -i "http://127.0.0.1:47821/v1/desktop/hello"
# 反代：/api → 后端 /w/v1；/socket → socket.io 轮询 / upgrade
curl -i "http://127.0.0.1:47821/api/auth/capabilities"
```

> 端口被占用时实际绑定可能是 `47822` / `47823` 或按契约顺延 / 降级随机端口；以 `desktop-main.log` 的 `[desktop/loopback]` 行为准，不要硬编码假设。
>
> **健康探针不要经 loopback `/api` 测**：桌面 loopback 把 `/api` 剥掉后拼到带路径的
> `DESKTOP_BACKEND_ORIGIN`（如 `http://127.0.0.1:3301/w/v1`），所以
> `GET http://127.0.0.1:<loopback>/api/health/ready` 会落到 `/w/v1/health/ready` 返回 40400（实测），
> 而后端根探针 `GET http://127.0.0.1:3301/health/ready` 才是 200 `{"status":"ok","checks":{"pg":"up","redis":"up"}}`。
> 验证 loopback 反代请用真实业务路径（如壳页面签名请求 `/api/auth/capabilities` 20000；裸 curl 因安全守卫
> 可能 40608，属预期）；健康检查直接打根探针。`/v1/desktop/**` 是本地发现面，不经反代。

### 4.4 开发态 Electron + Playwright（`test:smoke` / 自定义 `_electron`）

已有自动冒烟（真实后端 + 真 Electron 窗口 + CAP / MFA）：

```bash
# 前置：apps/admin/dist 已构建；隔离后端已在 3300 / 5199（否则 Playwright 的 webServer 会自己起，
# 此时必须把下面的隔离 env 一并导出，避免它连 env-local 的 dev 库 / Redis DB0）
export DATABASE_PG_NAME="$VERIFY_DB"
export APP_REDIS_DB="$VERIFY_REDIS_DB"
export APP_CACHE_PREFIX="$VERIFY_CACHE_PREFIX"

DESKTOP_SMOKE_USER=admin \
DESKTOP_SMOKE_PASSWORD="$VERIFY_ADMIN_PASSWORD" \
pnpm --filter @walnut/desktop test:smoke \
  > "$VERIFY_ARTIFACTS/logs/desktop-smoke.log" 2>&1
```

要点：

- `playwright.config.ts` 的 `webServer.reuseExistingServer: true`：若 3300 已有服务，会直接复用；**必须确认那是本轮隔离后端**（日志 / PID），否则测试会打到旧进程或 dev 库。
- `test:smoke` 首次绑定 MFA 会把 TOTP secret 写进 `apps/desktop/.smoke/totp-secret.txt`（gitignored，仅本机）；重跑若账号已绑定需设 `DESKTOP_SMOKE_TOTP_SECRET` 或清隔离库重来。
- 覆盖：loopback 静态 / history fallback → `/api` 反代 OPAQUE 登录 → MFA → `/socket` 轮询 + WebSocket upgrade → `desktop.getVersion/getEnvironment`。
- 该配置 `trace: 'retain-on-failure'`，trace 落 `apps/desktop/test-results/`（含请求头 / 响应体，属于敏感证据，只留本机、不提交）。要拿到每个测试点的截图与 console，使用下面的自定义脚本或 CDP 附着（测试本身默认不逐步截图）。

**自定义 `_electron` 证据脚本**（放本地临时文件，例如 `.tmp/desktop-driver.ts`，由 `pnpm --filter @walnut/desktop exec node .tmp/desktop-driver.ts` 执行；不要把脚本 / 产物提交）：

```ts
import { appendFileSync } from 'node:fs'
import { _electron as electron } from '@playwright/test'

const log = (line: string) => appendFileSync(process.env.VERIFY_LOG ?? 'desktop.log', `${line}\n`)
const app = await electron.launch({
  args: [process.cwd()],
  cwd: process.cwd(),
  env: {
    ...process.env,
    DESKTOP_BACKEND_ORIGIN: 'http://127.0.0.1:3300/w/v1',
    DESKTOP_SOCKET_ORIGIN: 'http://127.0.0.1:5199/walnut-path',
  },
})
app.on('console', (msg) => log(`[main:${msg.type()}] ${msg.text()}`))
const page = await app.firstWindow()
page.on('console', (msg) => log(`[renderer:${msg.type()}] ${msg.text()}`))
page.on('pageerror', (err) => log(`[renderer:pageerror] ${err.message}`))
await page.waitForLoadState('domcontentloaded')
await page.screenshot({ path: process.env.VERIFY_SHOT ?? 'desktop-01.png', fullPage: true })
await app.close()
```

### 4.5 打包态 / 安装态用 CDP + Playwright 取证（fuse 限制）

打包产物经 `afterPack` 关闭了 `EnableNodeCliInspectArguments`（即 `--inspect` 被 fuse 禁用），而 Playwright 的 `_electron.launch` 会注入 `--inspect=0` 与 `--remote-debugging-port=0` 来连主进程。因此：

- **开发态 Electron 二进制**（`test:smoke` / 自定义 `_electron`）走 `_electron.launch`。
- **打包态 / 已安装 exe** 不要依赖 `_electron.launch` 连主进程；用 §4.3 的 `--remote-debugging-port=9333` 启动，再用 Playwright `chromium.connectOverCDP` 附着到渲染页（2026-12-03 计划记录中对 `win-unpacked` 的 0.1.24 用过 CDP 连接；本轮是否复验以文末记录为准）：

```ts
import { appendFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

const logPath = process.env.VERIFY_RENDERER_LOG ?? 'desktop-renderer.log'
const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
const context = browser.contexts()[0]
if (!context) throw new Error('no browser context')
const page = context.pages().find((p) => p.url().startsWith('http://127.0.0.1:'))
if (!page) throw new Error('no loopback app page')
page.on('console', (msg) => appendFileSync(logPath, `[console:${msg.type()}] ${msg.text()}\n`))
page.on('pageerror', (err) => appendFileSync(logPath, `[pageerror] ${err.message}\n`))
await page.screenshot({ path: process.env.VERIFY_SHOT ?? 'desktop-01.png', fullPage: true })
```

- 主进程日志仍来自 §4.3 重定向的 `desktop-main.log`；renderer console 来自上面的 `page.on('console')`；trace 可在自定义脚本里 `context.tracing.start({ screenshots: true, snapshots: true })` 产出到 `$VERIFY_ARTIFACTS/logs/desktop-trace.zip`（trace 含敏感请求，只留本机）。
- 若 CDP 附着受本机 Electron 版本 / 安全策略影响，退回**人工窗口操作 + 屏幕截图**，仍必须配 `desktop-main.log` 与（能拿到的）renderer console，不能只交截图。

### 4.6 桌面场景清单

| 场景                                    | 操作逻辑                                                                                              | 预期与日志要点                                                                                                                                                                    | 截图 / 日志                                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 安装 / 启动 / 版本                      | 运行 NSIS 安装器 → 指定目录 → 启动 → 查看窗口标题与版本                                               | 安装器完成；`desktop-main.log` 有 `[desktop/loopback]`、`[desktop] 本地发现面就绪`、`[desktop] renderer 加载完成`、`[desktop] 壳就绪：version=...`；`resources/admin/dist` 被加载 | `desktop-install-01.png`、`desktop-01-home.png`；安装器日志 + main 日志         |
| loopback 静态 / 反代 / 发现面           | curl 首页、未知路由、`/v1/desktop/hello`、`/api/health/ready`；页面内检查 `/socket` 轮询与 WS upgrade | 首页 / history fallback 200；发现面返回契约形状（只本地）；`/api` 命中隔离后端日志；socket 连接成功                                                                               | `desktop-02-loopback.png`；backend + desktop-main 日志                          |
| OPAQUE 登录 + CAP / MFA                 | 清空 `persist:desktop` 会话后登录 `admin`（首次可能走 TOTP 绑定 / 新设备验证）                        | `POST /auth/opaque/user/login/finish` 20000；MFA 通过后进入首页；`GET /system/user/me/profile` 20000；socket 轮询成功                                                             | `desktop-03-login.png`、`desktop-04-mfa.png`；backend + main + renderer console |
| 账号自助改密                            | 登录后进自助页 → 改密（旧口令校验）→ 用新口令重登                                                     | 改密成功、旧会话失效、旧口令被拒 / 新口令登录成功；无敏感值进日志                                                                                                                 | `desktop-05-self-pass.png`；backend 日志                                        |
| Policy Center 目录 / 有效值             | admin 登录 → 策略中心 → 查看 Catalog / Effective，确认只读标签与筛选                                  | catalog / effective 请求成功；`admin` 只读；无 40105 刷屏                                                                                                                         | `desktop-06-policy-catalog.png`；backend 日志                                   |
| Policy Center 编辑 / 回滚 / 模式 / 仿真 | developer 登录（或切账号）→ 编辑策略族并填 reason → 历史详情 / 回滚 → 改 mode → 运行 simulate         | 写操作产生 revision 与审计；冲突版本受控提示；回滚恢复值；simulate 不写库；`admin` 写按钮禁用 / API 拒绝                                                                          | `desktop-07-policy-edit.png`、`desktop-08-policy-rollback.png`；backend 日志    |
| 会话持久化 / 刷新 / 登出                | 重启应用确认 `persist:desktop` 保留登录；触发受保护请求 40120 刷新；登出后再访问受保护页              | 重启后仍在会话；refresh 成功轮换；登出清态并回登录页；旧会话不可用                                                                                                                | `desktop-09-restart.png`、`desktop-10-logout.png`；backend + main 日志          |
| 边界与错误态                            | backend 停掉后刷新；错误口令；未登录访问深链 / 受保护页；非法 reason / 冲突提交                       | 受控错误提示，无假成功；主进程日志有失败原因分类（不含 secret）；恢复 backend 后重试成功                                                                                          | 每态截图；desktop-main / backend 日志                                           |

## 五、小程序端 / 微信开发者工具（automator + 真实后端）

小程序端验证分两层：**DevTools 里的真实后端链路（`MINIAPP_REAL_AUTH_E2E=1`）** 与**手工 / automator 截图取证**；DevTools 模拟器不等于真机，真机 iOS / Android 与相机权限仍按 C 端验收清单另行补验。

### 5.1 前置

- 安装微信开发者工具 Windows 64 位稳定版并**扫码登录**有该 AppID 权限的账号（`project.config.json` 的 `appid` 已配置）；在 **设置 → 安全设置** 打开 **服务端口（CLI / HTTP 调用）**（automator 与 `test:weapp` 依赖；关闭时用例会 skip）。
- 默认 CLI 路径探测 `C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat` / `C:/Program Files/Tencent/...`；装在别处用 `MINIAPP_DEVTOOLS_CLI=<cli.bat 绝对路径>`。
- 隔离后端按 §2 起在 `3300 / 5199`，**并且 `NODE_ENV=development`**（否则 DevTools UA 会被
  `UserAgentMiddleware` 的 `isbot` 判为 bot，`/auth/capabilities` 返回 40608）；若用 `auth-wasm.e2e.spec.ts`
  则后端 `APP_CACHE_PREFIX` 用默认 `WALNUT_CACHE`（见 §5.3）。
- 构建小程序产物（**必须覆盖 build 期 API base**；`wv build` 默认 production 模式会读占位域名 `.env.production`）：

```bash
cd <仓库根>
VITE_MINIAPP_API_BASE_URL="http://127.0.0.1:$VERIFY_HTTP_PORT/w/v1" \
  pnpm --filter @walnut/miniapp build:weapp
# 需要看 watch 开发态时用：pnpm --filter @walnut/miniapp dev（读 .env 的 3300，不自动开 GUI；加 -- --open 才拉起 DevTools）
```

- 开发者工具打开**应用根目录** `apps/miniapp`（不是 `dist`；根 `project.config.json` 的 `miniprogramRoot` 指向 `dist/`）。
- `project.config.json` 的 `setting.urlCheck: false` 只用于开发期直连本机；真机 / 体验版 / 线上必须改回 `true` 并登记 https 合法域名。
- `.env` 的 `VITE_SERVER_STATIC_PUBLIC_KEY` 必须与后端 `AUTH_OPAQUE_SECRET` 同源（当前 env-local 同源；换 secret 会 `SERVER_KEY_MISMATCH`）。

### 5.2 启动真实后端 e2e（`MINIAPP_REAL_AUTH_E2E`）

现有真链路用例 `test/auth-wasm.e2e.spec.ts` 在 `MINIAPP_REAL_AUTH_E2E=1` 时启用（否则整组 skip），覆盖统一能力探测 → OTP 登录（WXWebAssembly CAP 求解 + `X-Cap-Token` 重试）→ 个人中心账号密码入口 → OTP reauth 设置口令 → OPAQUE 密码登录 → 会话持久化 / 40120 refresh → 改密 → 旧口令拒 / 新口令通过 → QR 入口能力探针。

```bash
# 确保本轮隔离后端监听 3300，且为默认缓存前缀（auth-wasm 的 Redis 探针硬编码 WALNUT_CACHE_AUTH / SECURITY）
# 若后端是按 §2.5 带自定义前缀起的，先停掉并按同样 PG/Redis 隔离参数但 APP_CACHE_PREFIX=WALNUT_CACHE 重启。
cd <仓库根>
MINIAPP_DEVTOOLS_CLI="C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat" \
MINIAPP_REAL_AUTH_E2E=1 \
DATABASE_PG_NAME="$VERIFY_DB" \
APP_REDIS_DB="$VERIFY_REDIS_DB" \
APP_CACHE_PREFIX=WALNUT_CACHE \
  pnpm --filter @walnut/miniapp exec vitest run \
  --config vitest.e2e.config.ts test/auth-wasm.e2e.spec.ts \
  > "$VERIFY_ARTIFACTS/logs/miniapp-real-e2e.log" 2>&1
```

要点与限制：

- 该 spec 的独立脚本（读 OTP / CAP 缓存、bump authz version）用 `node --env-file=env-local/.env.development` 启动，并继承 `process.env` 的同名覆盖（Node env 优先于 env 文件），所以必须把 `DATABASE_PG_NAME` / `APP_REDIS_DB` 一并传进 vitest 进程；`APP_CACHE_PREFIX` 必须保持 `WALNUT_CACHE`，否则 Redis 探针找不到键。
- 它硬编码请求 `http://127.0.0.1:3300/w/v1/auth/capabilities`，所以隔离后端必须听 3300；改端口就不能直接跑该 spec。
- **fresh seed 的 Policy Center 默认值与既有 spec 断言差异（实测）**：空 `sys_policy_value` 时 descriptor 默认
  `app.auth.qrcode=0`、`app.auth.email.newUserSignup=0`，而现有 `auth-wasm.e2e.spec.ts` 断言
  `channels.qr.enabled=true` 且 `registration.allowed=true`，直接跑会在能力断言处失败（归档
  `miniapp-real-e2e-run2-fresh-defaults.log`）。为跑通手工闭环，需在**隔离 DB** 写入 Policy Center 测试夹具
  （例如 `sys_policy_value` 插入 `app.auth.qrcode=1` 与 `app.auth.email` 带 `newUserSignup=1` 的默认字段），
  记录在 `miniapp-db-state.log`；**这是隔离测试数据配置，不是代码 / 种子修复**——fresh 默认部署下 spec 需
  按实际配置对齐或显式设置策略值，不要绕过服务端策略。
- `auth-wasm.e2e.spec.ts` 不产出截图；`test:weapp` 的 mock 冒烟也以 route / page.data / 组件构建产物断言为主（DevTools 某些版本 `page.$` / renderedNodes 恒空）。**截图证据必须用下一节的 automator 截图能力或手动 DevTools 截图补齐**。
- 若需要一次性自动生成截图 / console 日志，可在 `apps/miniapp` 下创建 `.tmp/` 目录（gitignore）放临时脚本运行（见 §5.4）。

### 5.3 截图与日志采集（已核实的 API）

`@weapp-vite/miniprogram-automator` 提供真实截图 API：`MiniProgram.screenshot(options)`，`options.path` 传入时把 base64 PNG 解码写入该路径（返回 `undefined`）；不传 path 时返回 base64 字符串。日志用 `program.on('console', ...)` + `enableLog(timeout, { structured: true })` + `flushConsole()`；也可经 `program.CDP()` 监听 `Runtime.consoleAPICalled`（适合需要原始 console 参数的排障）。DevTools 自带 Console 面板 / 日志文件可作为人工兜底，但没有发现独立的 CLI 截图开关，`miniProgram.screenshot({ path })` 就是精确可用路径。

临时 automator 取证脚本示例（放在 `apps/miniapp` 下 `.tmp/automator-capture.ts`，由 `pnpm --filter @walnut/miniapp exec node .tmp/automator-capture.ts` 运行；不要提交）：

```ts
import { appendFileSync } from 'node:fs'
import { Automator } from '@weapp-vite/miniprogram-automator'

const logPath = process.env.VERIFY_DEVTOOLS_LOG ?? 'miniapp-console.log'
const cliPath =
  process.env.MINIAPP_DEVTOOLS_CLI ?? 'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat'
const miniProgram = await new Automator().launch({
  cliPath,
  projectPath: process.cwd(),
  timeout: 180_000,
})

miniProgram.on('console', (entry: unknown) => {
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`)
})
await miniProgram.enableLog(3_000, { structured: true })

const page = await miniProgram.reLaunch('/pages/login/index')
await page.waitFor(800)
await miniProgram.screenshot({
  path: process.env.VERIFY_SHOT ?? 'miniapp-login.png',
})
await miniProgram.flushConsole()
await miniProgram.close()
```

- 截图目录：`$VERIFY_ARTIFACTS/screenshots/miniapp/<case-id>.png`；日志：`$VERIFY_ARTIFACTS/logs/miniapp-console.log`。
- 真实后端闭环时，OTP 码从隔离 Redis 读（默认前缀键 `WALNUT_CACHE_AUTH:VERIFY_CODE:visitor:login:<email>`，或自定义前缀 `${APP_CACHE_PREFIX}_AUTH:VERIFY_CODE:visitor:login:<email>`）；**不要把验证码原文写进 evidence / 截图 / 日志摘录**。
- 手动操作 DevTools 模拟器时，用 DevTools 内置截图或 `miniProgram.screenshot({ path })`（如 automator 会话仍连着）；截图同样存入上述目录。

### 5.4 小程序场景清单

| 场景                           | 操作逻辑                                                                                                                                                            | 预期与关键日志                                                                                                                                                | 截图 / 日志                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 能力探测与入口显隐             | 冷启动 `reLaunch('/pages/login/index')` → 看 `capabilitiesState` / `showPasswordMode` / `loginMode`；检查 `GET /auth/capabilities` 与 `GET /auth/app/capabilities`  | `carrier.capSolver='cap-wx'`、`opaqueClient=true`、`qrConfirmUi=true`；`opaque/qr/otp.email` 按策略开关；探测失败 fail-open 有提示                            | `miniapp-01-login.png`；DevTools console + backend 日志                                  |
| OTP 登录（邮箱）               | 选邮箱 tab → 输入本轮测试邮箱 → 发送验证码 → 从隔离 Redis 取码 → 提交                                                                                               | `POST /auth/otp/send` 20000 → `POST /auth/otp/verify` 20000；路由到 `pages/home/index`；AT/RT 写入 storage（脱敏）；错码 / 过期 / 限流有受控提示              | `miniapp-02-otp.png`、`miniapp-03-home.png`；DevTools console + backend 日志             |
| CAP 求解 + `X-Cap-Token`       | 在需要 CAP 的登录 / 受保护请求上观察 40116 / 40117 → WXWebAssembly `cap_wasm_bg.wasm` 求解 → 带 `X-Cap-Token` 重试                                                  | 首次 40116/40117 后自动重试成功；隔离 Redis 中该 device 的 `CAP_TOKEN` 缓存键 > 0（只读检查，不输出 token）；backend 日志有对应 401 与重试 20000              | `miniapp-04-cap.png`；backend + DevTools console                                         |
| OPAQUE 密码登录                | 个人中心 / 登录页切密码模式 → 输账号密码 → 提交（`opaque_bg.wasm`）                                                                                                 | `opaque` 登录接口 20000；进入首页；密码错误受控错误码；无明文密码进日志                                                                                       | `miniapp-05-password-login.png`；backend + DevTools console                              |
| 设置口令（OTP reauth）         | 个人中心点「账号密码」→ 首次 `mode=set` → 发 OTP → 填码 + 新口令 → 提交                                                                                             | `opaque/password/status`、reauth send / verify、设置口令成功；返回登录页需重新登录                                                                            | `miniapp-06-pass-set.png`；backend + DevTools console                                    |
| 修改口令与旧口令拒绝           | 再次进入账号密码页（`mode=change`）→ 旧口令 + 新口令 → 提交；登出后用旧口令登录失败、新口令成功                                                                     | 改密成功并撤销全部会话；旧口令被拒（40000 类）；新口令登录成功                                                                                                | `miniapp-07-pass-change.png`；backend + DevTools console                                 |
| 会话持久化 / 40120 刷新        | 已登录态 `reLaunch('/pages/home/index')` → `reLaunch('/pages/login/index')` 应回首页；触发授权版本变化 / 受保护请求 40120 → refresh 重放                            | 登录态持久化；AT/RT 轮换（只记前后是否变化，不记原值）；40120 后请求成功                                                                                      | `miniapp-08-persist.png`；backend + DevTools console                                     |
| 扫码确认页（真实 / mock 边界） | 登录后从 PageShell 右上角扫码入口进入 `pages/scan/index`；DevTools 用 `mockWxMethod('scanCode')`（或人工相册）提供 `walnut-admin://auth/qr#t=<ticket>`；确认 / 拒绝 | 仅 admin realm 会话显示入口；确认页只展示服务端白名单字段；默认拒绝；approve / deny 落到后端；app 账号确认返回 40122 提示不假成功；ticket 不进 storage / 日志 | `miniapp-09-scan-confirm.png`、`miniapp-10-scan-denied.png`；backend 日志（ticket 脱敏） |
| 能力 / 策略门禁                | 在策略中心调整 `channels`（如关闭 opaque / qr）或 `(realm, miniapp)` 客户端策略 → 回到小程序刷新能力                                                                | 对应入口隐藏 / 不可用或请求返回 40122（保留会话，不踢回登录）；恢复策略后恢复                                                                                 | 前后各一张截图；backend 日志                                                             |
| 边界与错误态                   | 非法 / 过期 OTP、重复发送限流、未注册邮箱、口令错误 / 旧口令、网络断开 / 后端停掉后重试、非法 QR payload                                                            | 可见错误提示 + 后端受控错误码；无白屏 / 无假成功；恢复后重试正常                                                                                              | 每态截图；backend + DevTools console                                                     |

> **真 UI 点击 vs 探针的边界**：DevTools 版本存在 `page.$` / renderedNodes 为空的情况，现有 `auth-wasm.e2e.spec.ts` 与 `test:weapp` 大量用 `callPageMethod` / `page.data()` / `evaluate` 触发与断言；这类证据要标「DevTools 自动化（页面方法 / data 探针）」。真实触摸 / 点击检查在 DevTools 模拟器手工点击并截图，或等真机验收；不要用探针结果冒充真实点击。

## 六、标准运行模板与证据目录

### 6.1 目录约定

建议放在仓库根已 gitignore 的 `.tmp/verification-artifacts/`（若团队约定使用仓库根 `verification-artifacts/`，该目录必须本地排除，绝不提交）：

```text
<artifacts>/<YYYYMMDD>-<scope>/
├─ logs/
│  ├─ backend.log              # 隔离后端 stdout/stderr（脱敏后可引用）
│  ├─ admin-dev.log            # Web dev server 输出
│  ├─ web-console.log          # 浏览器 console / pageerror / requestfailed（补采）
│  ├─ desktop-dist-pack.log    # electron-builder + fuses 校验
│  ├─ desktop-main.log         # Electron 主进程 stdout/stderr
│  ├─ desktop-renderer.log     # CDP / Playwright 捕获的 renderer console
│  ├─ desktop-smoke.log        # test:smoke 输出
│  ├─ miniapp-real-e2e.log     # auth-wasm.e2e 输出
│  ├─ miniapp-console.log      # automator console / DevTools 日志
│  └─ desktop-trace.zip        # Playwright trace（含敏感信息，仅本机）
├─ screenshots/
│  ├─ web/<case-id>.png
│  ├─ desktop/<case-id>.png
│  └─ miniapp/<case-id>.png
└─ evidence.md                 # 按下列模板填写
```

> **分端证据路径约定（2026-12-17 起）**：每个端独占一个证据目录（`web/`、`desktop/`、`miniapp/` 等），隔离后端日志放在**该端目录根**（`web/backend.log`、`desktop/backend.log`、`miniapp/backend.log`），`logs/` 只放该端辅助日志（浏览器、桌面、小程序运行 / 测试日志）。上面的 `logs/backend.log` 属于早期单目录共享模板；引用分端最终证据时统一使用 `<端>/backend.log`，不要写成 `<端>/logs/backend.log`。

### 6.2 证据表模板（每端一张，或同表加「端」列）

```markdown
| 测试点 | 操作逻辑（步骤 → 预期） | 日志（文件 + 关键行 / 错误码）                | 截图（路径 + 画面）                 | 结果                        | 备注（层级 / 限制）        |
| ------ | ----------------------- | --------------------------------------------- | ----------------------------------- | --------------------------- | -------------------------- |
| WEB-01 | ...                     | backend.log L120 `...`；web-console.log `...` | `screenshots/web/web-01.png`（...） | 通过 / 失败 / 阻塞 / 不适用 | 真实后端集成 / Browser Use |
```

要求：

- 关键行只摘脱敏后的行，注明日志相对路径与行号或时间戳；不要整段粘贴原始日志。
- 截图路径使用本地产物目录；evidence 中不嵌入含敏感信息的原始图片。
- 每个端至少覆盖：认证主路径、能力 / 权限门禁、自助改密、Policy Center（Web / Desktop 必做；小程序按能力做显隐与 40122 拒绝）、边界错误态、登出 / 会话刷新。
- 本轮发现的问题登记到对应 ledger / worklog（例如 [`auth-module-audit-2026-12-15-ledger.md`](../plans/auth-module-audit-2026-12-15-ledger.md) 与 [`overnight-worklog.md`](../plans/overnight-worklog.md) 的当日节），写明测试点 ID、现象、证据路径指针（只引用脱敏摘要）与 owner；修复后按同一模板复验。

### 6.3 开始与收尾检查单

- [ ] `pnpm setup-env` 已完成，未修改 `env-local/`
- [ ] 本轮 `VERIFY_DB` 以 `walnut_admin_manual_` 开头且唯一；迁移 / seed 只命中该库
- [ ] Redis 只使用 1–15 的独占逻辑库；未执行任何 `FLUSHDB` / `FLUSHALL`；DB 0 键数前后对比一致
- [ ] 后端日志已落盘；前端 / 桌面 / DevTools 日志已按端采集
- [ ] 每个测试点都有操作逻辑 + 日志 + 截图三件套，结果字段真实
- [ ] 原始日志 / 截图 / trace 不进 git、不进公开位置；evidence 已脱敏
- [ ] 收尾：停进程、按前缀 SCAN+UNLINK 清 Redis、drop 本轮库、卸载测试安装包（如执行了 NSIS 安装）、清理测试 userData（如适用）

## 七、已知工具边界与排障

| 工具 / 面                      | 现状与边界                                                                                                                                                                                                                 | 实用做法                                                                                                                                                                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Computer Use（ZCode）          | 插件配置已在 `~/.zcode/cli/config.json` 启用（`computer-use@zcode-plugins-official: true`），但当前会话的 `node_repl` CUA bridge 不可用，需要重启会话 / 新会话才可能生效                                                   | 本轮及后续默认按端选工具：Web 用 Browser Use；Desktop 用 Electron + Playwright；小程序用 DevTools automator；CUA 恢复后可作桌面 / DevTools 屏幕截图与鼠标点击兜底                                                                                             |
| Browser Use / IAB              | 主会话 `mcp__node_repl__js` 驱动；无 console / network 监听 API；截图需 `nodeRepl.emitImage` 同 cell 发出；`networkidle` 不被 IAB 后端支持；**IAB UA 含 `ZCode/... Electron/...` 会被安全守卫判 `browser=Electron` 40602** | 交互 / 截图可用 Browser Use；遇到 40602 或需要精确 console/network 时回退 **Playwright + 本机真实 Chrome（显式 Chrome UA、ignoreHTTPSErrors、1440x900）**；console / network 用伴随观察脚本或 DevTools 截图补采；等 `domcontentloaded`，用 `domSnapshot` 定位 |
| Electron + Playwright          | `_electron.launch` 适合开发态源码 / Electron 二进制（`test:smoke`）；打包态 fuses 禁用了 `--inspect`，`_electron.launch` 注入的 `--inspect=0` 不能作为打包态入口                                                           | 打包 / 安装态用 `--remote-debugging-port=<port>` + `chromium.connectOverCDP`；主进程日志走 shell 重定向，renderer console 走 `page.on('console')`                                                                                                             |
| Electron `test:smoke`          | `webServer.reuseExistingServer: true`，3300 已有服务会复用；只测开发态启动链路，不覆盖 NSIS 安装；默认不逐步截图                                                                                                           | 先确认 3300 是本轮隔离后端；截图用自定义脚本 / CDP；NSIS 安装单独按 §4.2 留证                                                                                                                                                                                 |
| 微信开发者工具 automator       | DevTools 某些版本 `page.$` / renderedNodes 为空，`callMethod` / `page.data` 探针不等价于真实点击；`wx.scanCode` 在自动化里通常 mock；真机相机 / 相册 / 键盘与布局未在 DevTools 覆盖                                        | 用 `page.data` + `callPageMethod` + 构建产物断言，标「DevTools 自动化」；截图用 `miniProgram.screenshot({ path })`；真实点击 / 真机另列人工验收                                                                                                               |
| 小程序 `auth-wasm.e2e.spec.ts` | 硬编码后端 `127.0.0.1:3300`；Redis 探针硬编码 `WALNUT_CACHE_AUTH` / `WALNUT_CACHE_SECURITY`；不产出截图                                                                                                                    | 隔离后端听 3300；为它使用默认 `APP_CACHE_PREFIX=WALNUT_CACHE`，靠独占 Redis DB + 隔离 PG 库隔离；外层加 automator 截图脚本补证据                                                                                                                              |
| 证据安全                       | trace / 视频 / 截图 / 原始日志可能包含请求头、cookie、token、ticket、验证码、测试口令                                                                                                                                      | 只留本机忽略目录；引用前脱敏；不提交 git；测试结束清理本轮资源                                                                                                                                                                                                |

## 八、本轮验证记录（2026-12-17 三端最终闭环）

> **口径**：以下只记录**真实执行并留盘**的证据。最终证据根目录为仓库根
> `verification-artifacts/2026-12-17-auth-closure/`（`.gitignore` 已忽略 `verification-artifacts/`，仅本机保留，
> **不提交**原始日志 / 截图 / 凭据）；三端各自的 `final-evidence.md` 为逐项对账正文，证据根目录的 README 索引
> 由清理收尾代理维护。2026-12-16 历史轮次证据保留在 `round1/20261216-evidence/`；`.local/` 已清理，仅保留隔离库
> seeding 日志（不含口令 / TOTP 密钥）；敏感值不进入文档、截图或提交。外部人工 / 发布门禁仍未执行，见 §8.5。
>
> **提交与重验时点**：最终实现已本地提交 26 个 commit（`eb8ee611..b34d55f5`，未 push，收口时树干净）；
> 独立多路复审（Round 1 / Round 2）发现的问题已在本地工作区修复波次修复（未提交，未 push）；本目录证据
> （Web / Desktop / Miniapp 截图与 `final-evidence.md`）为**修复波次前手工基线**。修复后未重拍三端手工
> 截图 / 未重跑三端手工闭环，改由**完整自动化最终门禁 + desktop loopback Playwright（`test:loopback` 9）**
> 复核；不声称手工三端证据为修复后采集。修复后读数与逐项修复见
> [最终收口计划 §7](../plans/auth-permission-audit-final-closure-plan.md) 与
> [夜间任务留痕](../plans/overnight-worklog.md) 2026-12-17 节。

### 8.1 环境与运行记录（最终轮）

| 项            | Web 外部端                                                                                                                                                                                                             | 桌面端（打包安装态）                                                                                                                                                                                                                                                        | 小程序 DevTools                                                                                                                                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 执行日期      | 2026-12-17（UTC 2026-12-16T17:50Z–17:52Z）                                                                                                                                                                             | 2026-12-17                                                                                                                                                                                                                                                                  | 2026-12-17                                                                                                                                                                                                                                  |
| 隔离后端      | `127.0.0.1:3300` / DB `walnut_admin_manual_20261217_web` / Redis DB8 / 前缀 `WALNUT_CACHE_MANUAL_20261217_web` / `NODE_ENV=development` / `APP_CORS_ALLOW_ORIGINS` 含 `https://127.0.0.1:3110`；日志 `web/backend.log` | `127.0.0.1:3301` / socket `5200` / DB `walnut_admin_manual_20261217_desktop` / Redis DB7 / `NODE_ENV=development`；日志 `desktop/backend.log`                                                                                                                               | `127.0.0.1:3300` / socket `5199` / DB `walnut_admin_manual_20261217_miniapp` / Redis DB6 / 前缀 `WALNUT_CACHE` / `NODE_ENV=development`；日志 `miniapp/backend.log`；隔离 Policy Center 场景夹具（仅测试数据，重启投影）                    |
| 客户端 / 驱动 | admin dev `https://127.0.0.1:3110/`；Playwright 1.65.1 + 本机真实 Chrome 158.0.8127.37（headless、`ignoreHTTPSErrors`、显式 Chrome UA、1440x900、zh-CN）；脚本 `web/scripts/web-driver.ts`                             | 最新 `dist:pack` 产出的 NSIS 0.2.8（`WalnutAdmin-0.2.8.exe`，132,139,766B，fuses 已校验）；静默安装到 `D:\walnut-verify\installed-final`；安装态 exe 指向 3301/5200 + CDP 9333；Electron 45.6.0 / Chromium 156.0.8078.114；实际 loopback `47822`（47821 被 ZCode 占用跳过） | `@weapp-vite/miniprogram-automator` 1.5.8 + 微信开发者工具（projectPath `apps/miniapp`）；构建环境 `VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3300/w/v1`；脚本 `miniapp/scripts/automator-capture.ts`；真链路 `test/auth-wasm.e2e.spec.ts` |
| 证据根目录    | `verification-artifacts/2026-12-17-auth-closure/web/`                                                                                                                                                                  | `verification-artifacts/2026-12-17-auth-closure/desktop/`                                                                                                                                                                                                                   | `verification-artifacts/2026-12-17-auth-closure/miniapp/`                                                                                                                                                                                   |
| 清理状态      | 驱动 Chrome / Node 进程已关闭；隔离后端 3300/5199 与 admin-dev 3110 保持运行；未 FLUSH、未触碰 dev DB（DB0 913 → 913）                                                                                                 | 安装应用进程树已停止（无残留 `Walnut Admin.exe`）；安装目录 / 快捷方式 / 卸载项保留；后端 3301/5200 与 admin-dev 3110 保持运行                                                                                                                                              | 微信开发者工具进程已终止（无残留）；隔离后端 3300 保持运行；未 FLUSH、未触碰 dev DB（DB0 913 → 913）                                                                                                                                        |
| 工具 / 边界   | 最终运行改用 Playwright + 真实 Chrome（Browser Use IAB UA 含 Electron 曾触发 40602，记录在 `final-evidence.md`）                                                                                                       | `deviceLogin` 未开启时诊断页入口隐藏，按公开只读路由直接访问 `/desktop/diagnostics`；LNA 查询返回 denied，手动探测可用；`/api/health/ready` 代理路径差异见 §8.3                                                                                                             | 模拟器自动化非真机；MFA trusted-switch 在当前隔离夹具下不可达（无已绑定 TOTP），已记录边界并由单测覆盖，不伪造成功状态                                                                                                                      |

### 8.2 Web 外部端（最终实测对账）

| 测试点                                                                                | 操作逻辑（摘要）                                                                                                                                             | 关键断言 / 证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 截图路径                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WEB-01 登录 / CAP / OPAQUE / MFA 首绑 + 验证 / 首页 / 引导                            | 全新 DB；打开登录页 → CAP 求解并自愈 40116 → admin OPAQUE 登录 → 40114 → 再认证 + TOTP 生成 / 绑定 → `/auth/mfa/verify` → `/home` → 关闭 9 步 driver.js 引导 | `web/logs/web-console.log`（CAP redeem、OPAQUE login finish 20000、reauth / totp generate / bind / mfa verify 20000、`url=/home`、`Intro tour dismissed=true`）；`web/logs/web-summary.json`（`pageErrors=0`、`consoleErrors=1` 仅外部 Google GSI 超时、`httpErrors=0`、`errcode40602=0`）；`web/backend.log`（`bindTotp` commit、`mfa_verify` audit success）                                                                                                                            | `web/screenshots/01-login-page.png`、`02-login-filled.png`、`02a-cap-widget.png`、`03-mfa-required.png`、`04-mfa-reauth-modal.png`、`06-mfa-totp-verify-step.png`、`06b-mfa-required-totp-enabled.png`、`07-home-dashboard.png`                                  |
| WEB-02 Policy Center 筛选（修复后断言）/ reset / 重筛 / Modes / Exceptions / Simulate | Catalog 选 `auth.realm-policy` + `admin` + `admin-web` 应用筛选；重置；再选同条件重筛；查看 Modes / Exceptions；运行只读 Simulate                            | `web/logs/web-console.log`：筛选 API `items=1` 且渲染表严格 `renderedRowCount=1`、首行 `auth.realm-policy`、`staleRowPresent=false`；Reset 后 API / 表格均 43；重筛再次 1/1；Modes 5 按钮全禁用；Exceptions 只读提示可见；POST simulate 20000（`total=116 changed=0 allowedBefore=54 allowedAfter=54`），仅 simulate 写请求；`policyCenterOverall ok=true`                                                                                                                                | `web/screenshots/08-policy-catalog.png`、`09-policy-filter-applied.png`、`09b-policy-filter-reset.png`、`09c-policy-filter-reapplied.png`、`10-policy-modes.png`、`11-policy-exceptions.png`、`12a-policy-simulate-before.png`、`12b-policy-simulate-result.png` |
| WEB-03 TOTP 备用码重新生成（reauth + TOTP 证明）                                      | `/me` → 安全设置 → MFA → 重新生成备用码 → 输入当前口令再认证 → 输入当前 6 位 TOTP 证明 → 一次性展示新码；关闭后清空                                          | `web/logs/web-console.log`：`POST /system/user/mfa/totp/backup-codes/regenerate` HTTP 200 / code 20000、响应 `Cache-Control: no-store`；DOM 断言 `count=10 unique=10 allNonEmpty=true formatOk=true`，关闭后清空；`15c` 截图为整块遮罩；`web/backend.log`：TOTP timeStep `claimed=true`、`mfa_backup_codes_regenerate` audit success、请求体 `[MASKED]`；旧码失效 / 原子替换语义由 `web/logs/backend-totp-replay-tests.log` 记录 10/10 passed（`totp.service.replay-regenerate.spec.ts`） | `web/screenshots/14-security-mfa-tab.png`、`15a-backup-codes-reauth.png`、`15b-backup-codes-proof.png`、`15c-backup-codes-generated-masked.png`                                                                                                                  |
| WEB-04 个人资料 age 渲染 / 保存 / 恢复                                                | `/me/basic` 显示“年龄”；原值 23 → 改为 31 保存并回读 → 恢复 23 保存并回读                                                                                    | `web/logs/web-console.log`：两次 PUT 均 200/20000、GET 回读 31 / 23；`profileAge ok=true originalAge=23 testAge=31 restoredAge=23`（非破坏性，已恢复原值）                                                                                                                                                                                                                                                                                                                                | `web/screenshots/17-profile-age-rendered.png`、`17b-profile-age-saved.png`、`17c-profile-age-restored.png`                                                                                                                                                       |
| WEB-05 登出 20000 + 会话 / 缓存撤销 + 受保护重定向                                    | 页头退出 → 确认；检查 `POST /api/auth/signout` 与后端撤销日志；登出后访问受保护路由 / 后退；另核对安全设置口令状态只读                                       | `web/logs/web-console.log`：signout HTTP 200 / code 20000（`APP_CORS_ALLOW_ORIGINS` 修复后）、跳转 `/auth`、受保护路由重定向 / 后退仍在登录页；`web/backend.log`：`signout` audit success、`Revoking specific session`、`Session(s) revoked successfully`、`User logout completed`；无 `AuthRequestOriginGuard` / 40000；口令状态只读 `passwordChanged=false`                                                                                                                             | `web/screenshots/16-security-password-status.png`、`18-logout-confirm.png`、`19-after-logout.png`、`19b-post-logout-protected-redirect.png`、`20-guard-loggedout.png`                                                                                            |
| WEB-06 证据完整性 / 脱敏                                                              | 汇总日志计数；扫描密码 / TOTP / 备用码 / token 是否进入产物；核对 28 张截图                                                                                  | 28 张 PNG；`pageErrors=0`、`consoleErrors=1`（仅外部 GSI `net::ERR_CONNECTION_TIMED_OUT`）、`httpErrors=0`、`errcode40602=0`；密码 / TOTP 字面量扫描 clean；备用码值未落日志 / 证据；无 TOTP 二维码截图                                                                                                                                                                                                                                                                                   | 全部 28 张见 `web/screenshots/`；清单与逐项对账见 `web/final-evidence.md`                                                                                                                                                                                        |

- **日志 / 证据路径**：`web/final-evidence.md`、`web/backend.log`、`web/logs/{web-console.log,web-driver-run.log,web-summary.json,backend-offset.json,backend-totp-replay-tests.log}`、`web/screenshots/`（28 张）、`web/scripts/web-driver.ts`（ignored 临时脚本）。
- **非阻断事项**：`requestFailed=102` 中 97 条为 guard 上下文首访时 Vite dev server 热重载导致旧模块请求中止（同 URL 随后加载成功），3 条外部 GSI、2 条遥测随跳转中止；无业务 API 失败。

### 8.3 桌面端（最终实测对账）

| 测试点                                                                  | 操作逻辑（摘要）                                                                                                                                 | 关键断言 / 证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 截图路径                                                                                                                                                                                    |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DESK-01 最新打包 / fuses / NSIS 0.2.8 静默安装                          | 对最新代码执行 `pnpm --filter @walnut/desktop dist:pack`；静默安装到 `D:\walnut-verify\installed-final`                                          | `desktop/logs/desktop-dist-pack.log`：exit 0、0.2.8、`WalnutAdmin-0.2.8.exe` 132,139,766B、`[desktop/fuses]` 烧制并校验（ELECTRON_RUN_AS_NODE / NODE_OPTIONS / NODE_EXTRA_CA_CERTS / --inspect / SIGUSR1 / file:// 额外特权 / 仅 app.asar / asar 完整性）；`desktop/logs/desktop-install.log`：`/S /D=D:\walnut-verify\installed-final` exit 0，`Walnut Admin.exe` 250150912B、bundled admin dist / app.asar / app-update.yml / uninstaller 校验通过；`desktop/logs/desktop-release-check.log` 记录 0.2.8 产物                                                                                                    | 无（文件 / 安装日志校验）                                                                                                                                                                   |
| DESK-02 安装态启动 / loopback 47822 / 诊断页                            | 启动 installed-final exe 指向 3301/5200 + CDP 9333；核对 loopback / 反代 / `/desktop/diagnostics` 状态、尝试端口、降级、IPC 与只读探测           | `desktop/logs/desktop-main.log`：`DevTools listening on ws://127.0.0.1:9333/...`、`port=47821 skipped reason=in-use`、`http://127.0.0.1:47822 ← D:\walnut-verify\installed-final\resources\admin\dist`、`/api → 3301/w/v1`、`/socket → 5200`；`desktop/logs/desktop-loopback.log`：`/` / SPA / `/desktop/diagnostics` 200、`/v1/desktop/hello` 200；renderer：diagnostics 状态 `mode=discovery` / `port=47822` / `degraded=false` / `degradedReason=none` / `attempted=[47821:in-use,47822:bound]` / IPC `getLoopbackStatus`、LNA 查询返回 denied、只读探测端口结果“47821 不可达 · 47822 协议匹配 · 47823 不可达” | `desktop/screenshots/01-login-page.png`、`02-desktop-diagnostics.png`                                                                                                                       |
| DESK-03 登录 + OPAQUE + MFA 首绑 / 验证 → 首页                          | 安装态真实 UI 走登录页 → OPAQUE start / finish → device initial → `/mfa-required` → 再认证 + TOTP generate / bind → `/auth/mfa/verify` → `/home` | `desktop/logs/desktop-renderer.log`：OPAQUE start / initial / finish 20000、reauth start / finish 20000、totp generate / bind 20000、mfa verify 20000、`path=/home`、profile 20000；`desktop/backend.log`：AuthAudit login / mfa_verify success                                                                                                                                                                                                                                                                                                                                                                   | `desktop/screenshots/01-login-page.png`、`03-home.png`                                                                                                                                      |
| DESK-04 Policy Center 筛选（修复后 1/1）/ Modes / Exceptions / Simulate | Catalog 选 `auth.realm-policy` + `admin` + `admin-web` → 断言 API 1 条、表格 1 行；检查 Modes / Exceptions / 干跑 Simulate                       | `desktop/logs/desktop-renderer.log`：effective `itemsLength=1` / `itemKeys=["auth.realm-policy"]` / `renderedRows=1`；未过滤 catalog 36 / effective 43；Modes `rows=5 changeModeButtons=5 disabled=5`；Exceptions `items=0 readonlyHint=true`；POST simulate 20000（`116 / 0 / 54 / 54 / 0`），唯一写请求为 simulate                                                                                                                                                                                                                                                                                              | `desktop/screenshots/04-policy-center-catalog.png`、`05-policy-center-catalog-filter.png`、`06-policy-center-modes.png`、`07-policy-center-exceptions.png`、`08-policy-center-simulate.png` |
| DESK-05 备用码重新生成 UI                                               | 个人中心 → 安全设置 → MFA → 操作下拉“重新生成备用码” → 再认证口令 + 当前 TOTP 证明 → 展示 10 枚新码；关闭弹窗                                    | `desktop/logs/desktop-renderer.log`：`POST /system/user/mfa/totp/backup-codes/regenerate` 200 / code 20000 / `backupCodesCount=10`、`rows=10 onceOnlyHint=true recoveryHint=true`、列表整块 mask；`desktop/backend.log`：TOTP timeStep `claimed=true`、`mfa_backup_codes_regenerate` audit success、事务 commit；未点击复制 / 下载，码值未进入日志或未遮罩截图                                                                                                                                                                                                                                                    | `desktop/screenshots/09-security-backup-codes-proof.png`、`10-security-backup-codes-regenerated-masked.png`                                                                                 |
| DESK-06 登出 20000 + 受保护路由重定向                                   | 页头退出 → 确认 → 跳转登录页；登出后访问 `/system/policy-center`                                                                                 | `desktop/logs/desktop-renderer.log`：`POST /api/auth/signout` 200 / code 20000、`[logout] success url=/auth`、受保护路由重定向 `/auth`；`desktop/backend.log`：signout audit success、`User logout completed`                                                                                                                                                                                                                                                                                                                                                                                                     | `desktop/screenshots/11-logged-out.png`、`12-protected-redirect-login.png`                                                                                                                  |
| DESK-07 健康探针 / 控制台错误 / 证据完整性                              | 对照 loopback `/api/health/ready` 与后端根 `/health/ready`；汇总 console / page errors；核对 12 张截图                                           | `/api/health/ready` 返回 HTTP 200 + code 40400（`Cannot GET /w/v1/health/ready`），根 `/health/ready` 200 `{"status":"ok","checks":{"pg":"up","redis":"up"}}` —— 既有代理路径差异，已记录、非阻塞；`consoleErrors=5` 均为预期环境噪声（诊断探测 47821 CORS / 连接拒绝 / ERR_FAILED 共 3 条、遥测 429 1 条、外部 GSI 超时 1 条），`pageErrors=0`；共 12 张 PNG                                                                                                                                                                                                                                                     | 全部 12 张见 `desktop/screenshots/`；逐项对账见 `desktop/final-evidence.md`                                                                                                                 |

- **日志 / 证据路径**：`desktop/final-evidence.md`、`desktop/backend.log`、`desktop/logs/{desktop-main.log,desktop-renderer.log,desktop-renderer-summary.json,desktop-loopback.log,desktop-dist-pack.log,desktop-install.log,desktop-release-check.log}`、`desktop/screenshots/`（12 张）、`desktop/scripts/`（ignored 临时脚本）。
- **限制**：LNA 查询在 Electron 内为 denied；诊断页为公开只读路由（登录页入口因 `deviceLogin` 关闭而隐藏）；真实 LNA 弹窗 / OS 深链 / 原生确认 / 托盘 / SmartScreen / 首 tag 自动更新仍是外部人工门禁。

### 8.4 小程序端（最终实测对账）

| 测试点                                       | 操作逻辑（摘要）                                                                                                                                                                                            | 关键断言 / 证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 截图路径                                                                                                                                                                                                                         |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MINI-01 隔离环境 / Policy Center 夹具        | 全新隔离 DB + Redis DB6 / 前缀 `WALNUT_CACHE` / `NODE_ENV=development`；向隔离库写入 `app.auth.qrcode=1`、`app.auth.email.newUserSignup=1` 后按同隔离参数重启后端投影                                       | `miniapp/logs/miniapp-policy-fixture.log`：仅隔离 DB 的测试夹具（不改产品 / seed），重启后 capabilities `code=20000`、`qr.enabled=true`、`registration.allowed=true`；`miniapp/logs/miniapp-db-state.log`：隔离库状态；`miniapp/backend.log` 正常就绪                                                                                                                                                                                                                                       | 无（环境准备）                                                                                                                                                                                                                   |
| MINI-02 最新构建                             | `VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3300/w/v1 pnpm --filter @walnut/miniapp build:weapp`                                                                                                            | `miniapp/logs/miniapp-build.log`：exit 0、主包 **1.67 MB**、`dist/app.json` 含 `pages/legal/index`、profile 产物含年龄字段 / 本地隔离后端地址；仅 2 条小程序对象 `v-bind` WARN（非阻塞）                                                                                                                                                                                                                                                                                                    | 无（构建日志）                                                                                                                                                                                                                   |
| MINI-03 真后端 auth-wasm e2e                 | DevTools automator + 隔离真实后端运行 `test/auth-wasm.e2e.spec.ts`：能力探测 → OTP 登录（CAP 求解 / `X-Cap-Token`）→ 设密 → OPAQUE 登录 → 持久化 → 40120 refresh → 改密 → 旧口令拒绝 / 新口令登录 → QR 探针 | `miniapp/logs/miniapp-real-e2e.log`：`Test Files 1 passed (1)`、`Tests 1 passed (1)`、`Duration 41.46s`、`console entries 5 errors 0`；逐项步骤 stdout 全部通过；`miniapp/backend.log` 记录 CAP / app realm login / password set / revoke / refresh 等真实链路                                                                                                                                                                                                                              | 见 MINI-04 的 9 张截图（capabilities / 登录流程）                                                                                                                                                                                |
| MINI-04 automator 9 张截图 / 协议 / 年龄字段 | 登录页（含密码模式）、首页、个人中心、年龄字段、设密页、改密页、MFA 边界页逐页取证；核对构建期协议 URL 留空时的降级                                                                                         | `miniapp/logs/miniapp-console.log`：`profileFormKeys=["nickName","bio","age"]`、`ageFieldPresent=true`（年龄可选 1-150）、`passwordEntryVisible=true`；登录页 `agreementText` 正常、`hasAgreementLink=false`（构建期 env 为空，未编造生产法律 URL；`pages/legal/index` 作为兜底页已构建；`otp-login.test.ts` 13 tests 通过）；9 张 PNG 全部合法（149×321）；`consoleErrors=0`、`consoleWarnings=3`（含 `[miniapp-menu] /auth/permissions 40605 fallback` 1 条 + 重复页面组件 2 条，非阻断） | `miniapp/screenshots/01-login.png`、`02-login-password-mode.png`、`03-home.png`、`04-profile.png`、`04b-profile-age.png`、`05-password-set.png`、`06-home-after-password-login.png`、`07-password-change.png`、`08-mfa-page.png` |
| MINI-05 MFA trusted-switch 边界              | 已登录 app 账号导航 `pages/mfa/index`，核对可用状态与信任开关；确认隔离库无已绑定 TOTP                                                                                                                      | `miniapp/logs/miniapp-console.log`：`statusState=ready`、`available=false`、`trusted=false`、`canTrustDevice=true`、`trustedSwitchReachable=false`（页面显示“当前账号未绑定可用的 TOTP…”）；`miniapp/logs/miniapp-db-state.log`：`admin_realm_identities=0`、`sys_user_mfa_rows=0`、admin 账号 `mfa_setup=false`；边界如实记录，未伪造成功态；开关 / 状态机由单测覆盖（`mfa-controller.test.ts` 13、`mfa-flow.test.ts` 4、`post-login.test.ts` 7）                                          | `miniapp/screenshots/08-mfa-page.png`（未绑定 TOTP 边界页，不是 trusted-switch 成功态）                                                                                                                                          |
| MINI-06 单元测试 / lint / 类型检查           | `pnpm --filter @walnut/miniapp test` / `lint` / `types:check`                                                                                                                                               | `miniapp/logs/miniapp-unit-tests.log`：53 files / **530 passed**；`miniapp-lint.log` 无错误；`miniapp-types-check.log` 两段 `vue-tsc` 通过；三条命令 exit 0；e2e 中 `[miniapp-menu] /auth/permissions` 40605 fallback 已作为观察项记录，不阻断登录与断言                                                                                                                                                                                                                                    | 无（校验日志）                                                                                                                                                                                                                   |

- **日志 / 证据路径**：`miniapp/final-evidence.md`、`miniapp/backend.log`、`miniapp/logs/{miniapp-build.log,miniapp-real-e2e.log,miniapp-console.log,miniapp-capture-summary.json,miniapp-policy-fixture.log,miniapp-db-state.log,miniapp-unit-tests.log,miniapp-lint.log,miniapp-types-check.log,miniapp-capture-run.log}`、`miniapp/screenshots/`（9 张）、`miniapp/scripts/automator-capture.ts`（ignored 临时脚本）。
- **非阻断告警**：`[miniapp-menu] failed to load /auth/permissions; falling back to registry defaults`（code 40605）；客户端按设计回落 registry 默认菜单，不影响登录与控制器断言。
- **边界**：DevTools 模拟器 + 隔离真实后端，不是真机；MFA trusted-switch 未伪造成功，仅记录未绑定 TOTP 的边界状态并由单测覆盖。

### 8.5 结论、证据目录与未执行项

- **结论**：Web / Desktop 安装态 / Miniapp DevTools 三端修复前最终闭环全部执行并留证；Web 的 Policy Center 筛选陈旧与 signout Origin 40000 两个发现问题已复验关闭；Desktop 最新 0.2.8 安装链、诊断页与备用码 UI 通过；Miniapp 最新构建、真后端 e2e、捕获时 530 单测与 9 张截图通过。MFA trusted-switch 的真实 UI 边界与外部人工门禁保持如实记录。**本证据为复审修复波次前手工基线；复审修复已在本地工作区完成（未提交），修复后通过完整自动化最终门禁与 desktop loopback Playwright（`test:loopback` 9）复核，未重拍三端手工截图；不声称手工三端证据为修复后重跑。**
- **统一证据目录结构（gitignored，本机）**：

```text
verification-artifacts/2026-12-17-auth-closure/
├── README.md                       # 清理收尾代理维护的证据索引
├── web/                            # final-evidence.md + backend.log + scripts/ + logs/ + screenshots/（28）
├── desktop/                        # final-evidence.md + backend.log + scripts/ + logs/ + screenshots/（12）
├── miniapp/                        # final-evidence.md + backend.log + scripts/ + logs/ + screenshots/（9）
├── round1/20261216-evidence/       # 2026-12-16 历史轮次原始证据（保留）
└── .local/                         # 已清理为隔离库 seeding 日志（不含口令 / TOTP 密钥）
```

根目录 README 索引为三端 `final-evidence.md` 的入口；原始日志 / 截图 / 凭据不提交。旧轮次证据保留在 `round1/20261216-evidence/`，不再作为最终口径。

- **未执行 / 不得声称已通过（外部发布门禁）**：Chromium / Windows LNA 权限弹窗、OS 协议唤起 Electron / 原生确认框 / 托盘 / SmartScreen、真实自动更新首 tag、移动端真机 / Keystore 重启、小程序 iOS / Android 真机与微信扫码 / 相机相册、多副本部署拓扑与 staging 演练、30 天生产观察、旧身份行 / 旧配置清理、`prepush` / push（本地已提交 26 个 commit `eb8ee611..b34d55f5`，未 push）。
- **最终自动化门禁读数**：以 [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md) §4 / §7 与 [夜间任务留痕](../plans/overnight-worklog.md) 2026-12-17 节为准（服务端 unit / integration / server-e2e、`test:security` 92/805、各包测试、类型 / lint / format / boundaries / 生成物双跑与文档门禁；修复前基线读数仅作历史对比）。
