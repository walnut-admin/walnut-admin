# `@walnut/desktop` — 桌面端壳

Electron + electron-vite 的薄壳：主进程在 `127.0.0.1` 随机端口起 loopback 服务承载
`apps/admin/dist`，并把 `/api`、`/socket` 反代到后端；窗口加载该本地站点，admin 产物零改动。
架构与批次计划见 [`apps/docs` 的桌面计划](../../apps/docs/src/zh-CN/content/plans/desktop-app-plan.md)。

## 开发命令

```bash
pnpm --filter @walnut/admin build        # 先产出 apps/admin/dist（壳的静态根）
pnpm --filter @walnut/desktop dev        # electron-vite dev（渲染层走 dev server）
pnpm --filter @walnut/desktop dev:smoke  # 开发态启动冒烟（起真窗口，约 5s）
pnpm --filter @walnut/desktop build      # 三段构建 → dist/{main,preload,renderer}
pnpm --filter @walnut/desktop test       # 主进程纯逻辑单测
pnpm --filter @walnut/desktop test:smoke # 真 Electron + 真后端冒烟（需要显示环境与 PG/Redis）
```

### Bootstrap 冒烟（`dev:smoke`）

只验「开发态能启动、不报错」：脚本先要一个空闲端口（经 `DESKTOP_DEV_RENDERER_PORT` 交给
renderer），spawn `electron-vite dev`，等到 renderer dev server 就绪行 **且** 主窗口创建 /
renderer 加载完成日志，再观察 3s；期间命中启动级 error（Vite 启动失败、主进程 bootstrap 失败、
`Error:` 栈）即非零退出。结束时按进程树收掉（Windows `taskkill /T /F`），不留 Electron 或
dev server。前置是 `apps/admin/dist` 已构建、本机 Electron 二进制可用。

它**不进 turbo 的 `test` / CI**：真窗口需要显示环境，Linux runner 跑不了；`test:smoke` 另走
Playwright + 真后端，范围更重。两者都不算单元测试。

后端默认指向生产演示站；本机联调时显式覆盖：

```bash
DESKTOP_BACKEND_ORIGIN=http://127.0.0.1:3000/w/v1 \
DESKTOP_SOCKET_ORIGIN=http://127.0.0.1:5173/walnut-path \
pnpm --filter @walnut/desktop dev
```

`DESKTOP_ADMIN_DIST` 可覆盖静态根（开发 / 冒烟用）；打包态由 `process.resourcesPath` 指向
`resources/admin/dist`，不依赖仓库路径。

## 打包（Windows NSIS）

```bash
pnpm --filter @walnut/admin build
pnpm --filter @walnut/desktop dist:pack
```

产物在 `apps/desktop/release/`（已 gitignore，不进 git / turbo 缓存）：

- `WalnutAdmin-<version>.exe` —— NSIS 安装器；assisted 模式，安装过程中可改安装目录，按用户安装（不强制管理员权限）。
- `latest.yml` —— electron-updater 的 GitHub provider 清单（版本号 / 文件 / sha512 / size）；随 Release 资产一起发布，自动更新直接消费它。
- `WalnutAdmin-<version>.exe.blockmap` —— 增量更新用的块索引，与 `latest.yml` 同批上传。
- `win-unpacked/` —— 未打包目录，可直接运行 `Walnut Admin.exe` 做冒烟。

打包流程包含两步自检：admin dist 必须存在（缺了 `afterPack` 钩子直接失败），
以及 `@electron/fuses` 对最终 exe 烧制并读回校验（关闭 `ELECTRON_RUN_AS_NODE`、
`NODE_OPTIONS`、`--inspect`、`file://` 额外特权；只从 `app.asar` 加载并校验其完整性）。

构建机首次打包会下载 Electron / NSIS / 7zip 资源；网络受限时只在**命令环境**里配镜像
（例如 `ELECTRON_MIRROR`、`ELECTRON_BUILDER_BINARIES_MIRROR`），不要把镜像写进仓库配置。

## 自动更新（P4）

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

**发布口径**：壳随 `versioning.fixed` 组与全仓同版本；`dist:pack` 固定带 `--publish never`
（本地无 `GH_TOKEN` 也不会尝试上传），上传只发生在 tag 触发的 release workflow。
首次真实 tag 才能验证的项（真实 runner 打包、GitHub 资产挂接、旧版 → 新版真实下载重启）
列在计划 §5 的「首次真实发版验证清单」。

## 未签名交付与放行指引（第一版口径，D5）

第一版**不签名**、不引入云签名服务。产物只走内网 / 可信渠道；对外分发出现真实需求时再评估
本地离线签名（OV 证书硬件 token / 开发机手工签），云签名不是默认选项。

### SmartScreen（首次运行）

1. 双击安装器，若出现「Windows 已保护你的电脑」蓝屏提示，点「更多信息」。
2. 确认应用名与来源后点「仍要运行」。
3. 安装完成后从开始菜单 / 桌面快捷方式启动；后续启动通常不再拦截（除非文件被替换）。

### Smart App Control（Win11）

Smart App Control（SAC）开启时，未签名且无信誉的应用会被**直接阻断**，且**不能按应用逐条放行**。
可选路径：

- **推荐**：走公司内网软件分发 / 可信渠道（域内白名单、MDM、软件中心），由 IT 统一放行。
- 若目标机器必须保留 SAC：不要通过「关掉 SAC」来绕过；SAC 关闭后只能通过重置 / 重装 Windows
  重新开启，属于不可逆操作，应作为组织级决定。
- 需要临时验证时，使用未开启 SAC 的测试机，或按组织安全策略处理。

### 完整性核对

分发时把 `latest.yml` 里的 `sha512` 一并给出；接收方可用
`certutil -hashfile WalnutAdmin-<version>.exe SHA512` 对照，确认文件未被替换。

## 已知限制

- 仅 Windows x64；macOS / Linux 不在第一版范围。
- 未签名：SmartScreen / SAC 的提示按上面的指引处理。
- 自动更新的端到端链路（GitHub Release 资产 → 真实下载 → 重启生效）需首次真实 tag 验证；
  在那之前，旧版本点击「检查更新」会因 Release 里还没有 `latest.yml` 而记一条错误日志（不影响使用）。
- 后端看到的客户端 IP 恒为 `127.0.0.1`（loopback 反代所致），IP 维度风控在桌面端会退化；
  详见 `src/main/loopback.ts` 头部注释与计划风险表。
