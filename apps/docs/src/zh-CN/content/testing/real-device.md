---
docType: testing
owner: testing
---

# 真机与真实运行时验证

> **读这一页能回答**：什么算「真端」、什么只是模拟器；三套端各自有哪些真实运行时入口、前置条件与证据；发版前真机 checklist 怎么填。
> **权威边界**：命令以各包 `package.json` 与 `apps/e2e/README.md` 为准；本页写口径、矩阵与未验边界。

## 口径（先统一用词）

| 名称                       | 是什么                                                      | 不等于                       |
| -------------------------- | ----------------------------------------------------------- | ---------------------------- |
| Web Chromium               | 真浏览器（Playwright 隔离 profile）                         | 真机 / 真微信                |
| Desktop Electron           | 真壳（Windows 真窗口）                                      | 浏览器 E2E                   |
| 微信开发者工具（DevTools） | 小程序**模拟器** + automator                                | 真微信客户端                 |
| Android AVD                | **模拟器**（emulator）                                      | Android 真机                 |
| 真机                       | 真微信客户端、Android 真机、iOS（如可用）、真实安装的桌面版 | 任何模拟器 / 单测 / API spec |

**未验 ≠ 通过**：没有在真机 / 真端跑过的，就写「未验」；不要用单测、API spec、AVD 或 DevTools 截图代替真机结论。

## 三套端真实运行时矩阵

| 端                 | 入口                                                          | 环境 / 前置                                                              | 结果口径                                                                | 证据                                                                    |
| ------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Web                | `pnpm walnut e2e:smoke` / `e2e:default` / 各 project          | 独立 PG/Redis、stage 产物、Chromium                                      | nightly / 本地真实浏览器                                                | `verification-artifacts/<date>-roundN/e2e/`（ignored）；公开媒体在 docs |
| Desktop            | `pnpm --filter @walnut/desktop test:loopback`、`test:smoke`   | Windows + Electron + 显示环境；smoke 需真后端                            | 壳层 / 接线 smoke；不进 CI                                              | 本地证据；不把业务 E2E 搬进 Desktop                                     |
| miniapp · headless | `pnpm --filter @walnut/miniapp test:runtime`                  | 仅 Node（真实 weapp-vite 编译 + 模拟器；无需 DevTools/DB）               | PR `miniapp-runtime` job                                                | CI 日志 / 本地日志                                                      |
| miniapp · DevTools | `pnpm --filter @walnut/miniapp test:weapp`                    | 先 `build:weapp` 出 `dist/app.json`；本机微信开发者工具 + CLI / 服务端口 | mock 冒烟 + gated 真实链路；strict 才可作证据                           | 本地 / 自托管日志 + 截图                                                |
| miniapp · 真微信   | 手工 checklist                                                | 真微信客户端、测试账号、可用后端 / 域名                                  | 发版前手工验收                                                          | 脱敏截图 / 录屏 + 记录表                                                |
| mobile · 单测      | `pnpm --filter @walnut/mobile-app test`                       | Node + jsdom                                                             | PR `quality`（affected）                                                | CI / 本地日志                                                           |
| mobile · Maestro   | `pnpm --filter @walnut/mobile-app test:e2e:android`           | 已安装 APK + Maestro + AVD / 真机                                        | 首屏 smoke（`test/maestro/home.yaml`）                                  | 本地日志 / 截图                                                         |
| mobile · AVD 链路  | `pnpm --filter @walnut/mobile-app test:e2e:android:flow`      | `adb`、AVD（默认 `walnut-pixel`）、已装 APK、e2e 凭据、真后端            | 登录 + MFA → v3 会话密钥 → 资料页 → 重置密钥 → 回首页无循环（首跑 6/6） | 本地证据（`apps/mobile-app/test-results/`，gitignored）；未进 CI        |
| mobile · native    | `./gradlew connectedDebugAndroidTest`（`SecureStoreTest.kt`） | Android 设备 / AVD                                                       | Keystore 安全存储仪器测试                                               | 本地日志；不进 CI                                                       |
| Desktop 安装版     | 手工 checklist                                                | Windows 安装包 / `win-unpacked`                                          | 安装 / 升级 / 单实例 / 托盘 / 深链 / loopback 回退 / updater            | 发版前证据                                                              |

> nightly 的 `mobile` project 是 Web admin 在 Pixel 7 视口下的布局回归，**不是** mobile-app 客户端 E2E。

## 手工隔离栈（真实后端 + 独立 PG / Redis）

自动 E2E 覆盖日常回归；需要人工在 Web / Desktop / 小程序 / Mobile 真端走查并截图留证时，用下面这套**手工隔离栈**。它与 `test:server:e2e` 同口径：真实进程 + 独立库 + 租用 Redis 逻辑库；区别只在驱动方式（人工 / automator / Playwright）。

### 永不触碰的边界

- 不碰 dev 数据库（`DATABASE_PG_NAME` 指向的库）与 Redis DB 0；只用 `walnut_admin_manual_*` 库和 1–15 里空闲的逻辑库。
- 绝不 `FLUSHDB` / `FLUSHALL`，也不做 `*` 全库清理；只按该 run 的前缀 `SCAN` + `UNLINK`。
- 不改 `env-local/`：隔离靠**进程环境变量**与 seed CLI 的 `--pg-db` / `--env-file` 覆盖，不复制、不重写 env 文件。
- 密钥、口令、token、OTP、TOTP secret、完整 ticket 不写进文档、日志摘录或截图；`pnpm migration:run` 只读 env 里的开发库，**不能用于隔离库** —— 用下面的 TypeORM DataSource 脚本。

### 1. 生成隔离身份

在仓库根用 Git Bash 设置；每个 run 换一个 `VERIFY_RUN_ID`，`VERIFY_REDIS_DB` 取 1–15 里空闲的 index：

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

# 不要打印 env-local 内容；这里只检查前置是否存在
test -f apps/server/env-local/.env.development || { echo '先跑 pnpm setup-env'; exit 1; }
```

端口 `3300 / 5199` 是桌面 `test:smoke`、小程序 `.env` 与 `auth-wasm.e2e.spec.ts` 约定的非 dev 端口（根 `pnpm dev` 用 3000 / 5173）。启动前先 `curl` 健康探针并核对自己的后端日志，不要在端口被其他进程占用时复用。

### 2. 建库并跑 migration

先构建后端产物（需要 workspace 包 dist）：`pnpm exec turbo run build --filter=@walnut/server...`。再在 `apps/server` 下运行（只允许 `walnut_admin_manual_*`，拒绝等于 dev 库名）：

```bash
cd apps/server
DEV_PG_NAME="$(node --env-file=env-local/.env.development -e 'process.stdout.write(process.env.DATABASE_PG_NAME ?? "")')" \
DATABASE_PG_NAME="$VERIFY_DB" node --env-file=env-local/.env.development --input-type=module -e '
import path from "node:path"
import { Client } from "pg"
import { DataSource } from "typeorm"
const name = process.env.DATABASE_PG_NAME ?? ""
if (!name.startsWith("walnut_admin_manual_")) throw new Error("拒绝创建非 manual 前缀库：" + name)
if (name === process.env.DEV_PG_NAME) throw new Error("拒绝使用 dev 库：" + name)
const c = new Client({
  host: process.env.DATABASE_PG_HOST, port: Number(process.env.DATABASE_PG_PORT),
  user: process.env.DATABASE_PG_USER, password: process.env.DATABASE_PG_PASS, database: "postgres",
})
await c.connect()
try {
  const exists = await c.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])
  if (exists.rowCount === 0) await c.query(`CREATE DATABASE "${name.replaceAll("\"", "\"\"")}"`)
} finally { await c.end() }
const ds = new DataSource({
  type: "postgres", host: process.env.DATABASE_PG_HOST, port: Number(process.env.DATABASE_PG_PORT),
  username: process.env.DATABASE_PG_USER, password: process.env.DATABASE_PG_PASS, database: name,
  synchronize: false, migrations: [path.resolve(process.cwd(), "apps/api/migrations/*.ts")], logging: ["error"],
})
await ds.initialize()
try { await ds.runMigrations({ transaction: "each" }) } finally { await ds.destroy() }
'
```

### 3. 播种参考数据与管理员

`db:seed:pg` 走与部署相同的 CLI 通道，按主键 upsert（幂等）；`--pg-db` 只改库名，`--env-file` 指向本地 env-local 用于连接与 OPAQUE 密钥：

```bash
cd <仓库根>
export VERIFY_ADMIN_PASSWORD="$(node -e 'console.log(`M-${crypto.randomUUID()}`)')"
SEED_ADMIN_PASSWORD="$VERIFY_ADMIN_PASSWORD" pnpm walnut db:seed:pg \
  --pg-db "$VERIFY_DB" --env-file apps/server/env-local/.env.development --admin admin
```

- seed 提供 `admin` / `visitor` 两个演示账号**档案**（无口令凭证）与内置角色（`root` / `developer` / `admin` / `visitor` 等）；`--admin <userName> --password`（或 `SEED_ADMIN_PASSWORD`）会对已存在账号跑真实 OPAQUE 注册并自验。
- 需要 `developer` 账号时：先以 `admin` 登录管理端，在用户管理里创建 `developer` 并分配内置 `developer` 角色，再跑 `db:seed:pg --admin developer` 给它建口令身份（CLI 只给已存在账号建凭证，不创建用户）。
- 需要 app realm 普通账号时：用小程序的 OTP 注册流程新建（从隔离 Redis 读码），或管理端创建后走 OTP 登录。权限矩阵以 `apps/server/db/seed/README.md` 为准。

### 4. 启动隔离后端

在 `apps/server` 下用生产构建入口运行（与 `test:server:e2e` 同一条 `dist/apps/api/src/main.js`；不读 dev 库 / DB 0）：

```bash
cd apps/server
APP_PORT="$VERIFY_HTTP_PORT" SOCKET_SERVER_PORT="$VERIFY_SOCKET_PORT" \
DATABASE_PG_NAME="$VERIFY_DB" APP_REDIS_DB="$VERIFY_REDIS_DB" APP_CACHE_PREFIX="$VERIFY_CACHE_PREFIX" \
APP_TRUST_PROXY_HOPS=0 NODE_ENV=development APP_CORS_ALLOW_ORIGINS="https://127.0.0.1:3110" \
node --env-file=env-local/.env.development dist/apps/api/src/main.js \
  > "../$VERIFY_ARTIFACTS/logs/backend.log" 2>&1 &
echo $! > "../$VERIFY_ARTIFACTS/logs/backend.pid"

# 健康探针：PG / Redis 都 up 才返回 200
for i in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:$VERIFY_HTTP_PORT/health/ready" && break
  sleep 1
done
```

要点：

- `--env-file=env-local/.env.development` 注入解密后的本地配置；**同名进程环境变量优先于 env 文件**，上面的覆盖因此生效。
- `NODE_ENV=development` 用于小程序 DevTools 手工闭环：`UserAgentMiddleware` 用 `isDev` 放行 `wechatdevtools/` UA，否则 DevTools 请求会被 `isbot` 判为 bot，`/auth/capabilities` 等返回 40608。生产不可暴露 dev。
- `APP_CORS_ALLOW_ORIGINS`：admin dev 起在 HTTPS `https://127.0.0.1:3110`（Vite HTTPS + 代理到 HTTP 后端）时，`AuthRequestOriginGuard` 会因 3110 不在默认白名单、且代理后协议 / Origin 不一致而把 `POST /auth/signout` 拒为 40000。手工环境把该源传给后端，或让代理保持同源 / 对齐协议；桌面 loopback 注入信号不受影响。
- 不要设置 `WORKER_STANDALONE=true`（除非确实另起了 worker），否则 API 会让出 cron / bootstrap 预热；需要最小副作用时可加 `WALNUT_ADMIN_BOOTSTRAP_TASKS=off` 并在证据里标注。
- 健康探针在根路径 `/health/ready`、`/health/live`；桌面 loopback 的 `/api` 反代会拼到 `/w/v1`，**不要经 loopback `/api` 测健康**（会 40400）。
- 需要与 `auth-wasm.e2e.spec.ts` 联跑时，把 `APP_CACHE_PREFIX` 改为默认 `WALNUT_CACHE` 再启动（该 spec 的 Redis 探针硬编码默认前缀）；隔离仍由 `APP_REDIS_DB` 与 `DATABASE_PG_NAME` 保证。
- 后端日志可能含授权审计信息，只在本机使用；证据摘录前逐行脱敏。分端取证时把日志放到 `<端>/backend.log`（见下方目录约定）。

### 5. 清理该 run 的后端、Redis 键与 PG 库

```bash
# 1) 停后端（确认 PID 是当前 run 的）
kill "$(cat "$VERIFY_ARTIFACTS/logs/backend.pid")" 2>/dev/null || true

# 2) 只删该 run 前缀的 Redis 键（SCAN + UNLINK，绝不 FLUSH）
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

# 3) drop 该 run 的库：必须 manual 前缀，且绝不能等于 env-local 的 DATABASE_PG_NAME
cd apps/server
DEV_DB="$(node --env-file=env-local/.env.development -e 'process.stdout.write(process.env.DATABASE_PG_NAME ?? "")')" \
VERIFY_DB_GUARD="$VERIFY_DB" DEV_DB_GUARD="$DEV_DB" node --env-file=env-local/.env.development --input-type=module -e '
import { Client } from "pg"
const name = process.env.VERIFY_DB_GUARD ?? ""
if (!name.startsWith("walnut_admin_manual_")) throw new Error("拒绝 drop 非 manual 前缀库：" + name)
if (name === process.env.DEV_DB_GUARD) throw new Error("拒绝 drop dev 库：" + name)
const c = new Client({
  host: process.env.DATABASE_PG_HOST, port: Number(process.env.DATABASE_PG_PORT),
  user: process.env.DATABASE_PG_USER, password: process.env.DATABASE_PG_PASS, database: "postgres",
})
await c.connect()
try { await c.query(`DROP DATABASE IF EXISTS "${name.replaceAll("\"", "\"\"")}" WITH (FORCE)`) } finally { await c.end() }
'
```

清理后再做一次只读探针：DB 0 键数与启动前一致，隔离逻辑库键数回到基线，该 run 的库已不存在。Redis 只读探针与 `test:server:e2e` 的隔离实现见 [集成测试](/content/testing/integration-testing)。

## 手工闭环的三件套与证据目录

手工验证要回答的不是「代码看起来对不对」，而是**真实后端、隔离数据、真实客户端下用户路径能否走通，并留下可复核证据**。每个测试点必须三件套齐全：

| 要素         | 必须写什么                                                                                                       | 反例                           |
| ------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| **操作逻辑** | 前置状态、逐步操作（点击 / 输入 / 导航 / 页面方法）、预期结果                                                    | 只写「登录成功」               |
| **日志**     | 后端日志文件路径 + 关键行（错误码 / 请求路径 / 状态），以及对应端的客户端日志；密码、token、OTP、ticket 一律脱敏 | 只贴「无报错」或贴出原始 token |
| **截图**     | 实际落盘的图片路径 + 画面说明（页面 / 状态 / 关键控件）                                                          | 「页面正常」但没有截图文件     |

硬规则：

1. **没有三件套，不得写「通过」**；缺任意一项只能记「阻塞 / 未取证 / 未采集（原因）」，不能把自动测试通过或肉眼看过当成闭环通过。
2. **日志是主证据**：后端日志证明服务端真的收到并处理了请求，前端截图证明用户看到的状态，两者必须能互相解释。
3. **标注验证层级**：`真实后端集成`（真实 NestJS 进程 + 隔离 PG / Redis + 真端 HTTP）/ `DevTools 自动化`（automator 模拟器，不是真机）/ `手动 UI`（人或工具在真实窗口点击）/ `mock / stub`（只算局部验证，必须显式标注）。`callPageMethod` / `page.data` 探针不等价于真实触摸；别把模拟器写成真机。
4. **结果枚举**：`通过` / `失败` / `阻塞` / `不适用`。失败附复现步骤与首个异常证据；阻塞写清缺什么。
5. **脱敏**：原始日志与截图只留本机 ignored 目录，不进 git、不进公开位置；公开引用只写脱敏摘要与路径指针。

证据目录按端拆分（`web/`、`desktop/`、`miniapp/`、`mobile/`）；隔离后端日志放**该端目录根**，`logs/` 只放该端辅助日志：

```text
<artifacts>/<YYYYMMDD>-<scope>/
├─ web/backend.log · desktop/backend.log · miniapp/backend.log
├─ logs/{web-console.log, desktop-main.log, desktop-renderer.log, miniapp-console.log, ...}
└─ screenshots/<端>/<case-id>.png
```

证据表模板（每端一张，或同表加「端」列）：

```markdown
| 测试点 | 操作逻辑（步骤 → 预期） | 日志（文件 + 关键行 / 错误码） | 截图（路径 + 画面）          | 结果 | 备注（层级 / 限制） |
| ------ | ----------------------- | ------------------------------ | ---------------------------- | ---- | ------------------- |
| WEB-01 | ...                     | backend.log L120 `...`         | `screenshots/web/web-01.png` | 通过 | 真实后端集成        |
```

关键行只摘脱敏后的行并注明日志相对路径与行号或时间戳；每个端至少覆盖认证主路径、能力 / 权限门禁、自助改密、Policy Center（Web / Desktop 必做；小程序按能力做显隐与 40122 拒绝）、边界错误态、登出 / 会话刷新。开始前核对：`pnpm setup-env` 完成、未改 `env-local/`；`VERIFY_DB` 以 `walnut_admin_manual_` 开头且唯一；Redis 只用 1–15 的独占库、未执行任何 `FLUSHDB`、DB 0 键数前后一致。收尾：停进程、按前缀 SCAN + UNLINK 清 Redis、drop 该 run 的库、卸载测试安装包、清理测试 userData。

## 按端手工入口与已知工具边界

### Web（真实浏览器 + 隔离后端）

- 管理端 dev 指向隔离后端：`ADMIN_DEV_READY_URL="http://127.0.0.1:$VERIFY_HTTP_PORT/health/ready" VITE_PORT=3110 VITE_PROXY='[[1,"/api","http://127.0.0.1:3300/w/v1"],[1,"/socket","http://127.0.0.1:5199","/walnut-path","walnut-namespace"]]' pnpm --filter @walnut/admin dev`；`VITE_*` 进程环境变量覆盖 `apps/admin/env-local/.env.development`，默认 `VITE_PROXY` 指向 3000 / 5173，不改等于没隔离。
- 访问 `https://127.0.0.1:3110/`（vite-plugin-mkcert 自签证书）；Playwright 需 `ignoreHTTPSErrors: true` + 显式 Chrome UA。登录后可能有 driver.js 新手引导遮罩，用可见按钮走完，不要 JS 注入。
- 验生产构建时，`apps/admin/dist` 必须经具备 `/api` → `/w/v1`、`/socket` → `/walnut-path` 反代的边缘或桌面 loopback 访问（`vite preview` 没有 `/api` 代理）。
- 常规 Web 自动化走 `apps/e2e` 与 [E2E 测试](/content/testing/e2e-testing)；手工三件套的截图 / 日志按上节落盘。

### Desktop（Electron 开发态 / 安装态）

- 构建：`pnpm --filter @walnut/admin build && pnpm --filter @walnut/desktop build`；打包 `pnpm --filter @walnut/desktop dist:pack`（产出 NSIS 安装器 + `win-unpacked/`，fuses 校验行必须出现）。
- 安装态用专用测试目录（如 `D:\walnut-verify\installed`）并记录路径；卸载时注意 `deleteAppDataOnUninstall: false` 可能保留 `%APPDATA%\Walnut Admin` 下的会话 / 设备密钥。
- 启动安装态指向隔离后端：`DESKTOP_BACKEND_ORIGIN="http://127.0.0.1:$VERIFY_HTTP_PORT/w/v1"`、`DESKTOP_SOCKET_ORIGIN="http://127.0.0.1:$VERIFY_SOCKET_PORT/walnut-path"`，加 `--remote-debugging-port=9333`；实际 loopback 端口看 `desktop-main.log` 的 `[desktop/loopback]` 行，不要写死。
- 打包态的 `--inspect` 被 fuses 禁用：**开发态**用 `_electron.launch`（`test:smoke` 或自定义脚本），**安装态**用 `--remote-debugging-port` + Playwright `chromium.connectOverCDP`；主进程日志走 shell 重定向，renderer console 走 `page.on('console')`。
- 健康探针不经 loopback `/api`：直接 curl 后端根 `/health/ready`；loopback 反代用真实业务路径（如 `/api/auth/capabilities`）。`DESKTOP_LOCAL_API=0` 验证发现面关闭降级，`DESKTOP_LOCAL_PORTS` 验证固定端口顺延。
- `test:smoke` 的 `webServer.reuseExistingServer: true` 会复用 3300 上已有服务，先确认那是隔离后端；首次绑定 MFA 的 TOTP secret 写 `apps/desktop/.smoke/totp-secret.txt`（gitignored）。

### 小程序（微信开发者工具 automator）

- 前置：安装微信开发者工具并**扫码登录**有该 AppID 权限的账号；在 设置 → 安全设置 打开服务端口（CLI / HTTP 调用）；CLI 默认探测 `C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat`，装在别处用 `MINIAPP_DEVTOOLS_CLI=<cli.bat>`。
- 构建必须覆盖 API base：`VITE_MINIAPP_API_BASE_URL="http://127.0.0.1:$VERIFY_HTTP_PORT/w/v1" pnpm --filter @walnut/miniapp build:weapp`；DevTools 打开**应用根目录** `apps/miniapp`（不是 `dist`，`miniprogramRoot` 指向 `dist/`）。
- 隔离后端按 §4 起在 3300 并带 `NODE_ENV=development`；`auth-wasm.e2e.spec.ts` 硬编码 3300 与默认 `APP_CACHE_PREFIX=WALNUT_CACHE`，需默认前缀并让隔离后端听 3300。
- 截图用 `@weapp-vite/miniprogram-automator` 的 `miniProgram.screenshot({ path })`（写 PNG 文件）；console 用 `program.on('console')` / `enableLog` / `flushConsole`。DevTools 的 `page.$` / renderedNodes 可能为空，`callPageMethod` / `page.data` 探针要标「DevTools 自动化」，真实点击与真机另列人工验收。
- fresh seed 的默认策略可能与 `auth-wasm.e2e.spec.ts` 断言不同（如 `app.auth.qrcode` / `newUserSignup`）；在**隔离库**写 Policy Center 测试夹具并记录，不要绕过服务端策略，也不要把它当代码 / 种子修复。
- 真微信客户端、相机 / 相册、iOS / Android 真机不在 DevTools 覆盖范围：按发版前 checklist 另行验收。

### 工具边界与排障速查

| 工具 / 面                | 边界                                                                                     | 做法                                                                                        |
| ------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Electron + Playwright    | `_electron.launch` 仅适用于开发态；打包 / 安装态的 fuses 禁用 `--inspect`                | 安装态用 `--remote-debugging-port` + `connectOverCDP`；主进程日志走 shell 重定向            |
| Electron `test:smoke`    | 只测开发态启动链路，不覆盖 NSIS 安装；默认不逐步截图                                     | 确认 3300 是隔离后端；截图用自定义脚本 / CDP；NSIS 安装单独留证                             |
| 微信开发者工具 automator | `page.$` / renderedNodes 可能为空，探针不等价于真实点击；`wx.scanCode` 自动化里通常 mock | 用 `page.data` + `callPageMethod` + 构建产物断言；截图用 `miniProgram.screenshot({ path })` |
| `auth-wasm.e2e.spec.ts`  | 硬编码后端 `127.0.0.1:3300`；Redis 探针硬编码 `WALNUT_CACHE_*`；不产出截图               | 隔离后端听 3300 且用默认 `APP_CACHE_PREFIX`；外层用 automator 脚本补截图                    |
| 证据安全                 | trace / 视频 / 截图 / 原始日志可能包含请求头、cookie、token、ticket、验证码、测试口令    | 只留本机 ignored 目录；引用前脱敏；不提交 git；结束清理该 run 的资源                        |

## miniapp：runtime、DevTools 与 strict

1. **`test:runtime`（PR 必跑）**：`vitest.runtime.config.ts` 的 `globalSetup`（`test/runtime/global-setup.ts`）调 `harness.buildRuntimeArtifact()` 只编译一次产物到 `.weapp-vite/test-artifacts/runtime`，各 spec 经 `harness.createRuntimeProject()` 复用；teardown 删除产物目录，避免陈旧产物。不要用裸 `vitest run test/runtime/x.spec.ts` 跑单文件（没有 globalSetup，会明确报缺少共享产物）。
2. **`test:weapp`（DevTools automator）**：命令先 `build:weapp` 再跑 `vitest.e2e.config.ts`。两类 spec：mock 冒烟（`weapp.e2e.spec.ts`）与真实链路（`auth-wasm.e2e.spec.ts`，需 `MINIAPP_REAL_AUTH_E2E=1` + 本机后端 :3300 + DB/Redis）。缺 dist / DevTools CLI 时默认 `describe.skip`（exit 0），并打印 `SKIPPED ≠ PASS`。
3. **strict 证据 run**：`MINIAPP_E2E_REQUIRE=1` 下任何 skip 原因都让对应 spec 在收集阶段失败（非零退出），包括缺 dist、缺 CLI、未开启 `MINIAPP_REAL_AUTH_E2E=1`。判据在 `test/e2e-gate.ts`，单测在 `test/node/e2e-gate.test.ts`；不要用默认宽松模式的「全 skipped」当证据。
4. **真微信手工**：DevTools 通过不等于真机通过。发版前按下方 checklist 在真微信走登录 / 扫码 / 设备禁用等关键路径。
5. **注意**：`test:weapp` 的 `build:weapp` 是未压缩产物，用于 automator；主包体积门禁看 `pnpm --filter @walnut/miniapp build`。DevTools 版本、基础库、dist 大小 / SHA 与后端 commit 都要记录。

## mobile：单测、Maestro、AVD 与 native

- `test` 覆盖逻辑 / 组件 / 路由 / 会话密钥 / 签名 / 错误码策略；测试 helper 统一从 `src/test-support.ts` 取，不再在 spec 内抄 `makeAccessToken` / `fakeClient` / `createFlushStore`。
- `test:e2e:android` 是 Maestro 首屏 smoke（`test/maestro/home.yaml`），只证明安装包能启动到登录首屏；不代表完整登录 / 握手 / 恢复流程。
- `test:e2e:android:flow` 是 **tracked 的真 AVD 链路 runner**（`test/e2e/mobile-v3-flow.ts`，README 在 `test/e2e/README.md`）：`adb` 真实触摸 + WebView CDP，登录 + MFA → v3 会话密钥登记 → 资料页（`v3.sk1-*` 签名断言）→ 重置设备签名密钥 → 回首页 → 资料页再载入（无 reset 循环）。缺凭据 / adb / 设备 / APK 直接 exit 2，不 skip 成绿；时间步账本与 Web e2e 共享（`apps/e2e/.e2e/totp-step-tracker.json`）。
- 该 runner **不进 GitHub-hosted CI**（需要 Android SDK + AVD + 真后端）；证据落 gitignored 的 `apps/mobile-app/test-results/e2e/android-v3-flow/`（截图 / 日志 / summary；原始抓包只留 `.local/`）。它只覆盖登录 + MFA → v3 会话密钥 → 资料页 → reset → 重握手这条主链路，不等于完整回归。**首跑已通过 6/6**（AVD `walnut-pixel` / Android 15 + 真后端 3001 + 3002 APK；runner 31.7s）：register 1×20000、profile 为 `v3.sk1-*`、reset 恰 1 次、重握手 1/1/1、重置后 resetCount=0；证据在 `verification-artifacts/2026-12-22-round13/firstrun/mobile/`（ignored）。前置见 `test/e2e/README.md`：先 `android:version` 再 assemble（否则 `INSTALL_FAILED_VERSION_DOWNGRADE`）、后端用 `backendEnvOverrides()` 启动并把 `http://localhost` 加进 CORS（裸 `start:stage` 会被引导密码启动闸拒绝）。
- `SecureStoreTest.kt`（`infra/native/android/app/src/androidTest/...`）是 native 仪器测试，验证 Keystore 安全存储；用 `./gradlew connectedDebugAndroidTest` 跑，记录设备 / API 版本。
- 真机 / AVD 记录：设备名 / 型号、Android 版本 / API、APK SHA、后端地址与 commit、账号（脱敏）、步骤结果、截图 / 录屏路径。

## Desktop 与 Web

- Desktop：`test`（壳层单测）随 turbo test；`test:loopback` 无后端，验证端口回退 / 诊断 / 深链 / clipboard 等；`test:smoke` 需真后端 + 真窗口。二者需要 Windows + 显示环境，不进 GitHub-hosted CI；发版前在 Windows 真壳 / 安装版走 checklist。
- Web：Playwright 真 Chromium；nightly 矩阵覆盖 smoke / risk / network / pages / journey / mobile（Pixel 7 布局）。本地命令与排障见 [E2E 测试](/content/testing/e2e-testing)。
- 真机 / 安装版验收：安装、升级、单实例、托盘、深链、loopback 回退、updater 等；不复制 Web 业务 E2E。

## 发版前真机 checklist

| 端      | 至少验证                                                                                                             | 记录                                                                      |
| ------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| miniapp | 真微信登录（OTP / 密码按配置）、扫码 / 深链、设备绑定、设备被禁用 / 锁定页面、退出重登、`test:weapp` strict 证据     | 微信版本 / 基础库 / 设备、dist SHA / 大小、后端 commit、结果、截图 / 录屏 |
| mobile  | 安装最新 APK、登录（OTP / OPAQUE / MFA）、会话密钥登记、资料 / 恢复页、设备禁用 / 锁定、退出重登、native SecureStore | 设备 / Android / API、APK SHA、后端地址 / commit、结果、证据              |
| Desktop | 安装 / 启动、登录 / 退出、loopback、深链、托盘、单实例、updater                                                      | 安装包版本 / commit、机器 / 系统、结果、证据                              |
| Web     | 最近一轮 nightly 全绿或本地 smoke / 关键 project 复跑                                                                | run 链接 / 日志、profile、commit                                          |

## 未验清单（当前边界）

- **真微信客户端**、**Android 真机**、**iOS**（如可用）、**Windows 安装版**的实际发版验收：未验。
- `test:weapp` 在当前提交上的**全量** DevTools 读数未复核；已做的是 strict 负对照（缺 dist / 缺真实链路开关时非零退出）。
- **mobile AVD runner**：已首跑 6/6（AVD，非真机）；GitHub-hosted nightly 未触发，runner 仍依赖本机 / 自托管环境；**miniapp DevTools 的 nightly 自托管 job** 未落地。
- **GitHub-hosted nightly**：`e2e.yml` 的定时 / 手动触发尚未在 GitHub 上实跑；本地已首跑 `integration` 全量（165/165 files、1445 passed / 1 skipped、约 18m21s；60min job 余量约 3.2×），Web E2E 按各 project 单独跑。首次真实夜间 run 的时长 / artifact 仍待观测。
- 错误码 / 流程影像：已归档三套端真实运行时影像；**Web 68/68 个 UI 生产码 docs 内嵌**，Desktop 逐码直采 0，miniapp 真采 6 码、mobile 5 码（UI 各缺 61；as-of `2026-12-22` / `eaf043240`），见 [四端证据缺口](/content/errors/evidence-native)。覆盖、来源与未采集条目（视频、OAuth 成功回调、OTP 自动注册、Desktop loopback 真握手 / Electron 原生确认框、native `40114`、mobile `40119` 等，以清单为准）见 [影像归档 · 未采集清单](/content/errors/evidence#gaps)，保持「未验」。
- 低版本基础库 / 旧 Android WebView 兼容性：未系统验证。

## 相关

[测试总览](/content/testing/) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [集成测试与夹具](/content/testing/integration-testing) ｜ [验证证据地图与复现手册](/content/testing/verification-evidence) ｜ [证据与视频归档](/content/testing/evidence) ｜ [一推一测试](/content/testing/one-push-one-test) ｜ [四端截图图库](/content/monorepo/four-end-screenshot-gallery) ｜ [四端演示视频](/content/monorepo/four-end-video-demos)
