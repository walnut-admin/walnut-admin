# @walnut/miniapp

微信小程序骨架（Taro 4.3 + Webpack5 + Vue 3）。本批**零业务内容**：只有一个首页，
用来验证三件事——

1. Taro 的 Webpack5 编译链能产出 weapp 包；
2. pnpm 符号链接的 platform-any 共享包（`@walnut/contract` / `@walnut/utils`）能被
   `compile.include` 拉进 Babel 编译链，产物里没有 `process` / `Buffer` 残留；
3. 主包 ≤ 2MB（`scripts/check-main-package-size.ts` 在 `build` 后置跑）。

## 本机环境准备

### 明天开工前的人工清单

1. 安装**微信开发者工具 Windows 64 位稳定版**（图形化安装，命令行安装器不代为登录）。
2. 打开工具，**扫码登录**微信账号（`project.config.json` 当前是 `touristappid` 游客模式；
   接真实小程序时换成微信公众平台的 AppID）。
3. 工具里进 **设置 → 安全设置**，打开 **服务端口（CLI / HTTP 调用）**。automator 与
   `test:weapp` 都依赖它；不开时用例会优雅 skip 并提示缺什么。
4. 本机后端：`pnpm dev` 默认起在 **3000**，而本端骨架常量是 **3300**（与 desktop 的
   `test:smoke` 同口径）。本地联调要么用 `APP_PORT=3300 pnpm dev` 起后端，要么改
   `src/http/taro-client.ts` 的 `MINIAPP_API_BASE_URL`。

其他环境：

- Node >= 24.15.0、pnpm >= 12.10.0；仓库根 `pnpm install`。
- 开发者工具默认安装路径（automator 会按顺序探测）：
  `C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat`、
  `C:/Program Files/Tencent/微信web开发者工具/cli.bat`、
  `/Applications/wechatwebdevtools.app/Contents/MacOS/cli`。
  装在别处时用环境变量覆盖：`MINIAPP_DEVTOOLS_CLI=<cli.bat 绝对路径>`。
- automator 的调试端口默认 `9420`，可用 `MINIAPP_DEVTOOLS_PORT` 覆盖。

## 本地开发流

```bash
pnpm --filter @walnut/miniapp build:weapp     # 只编译（dist/）
pnpm --filter @walnut/miniapp build           # 编译 + 主包体积核对
pnpm --filter @walnut/miniapp dev             # watch
pnpm --filter @walnut/miniapp bootstrap:weapp # 编译 + 产物存在性 + 主包体积核对
```

用微信开发者工具打开**仓库内 `apps/miniapp` 目录**（不是 dist）：根 `project.config.json` 的
`miniprogramRoot` 指向 `./dist`。automator 用例打开的是 `dist`（Taro 会在产物里生成一份
`miniprogramRoot: './'` 的 project.config.json；taro issue #4439）。

共享包源码接入由 `config/index.ts` 的两层组成，**缺一不可**：

- `mini.compile.include` 用 `realpathSync` 后的真实源码路径匹配（pnpm 符号链接 + webpack
  `resolve.symlinks` 会把 resource 还原成真实路径）；
- `webpackChain` 把 `@walnut/contract` / `@walnut/utils` alias 到包内 `src` 目录，绕开 Taro
  不认 `exports.source` 条件的 resolver。
  只 alias 不 include 时产物里会留 TS 语法；只 include 不 alias 时解析到 `dist/index.js`。

### 编译链（Webpack5）

- **2026 年仍用 Webpack5 的判据**：Taro 的 vite-runner peer 仍锁 Vite ^4（已事实 EOL），
  小程序编译没有 dev server / 真 HMR、Vite 的核心收益不存在；官方默认模板与下载量也都在
  webpack 分支一侧。完整证据与两个重开评估的哨兵见
  [移动端计划的 2026-12-04 D4 复议记录](../../apps/docs/src/zh-CN/content/plans/mobile-miniapp-plan.md)。
- **持久化缓存已开启**（`cache.enable: true`）：开启首跑 15.6s → 命中缓存 4.9s（webpack
  自身 7.15s → 0.59s），产物与开启前逐字节一致；dev 的预编译（prebundle）按 Taro 默认判据
  显式声明为 dev-only，不污染生产包。

### Bootstrap 冒烟（`bootstrap:weapp`）

运行态需要微信开发者工具（打开 `dist`），所以这里的 bootstrap 是**编译级**的：

```bash
pnpm --filter @walnut/miniapp bootstrap:weapp
```

它收口三件事——`taro build --type weapp` 编译通过、`dist/app.json` 存在（产物完整，
避免「主包 0 KB 也算过」）、主包 ≤ 2MB（`scripts/check-main-package-size.ts`）。
任何一步失败都非零退出。它**不进 turbo 的 `test` / CI**：Taro 的 Webpack5 全量编译是
秒级到分钟级的长任务，而真实运行期还依赖本机微信开发者工具；automator 用例是另一条
更重的链路（`test:weapp`）。

## 测试

```bash
pnpm --filter @walnut/miniapp test       # 纯逻辑单测（URL / 信封解包）
pnpm --filter @walnut/miniapp test:weapp # 编译 + 微信开发者工具 automator 冒烟
```

`test`（进 turbo `test`）只测 `src/http/url.ts` 与 `src/http/http-client.ts` 的纯逻辑，
不加载 Taro / 微信全局。

`test:weapp` 的跑法：

```bash
pnpm --filter @walnut/miniapp test:weapp
```

它先 `build:weapp` 出 `dist`，再用 `@weapp-vite/miniprogram-automator` 启动开发者工具，打开 `dist`，
断言首页渲染出共享层的真实值（`Locale.zh_CN`、`/system/locale/message/zh_CN`）。
前置与降级：

- `dist/app.json` 存在；
- 本机装了微信开发者工具，且「设置 → 安全设置」打开了 CLI / HTTP 调用；
- 默认 `cliPath` 找不到时，用 `MINIAPP_DEVTOOLS_CLI` 指向 `cli.bat`；
- 缺 dist 或缺 CLI 时整组**优雅 skip**（控制台写明缺什么），不会把「没装工具」判成失败。

## 发版（发布 = 手动上传微信后台）

本端没有 `miniprogram-ci`、不产出任何 CI 发版资产；发布链路是开发者工具 + 微信公众平台：

1. 装好并登录开发者工具（见「本机环境准备」）。
2. 把 `project.config.json` 的 `appid` 从 `touristappid` 换成真实小程序 AppID。
3. 上传前把 `setting.urlCheck` 改回 `true`，并在微信公众平台「开发管理 → 服务器域名」
   登记接口的 https 合法域名（`http://127.0.0.1:3300` 只允许开发期）。
4. 在开发者工具里打开 `apps/miniapp`，点 **预览** 扫码真机自测；确认后点 **上传**，
   填写版本号与备注。
5. 到微信公众平台「版本管理」：把上传的版本设为体验版做内测，或提交审核 → 审核通过后发布。

`project.config.json` 里 `setting.urlCheck: false` **仅限开发期**：首页直连本机 NestJS
`http://127.0.0.1:3300/w/v1`。真机 / 体验版 / 线上必须改回 `true`，否则请求会被开发者工具 /
微信客户端按域名校验拦下。

## 分发

- 内测：上传后在公众平台设为**体验版**，把体验成员加到成员列表。
- 正式：提交审核并发布，用户在微信里搜索 / 扫码进入小程序。
- 本端不产出可侧载的安装包；「分发」即微信平台内的体验版 / 正式版流转。

## 工具链覆盖

本端已被仓库「三件套」实际扫到（2026-12-04 R3 用临时违规探针逐项实测，探针已删除）：

| 面               | 命令（本仓入口）                                                               | 本端覆盖                                                                                                                                           | 实测                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 格式             | `pnpm walnut format:check`（oxfmt，唯一真源）                                  | `src/**`、`config/**`、`scripts/**`、`test/**`、`*.config.ts`、README                                                                              | 故意写坏 `src/__coverage_probe.ts` 的行距 / 引号 → `oxfmt --check` 报红                                          |
| Lint             | `pnpm lint`（`turbo lint` → 本包 `eslint .`，vue 预设）                        | `src/**`（含 `.vue` 模板）、`config/**`、`scripts/**`、`test/**`、`vitest*.config.ts`                                                              | 未用变量在 `src/` 与 `config/index.ts` 均被 ESLint 抓住；模板里未使用的 `v-for` 别名被 `vue/no-unused-vars` 抓住 |
| Lint（快速通道） | `pnpm walnut lint:oxlint`（根 `.oxlintrc.json`）                               | 与 ESLint 同一 ignore 面；`.vue` 只跑 script 块，模板归 ESLint                                                                                     | 重复对象键只被 oxlint 抓住（ESLint 侧该规则由双轨去重段关闭）                                                    |
| 类型             | `pnpm types:check` → `vue-tsc --noEmit` **和** `vue-tsc -p tsconfig.node.json` | 主程序：`src/**/*.ts`、`src/**/*.vue`、`types/**/*.d.ts`；Node 程序：`config/**`、`scripts/**`、`test/**`、`vitest*.config.ts`、`eslint.config.ts` | 类型错误在 `src/` 与 `config/index.ts` 都报红（后者由第二段 tsconfig.node.json 接住）                            |

`tsconfig` 分治是**有意**的：

- `tsconfig.json` 的 `types: []` 清空自动 `@types`，`src/**` 看不到 `process` / `Buffer`
  —— platform-any 的纯度纪律；
- `tsconfig.node.json` 才给 `config` / `scripts` / `test` / `eslint.config.ts` 补 Node 全局。
  两段由 `types:check` 的 `&&` 串起来：第一段失败时第二段不会跑，修完 src 后再重跑。

有意排除 / 不适用：

- `dist/`：Taro 构建产物，全仓 ignore 面。
- `project.config.json` / `babel.config.json`：构建配置，不进 TS 类型程序（格式由 oxfmt 管）。
- `types/**/*.d.ts`：oxlint 与 ESLint 都不 lint 手写声明文件（ADR 0031），类型正确性由
  `types:check` 承接。
- 微信端 Java / Gradle：本端没有原生工程；小程序运行容器由微信开发者工具提供。

## 占位槽与开发期开关

- `project.config.json` 的 `appid` = `touristappid`（游客模式）。接真实小程序时替换成
  微信公众平台的 AppID。
- `setting.urlCheck: false` **仅限开发期**（理由与改回时机见「发版」一节）。
- 本批不接 `miniprogram-ci`，不产出任何发版资产。
