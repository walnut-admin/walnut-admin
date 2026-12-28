# `@walnut/desktop` — 桌面端壳

Electron + electron-vite 的薄壳：主进程在 `127.0.0.1` 按 `@walnut/contract` 的固定端口列表
（`47821 / 47822 / 47823`，占用或命中 Windows 排除段则顺延）起 loopback 服务承载
`apps/admin/dist`，并把 `/api`、`/socket` 反代到后端；窗口加载该本地站点，admin 产物零改动。
固定端口同时暴露 `/v1/desktop/**` 本地发现面（ADR 0042）；整组端口不可用时只回退随机端口
承载页面并关闭发现面，深链不受影响。架构与批次计划见
[`apps/docs` 的桌面计划](../../apps/docs/src/zh-CN/content/plans/desktop-app-plan.md)。

## 本机环境准备

- Node >= 24.24.0、pnpm >= 12.30.1；仓库根执行过 `pnpm install`（Electron 二进制随依赖下载）。
- Windows x64（第一版只分发 Windows）；无需单独装 Electron / NSIS，打包资源由 electron-builder 首次下载。
- 静态根 `apps/admin/dist` 必须存在：`pnpm --filter @walnut/admin build`。缺它时壳仍能启动，
  但窗口会显示 loopback 的 503 兜底页（`dev:smoke` 会提前判红）。
- `test:smoke` 额外要求本机 PostgreSQL / Redis 与已解密的 `apps/server/env-local`（`pnpm setup-env`），
  以及一个带口令的账号（见「测试」一节）。

## 本地开发流

```bash
pnpm --filter @walnut/admin build        # 先产出 apps/admin/dist（壳的静态根）
pnpm --filter @walnut/desktop dev        # electron-vite dev
pnpm --filter @walnut/desktop dev:smoke  # 开发态启动冒烟（起真窗口，约 5s）
pnpm --filter @walnut/desktop build      # 三段构建 → dist/{main,preload,renderer}
```

**渲染层实际加载哪一份产物**：只要 `apps/admin/dist/index.html` 存在，主进程就优先启动
loopback 服务并加载 `http://127.0.0.1:47821`（第一个可用固定端口；承载 admin 产物，含
`/api`、`/socket` 反代与 `/v1/desktop/**` 发现面）。electron-vite 的 renderer dev server 不参与
页面加载；`ELECTRON_RENDERER_URL` 只在 loopback **启动失败**时作为未打包态的回退（见
`src/main/index.ts` 的 `bootstrap`）。因此改 admin 源码后要重新
`pnpm --filter @walnut/admin build`，本批没有 admin HMR 方案。

后端默认指向生产演示站；本机联调时显式覆盖：

```bash
DESKTOP_BACKEND_ORIGIN=http://127.0.0.1:3000/w/v1 \
DESKTOP_SOCKET_ORIGIN=http://127.0.0.1:5173/walnut-path \
pnpm --filter @walnut/desktop dev
```

`DESKTOP_ADMIN_DIST` 可覆盖静态根（开发 / 冒烟用）；打包态由 `process.resourcesPath` 指向
`resources/admin/dist`，不依赖仓库路径。

本地发现面的运行时开关（只影响 `/v1/desktop/**`，不改 admin 既有协议）：

- `DESKTOP_LOCAL_PORTS` —— 逗号分隔、最多三个固定端口（默认取 contract 的 `[47821, 47822, 47823]`）；
  配置了非法项时回退默认列表，**不会**在运行时随机挑发现端口。
- `DESKTOP_LOCAL_API=0` —— 完全关闭发现面（`/v1/desktop/**` 一律 404），页面改用随机端口，
  深链登录不受影响。
- `DESKTOP_ADMIN_ORIGINS` —— 发现面 Origin 白名单（逗号分隔，默认生产站点 +
  `http://localhost:3100` / `http://127.0.0.1:3100`）。

设备一键登录（主进程确认链路）的验签与注册开关：

- `DESKTOP_SUMMARY_PUBLIC_KEY` —— 服务端摘要签名私钥对应的 **Ed25519 公钥**（base64url
  原始 32 字节；逗号分隔支持轮换）。缺省 / 非法时摘要按不可用处理，确认框只显示
  `intentId` 与「拒绝」，不展示任何未验签字段。
- `DESKTOP_SUMMARY_ENDPOINT` —— 摘要端点完整 URL 覆盖（默认按 `DESKTOP_BACKEND_ORIGIN`
  拼接：上游无路径时补 `/api`，本机直连 `.../w/v1` 时直接拼接）。
- `DESKTOP_DEVICE_KEY_SYNC_TOKEN` —— **仅技术 harness / e2e**：显式注入 admin-desktop AT，
  启动时做一次注册对账（40066 → list → rotate / revoke → register）。生产不把 Web 会话
  token 交给主进程；壳内 renderer 用 `getDeviceKeyInfo()` 拿公钥后自己调注册端点。

### Bootstrap 冒烟（`dev:smoke`）

只验「开发态能启动、不报错」：脚本先要一个空闲端口（经 `DESKTOP_DEV_RENDERER_PORT` 交给
renderer），spawn `electron-vite dev`，等到 renderer dev server 就绪行 **且** 主窗口创建 /
renderer 加载完成日志，再观察 3s；期间命中启动级 error（Vite 启动失败、主进程 bootstrap 失败、
`Error:` 栈）即非零退出。结束时按进程树收掉（Windows `taskkill /T /F`），不留 Electron 或
dev server。前置是 `apps/admin/dist` 已构建、本机 Electron 二进制可用。

它**不进 turbo 的 `test` / CI**：真窗口需要显示环境，Linux runner 跑不了；`test:smoke` 另走
Playwright + 真后端，范围更重。两者都不算单元测试。

## 测试

```bash
pnpm --filter @walnut/desktop test       # 主进程纯逻辑单测（vitest）
pnpm --filter @walnut/desktop dev:smoke  # 开发态启动冒烟（真窗口，不连后端）
pnpm --filter @walnut/desktop test:smoke # Playwright _electron + 真后端
```

- `test`（进 turbo `test`）：loopback 的代理映射 / cookie Domain 剥离 / Host 白名单，
  updater 的「未打包不检查、下载完成才 `quitAndInstall`」等纯逻辑。全部不加载 Electron 运行时。
- `dev:smoke`：见上一节，只验开发态启动链路。
- `test:smoke`：真窗口 + 本机 NestJS 后端，覆盖静态承载 → `/api` 反代（OPAQUE 登录、鉴权请求）
  → `/socket` 反代（轮询 + WebSocket upgrade）→ 登录态与 MFA。前置（缺一项都会以可读错误失败）：
  1. `apps/admin/dist` 存在（`pnpm --filter @walnut/admin build`）；
  2. 本机 PG / Redis 可用（默认 `127.0.0.1:5432` / `6379`）；
  3. `apps/server/env-local` 已解密（`pnpm setup-env`）；
  4. 目标账号有口令身份：`pnpm walnut db:seed:pg --admin admin --password <pw>`，并把口令放进
     `DESKTOP_SMOKE_PASSWORD`（用户名默认 `admin`，`DESKTOP_SMOKE_USER` 可覆盖）。

  后端由 Playwright 的 webServer 起在独立端口 3300 / 5199，不碰本地 dev 的 3000 / 5173。

## 发版

壳随 `versioning.fixed` 组与全仓同版本；tag 推送后 `.github/workflows/release.yml` 的 `desktop`
job 构建并上传三件套。`dist:pack` 固定带 `--publish never`（本地无 `GH_TOKEN` 也不会尝试上传），
上传只发生在 tag 触发的 release workflow。

首次真实 tag 才能验证的项（真实 runner 打包、GitHub 资产挂接、旧版 → 新版真实下载重启）
列在计划 §5 的「首次真实发版验证清单」。

## 分发（Windows NSIS）

```bash
pnpm --filter @walnut/admin build
pnpm --filter @walnut/desktop dist:pack
```

产物在 `apps/desktop/release/`（已 gitignore，不进 git / turbo 缓存）：

- `WalnutAdmin-<version>.exe` —— NSIS 安装器；assisted 模式，安装过程中可改安装目录，按用户安装
  （不强制管理员权限）。
- `latest.yml` —— electron-updater 的 GitHub provider 清单（版本号 / 文件 / sha512 / size）；
  随 Release 资产一起发布，自动更新直接消费它。
- `WalnutAdmin-<version>.exe.blockmap` —— 增量更新用的块索引，与 `latest.yml` 同批上传。
- `win-unpacked/` —— 未打包目录，可直接运行 `Walnut Admin.exe` 做冒烟。

打包流程包含两步自检：admin dist 必须存在（缺了 `afterPack` 钩子直接失败），
以及 `@electron/fuses` 对最终 exe 烧制并读回校验（关闭 `ELECTRON_RUN_AS_NODE`、
`NODE_OPTIONS`、`--inspect`、`file://` 额外特权；只从 `app.asar` 加载并校验其完整性）。

构建机首次打包会下载 Electron / NSIS / 7zip 资源；网络受限时只在**命令环境**里配镜像
（例如 `ELECTRON_MIRROR`、`ELECTRON_BUILDER_BINARIES_MIRROR`），不要把镜像写进仓库配置。

### 体积构成（为什么安装后 300+ MB）

安装体积的大头是 **Electron 官方运行时本身**，不是业务代码：Electron 45.x（2026-12-19 起 catalog 为 45.8.2）x64 解压后约
357 MiB（`Walnut Admin.exe` 约 239 MiB + `dxcompiler.dll` 24.6 + `resources.pak` 12.8 +
`icudtl.dat` 10.3 + 其余 DLL / Chromium 资源），应用增量（admin dist + `app.asar` + 托盘 /
更新清单）仅约 22 MiB。所以安装包压缩后约 110–130 MiB、安装后约 320–380 MiB 是正常量级；
要进一步显著降低，只能换 Electron 大版本或换运行时，靠打包配置做不到。

> 体积 / 运行时选型的行业依据（2026-12-19）：[Electron 体积与运行时选型调研](../docs/src/zh-CN/content/industry-research/electron-size-and-runtime-research-2026-12-19.md)。当前约 309 MiB 壳 / 111 MiB NSIS 已属 Electron 精简档；**不迁移 Tauri**（离线 WebView2 成本 + 重写量），仅硬指标时做 1–2 周 spike；46 移除同步 `safeStorage`，升 46 前先做异步迁移评估。

当前打包已做的安全裁剪（见 `build/electron-builder.yml`）：

- `electronLanguages` 只保留 `zh-CN` / `en-US`，去掉其余 53 份 Chromium 语言包（约 47.7 MiB）；
- admin dist 作为 extraResources 进包时剔除 loopback 不会命中的 `.gz` / `.br` 预压缩兄弟文件与
  `*.d.ts`（约 6.6 MiB）；
- asar 剔除 source map、`js-yaml` 的浏览器/ESM 产物与 CLI（`dist/`、`bin/`、`argparse`），
  这些都不在 `require()` 的运行时解析路径上（约 1.4 MiB）。

`compression: maximum` 对当前 NSIS 目标**没有收益**，因此未配置：electron-builder 26.18.1 的
NSIS 7z 载荷在 normal / maximum 下都走 `-mx=9`，实测同内容用 normal 重打包 NSIS 字节数不变。
`dxcompiler.dll`、`vk_swiftshader.dll`、`d3dcompiler_47.dll` 等 Chromium 运行库与
`LICENSES.chromium.html` 不建议删（可能影响渲染 / 硬件兼容或违反许可披露）。

### 自动更新（P4）

**通道**：GitHub Releases（`electron-builder.yml` 的 `publish.provider: github`，
owner/repo = `walnut-admin/walnut-admin`，取自 git origin 并写死，避免本地与 CI 依赖远端配置）。
打包态 `resources/app-update.yml` 由 electron-builder 生成，electron-updater 的行为是：

1. 查仓库的 **latest** Release（非 draft、非 prerelease）；
2. 从该 Release 的资产里下载 `latest.yml`（`https://github.com/<owner>/<repo>/releases/download/<tag>/latest.yml`）；
3. 按清单里的 `sha512` 校验并下载 `WalnutAdmin-<version>.exe`（`.blockmap` 用于增量）。

因此发版时 **exe / `.exe.blockmap` / `latest.yml` 三件套必须挂在同一个 Release 里**，
由 `.github/workflows/release.yml` 的 `desktop` job 在 tag 推送后自动完成（`gh release upload --clobber`）。

**检查入口**：

- 启动后延迟 8 秒自动检查一次（避开窗口 / loopback 初始化）；
- 托盘菜单「检查更新」可手动触发（60 秒冷却，避免连点打多轮）；
- **只在打包态启用**：`app.isPackaged === false` 时只记一行日志，不 import electron-updater、不发任何请求。

**更新语义**：

- 发现新版本自动下载（`autoDownload`），`download-progress` 按每 10% 打一条日志（百分比 / 已下载 / 总量 / 速率）；
- 下载完成后弹确认框：「立即重启」→ `quitAndInstall()`；「稍后」→ 退出应用时自动安装
  （`autoInstallOnAppQuit`）；
- 检查 / 下载失败只记日志，不影响壳启动（离线或被网络策略拦截时退化）；
- 未签名（D5）与 Windows NSIS 自洽：electron-updater 在 Windows 上不强制校验发布者签名
  （macOS 的 Squirrel.Mac 才强制），本仓不配 `publisherName`，故不会因未签名而拒绝更新。

### 未签名交付与放行指引（第一版口径，D5）

第一版**不签名**、不引入云签名服务。产物只走内网 / 可信渠道；对外分发出现真实需求时再评估
本地离线签名（OV 证书硬件 token / 开发机手工签），云签名不是默认选项。

#### SmartScreen（首次运行）

1. 双击安装器，若出现「Windows 已保护你的电脑」蓝屏提示，点「更多信息」。
2. 确认应用名与来源后点「仍要运行」。
3. 安装完成后从开始菜单 / 桌面快捷方式启动；后续启动通常不再拦截（除非文件被替换）。

#### Smart App Control（Win11）

Smart App Control（SAC）开启时，未签名且无信誉的应用会被**直接阻断**，且**不能按应用逐条放行**。
可选路径：

- **推荐**：走公司内网软件分发 / 可信渠道（域内白名单、MDM、软件中心），由 IT 统一放行。
- 若目标机器必须保留 SAC：不要通过「关掉 SAC」来绕过；SAC 关闭后只能通过重置 / 重装 Windows
  重新开启，属于不可逆操作，应作为组织级决定。
- 需要临时验证时，使用未开启 SAC 的测试机，或按组织安全策略处理。

#### 完整性核对

分发时把 `latest.yml` 里的 `sha512` 一并给出；接收方可用
`certutil -hashfile WalnutAdmin-<version>.exe SHA512` 对照，确认文件未被替换。

## 工具链覆盖

本端已被仓库「三件套」实际扫到（2026-12-04 R3 用临时违规探针逐项实测，探针已删除）：

| 面               | 命令（本仓入口）                                                         | 本端覆盖                                                                                                                                                     | 实测                                                                    |
| ---------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| 格式             | `pnpm walnut format:check`（oxfmt，唯一真源）                            | `src/**`、`test/**`、`build/**`、`scripts/**`、`*.config.ts`、README                                                                                         | 故意写坏 `src/__coverage_probe.ts` 的行距 / 引号 → `oxfmt --check` 报红 |
| Lint             | `pnpm lint`（`turbo lint` → 本包 `eslint .`，base 预设）                 | 同上 + `package.json`（catalog 例外在 `eslint.config.ts`）                                                                                                   | 未用变量在 `src/` 与 `electron.vite.config.ts` 均被 ESLint 抓住         |
| Lint（快速通道） | `pnpm walnut lint:oxlint`（根 `oxlint.config.ts`）                       | 与 ESLint 同一 ignore 面；correctness 兜底 + 根级采纳的类型感知规则（`options.typeAware: true`）；不跑 `typeCheck`                                           | 重复对象键只被 oxlint 抓住（ESLint 侧该规则由双轨去重段关闭）           |
| 类型             | `pnpm types:check` → 本包 `tsrs --noEmit --pretty`（独立 Rust 检查 CLI） | `src/**/*.ts`、`test/**/*.ts`、`build/**/*.ts`、`scripts/**/*.ts`、`electron.vite.config.ts`、`eslint.config.ts`、`playwright.config.ts`、`vitest.config.ts` | 类型错误在 `src/` 与 `electron.vite.config.ts` 都报红                   |

> **Oxlint 与类型检查的分工（ADR 0031）**：根 `oxlint.config.ts` 开启 `options.typeAware: true` 与 `correctness: error`，运行 correctness 兜底及根级采纳的类型感知规则，`options.typeCheck` 保持 `false`。`typeCheck` 只在 `apps/server` 的 `types:check` 以 `oxlint --type-check --quiet` 启用（tsrs 后端，与类型感知 lint 合跑）；本端仍由 `tsrs --noEmit --pretty` 做完整类型检查，Vue 包仍用 `vue-tsc`。ESLint 继续负责 Vue 模板、本地规则与分层禁令；`lint:oxlint` 不能替代本包的 `pnpm types:check`。

有意排除 / 不适用：

- `src/renderer/index.html` 本身只是 HTML 模板（没有内联脚本）：兜底页逻辑在
  `src/renderer/shell.ts`，随 `src/**/*.ts` 进 lint / 类型检查；HTML 本身由 electron-vite 打包时消费，
  没有 HTML 插件可 lint。
- 本端目前**没有 Vue SFC**，所以 `eslint.config.ts` 用 base 预设而不是 vue 预设；将来 renderer
  长出 `.vue` 时再换预设（文件顶部注释已写判据）。
- `release/`、`test-results/`、`dist/`：构建 / 测试产物，gitignore 且被 oxfmt、ESLint 的 ignore 面排除。
- `build/electron-builder.yml`：打包配置，不进 TS 类型程序。

## 已知限制

- 仅 Windows x64；macOS / Linux 不在第一版范围。
- 未签名：SmartScreen / SAC 的提示按上面的指引处理。
- 自动更新的端到端链路（GitHub Release 资产 → 真实下载 → 重启生效）需首次真实 tag 验证；
  在那之前，旧版本点击「检查更新」会因 Release 里还没有 `latest.yml` 而记一条错误日志（不影响使用）。
- 后端看到的客户端 IP 恒为 `127.0.0.1`（loopback 反代所致），IP 维度风控在桌面端会退化；
  详见 `src/main/loopback.ts` 头部注释与计划风险表。
