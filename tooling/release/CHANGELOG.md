# @walnut/release

## 0.4.2

### 新功能

- [`f3029bc`](https://github.com/walnut-admin/walnut-admin/commit/f3029bc680d16ae33e0ed098422fb197f74f1bb9) by @Zhaocl1997 **tooling** consolidate dependency security governance

### 修复

- [`147d422`](https://github.com/walnut-admin/walnut-admin/commit/147d422e9cccc2c159eeb3d045c11dfed23a174d) by @Zhaocl1997 **tooling** align release required checks with workflows

## 0.4.1

### 新功能

- [`dcc8f0e`](https://github.com/walnut-admin/walnut-admin/commit/dcc8f0e151ce4808ccccae3932bd0def67a25cda) by @Zhaocl1997 **tooling** add text encoding integrity gate
- [`e4d5968`](https://github.com/walnut-admin/walnut-admin/commit/e4d59686b7ec6f10ff2605ebeae694ee3b43060c) by @Zhaocl1997 **tooling** add verification evidence coverage gate
- [`c675f67`](https://github.com/walnut-admin/walnut-admin/commit/c675f67c6e97d5b3d7ef809d4494f8a6387f5138) by @Zhaocl1997 **tooling** add docs-home gate and Sentry-free build configuration

## 0.4.0

### 新功能

- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`9d0257d`](https://github.com/walnut-admin/walnut-admin/commit/9d0257db1e5cc158af2649fdb69c9662c16ba983) by @Zhaocl1997 **sdk** split sign-sdk, move primitives to crypto-sdk, add device identity SDK core
- [`f73cfe6`](https://github.com/walnut-admin/walnut-admin/commit/f73cfe678d500f2f4288027e3ba10db3726714d6) by @Zhaocl1997 **server** remove signing legacy, integrate device SDK and add docs norms
- [`a9a48fd`](https://github.com/walnut-admin/walnut-admin/commit/a9a48fd9f1d39412c1a758fe7a47b3f61653c068) by @Zhaocl1997 **error-presentation** add 90-code presentation policy package

## 0.3.0

### 新功能

- [`9093ccc`](https://github.com/walnut-admin/walnut-admin/commit/9093ccc6e79b3ec7a2df6857c957957302e66a59) by @Zhaocl1997 **tooling** automate release PR merge workflow
- [`69f497f`](https://github.com/walnut-admin/walnut-admin/commit/69f497fe292d439a0893168b036a69e2ce8765f0) **sign-sdk** add multi-end request signing SDK and pilot integrations
- [`4dda3c3`](https://github.com/walnut-admin/walnut-admin/commit/4dda3c3135ccac8ef98077940a9e02776dd1cfb7) **sign-sdk** merge multi-end request signing SDK pilot
- [`491b553`](https://github.com/walnut-admin/walnut-admin/commit/491b55340d40650b37e11f53a84010df31a281ce) **request** add shared business request layer and wire admin http pipeline
- [`1f7a6f3`](https://github.com/walnut-admin/walnut-admin/commit/1f7a6f3ac78f313d2b006f135051281a58e89190) **crypto-sdk** add stateless crypto SDK and wire admin crypto
- [`fc76ad6`](https://github.com/walnut-admin/walnut-admin/commit/fc76ad62877b67019f11cadd0cb706904fef5bf3) **auth-sdk** add auth session SDK and wire admin session port
- [`c163105`](https://github.com/walnut-admin/walnut-admin/commit/c163105aa9825a7009ef0e72865afa7ec9278118) **storage-sdk** add encrypted storage SDK and Web vault migration

### 重构

- [`228e097`](https://github.com/walnut-admin/walnut-admin/commit/228e0978555ea3469dc43310e4995e762286644f) **sign-sdk** move signing SDK into platform-any/sdk group container

## 0.2.7

### 新功能

- [`a29ee78`](https://github.com/walnut-admin/walnut-admin/commit/a29ee7826e24f666fd7ef3f79d3c13e3bb52d8db) by @Zhaocl1997 **tooling** dedupe 卫生门禁进 prepush/CI/发版电池
- [`a5a34c3`](https://github.com/walnut-admin/walnut-admin/commit/a5a34c3f8d42f906b460630478894f077cf3ed76) by @Zhaocl1997 **tooling** 禁止脚本调用 npx/npm

## 0.2.6

### 修复

- [`81a00fa`](https://github.com/walnut-admin/walnut-admin/commit/81a00fa3c10757bf37b3d569fa7e1eafaed4b5cb) **tooling** 总览按本次新版本反查已消费意图

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650
- [`31bb7b1`](https://github.com/walnut-admin/walnut-admin/commit/31bb7b100bbe8cf84a6ebdb4aef8efce1f909e0a) **tooling** 修复 openapi 门禁必红与 pnpm 直写 changelog 段

## 0.2.0

### 新功能

- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）
- [`cea948b`](https://github.com/walnut-admin/walnut-admin/commit/cea948bcc879dc8c4df68bc938383026260f98db) by @Zhaocl1997 **tooling** C11——契约门禁接进 prepush 与发版电池（30→32 段）
- [`5b5369e`](https://github.com/walnut-admin/walnut-admin/commit/5b5369ee221914ce86940d59b6aa7e3d5160c77a) by @Zhaocl1997 **tooling** parity 四件迁入 contract 命令族并接入 prepush / CI / 发版电池
- [`c073f3b`](https://github.com/walnut-admin/walnut-admin/commit/c073f3ba7614f2af6f5a5ea6fb9b25038fac61bc) by @Zhaocl1997 **tooling** prepush 接入 lint:ui-layers 并同步 CI/发版电池

### 重构

- [`d43fc47`](https://github.com/walnut-admin/walnut-admin/commit/d43fc47829caf991c38743d1b5306f8ab1902334) by @Zhaocl1997 **tooling** release 迁移修正、GitHub 工具改从 scripts 消费、电池加 post-verify
- [`75f0703`](https://github.com/walnut-admin/walnut-admin/commit/75f0703e73f309ed79faa2b4513ff92f22aacd89) by @Zhaocl1997 **tooling** 全仓启用 noUncheckedIndexedAccess 并清零（三刀约 990 处）

### 基建（CI / 构建 / 部署）

- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`396320b`](https://github.com/walnut-admin/walnut-admin/commit/396320b42e12214f7e5bf9b8652e7c9f8f64c97d) by @Zhaocl1997 **tooling** oxfmt 正式接入，ESLint 拆除 stylistic，format:check 进门禁三表
- [`6086088`](https://github.com/walnut-admin/walnut-admin/commit/60860886f37d45c7997e076de794973eaa162319) by @Zhaocl1997 **pnpm** tsrs 影子接线（types:check:tsrs report-only），server tsBuildInfo 分离
- [`6e0e68d`](https://github.com/walnut-admin/walnut-admin/commit/6e0e68db007611fdc41a46f6be2687d884bc2857) by @Zhaocl1997 **pnpm** tsrs 整批转正——types:check 主脚本切换，影子面退役
- [`25cd245`](https://github.com/walnut-admin/walnut-admin/commit/25cd245cb7b041c44683bb714affe69ab5c5fca6) by @Zhaocl1997 **admin** vue-tsc 3.3.14（修 JSONEditor handler 类型+dts 缩减竞态），oxlint 进 prepush
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）

## 0.1.7

### 修复

- [`75030f0`](https://github.com/walnut-admin/walnut-admin/commit/75030f0e29fe2c1dbe81bd822b3f401c9658aa4f) **release** ci / build 类型改为 patch（会随发版交付，放宽前发不出去）

### 基建（CI / 构建 / 部署）

- [`5ee3a50`](https://github.com/walnut-admin/walnut-admin/commit/5ee3a5048ddc8d1033c15d8d12b2934225bc0678) by @Zhaocl1997 **tooling** 新增 workflow shell 语法门禁（逐块 bash -n）+ 五处接线

## 0.1.1

### 新功能

- [`676b7b4`](https://github.com/walnut-admin/walnut-admin/commit/676b7b4435c95f0f03e08ddb474642e116b58d2e) **release** 发版每步打印「第几步 / 共几步 + 任务名」

### 修复

- [`6d4598b`](https://github.com/walnut-admin/walnut-admin/commit/6d4598b7d9c7f3a02b3a11b486ed3c28fe7bca45) **release** 只改基建的提交不再被当成噪声丢弃 —— 归到 `infra` 桶并按 type 参与发版
- [`d26566b`](https://github.com/walnut-admin/walnut-admin/commit/d26566bd5bc831c2ce4baafdef969f4d5ec8dc9b) **release** 载体包改成真实包名 `@walnut/scripts`（上一版自造的 `infra` 被 pnpm 拒了）

## 0.1.0

### 新功能

- [`725a0fc`](https://github.com/walnut-admin/walnut-admin/commit/725a0fc1a40ae502d7359c2b7dea125268189a02) by @Zhaocl1997 **tooling** 抽取 @walnut/commitlint-config 与 @walnut/release 包
- [`edf4b6a`](https://github.com/walnut-admin/walnut-admin/commit/edf4b6acb5bd6ac6325fd6ec41b0b1b53de5df52) by @Zhaocl1997 **release** auto-changeset 按 commit scope 归因包，重构为可测试模块并补 vitest 测试
- [`9100a41`](https://github.com/walnut-admin/walnut-admin/commit/9100a4138cb99f87509895807f34fc87708445e4) by @Zhaocl1997 **tooling** 新增「文档引用」门禁 —— 活文档里的包名与仓库路径必须真实存在
- [`ca07d53`](https://github.com/walnut-admin/walnut-admin/commit/ca07d532bb10416e41e200eed4a5922c36831134) by @Zhaocl1997 **tooling** 新增共享测试预设 @walnut/vitest-config（第 6 个 tooling 包，P3-14）
- [`27b092f`](https://github.com/walnut-admin/walnut-admin/commit/27b092faa080ab1dd2df143fb311ca4fd3ade0af) by @Zhaocl1997 **tooling** 文档代码块门禁落地（F2③）—— 先量后做，把「必须编译」收窄成「必须能解析」
- [`ffb03cb`](https://github.com/walnut-admin/walnut-admin/commit/ffb03cb69f62e31cfdbd856d9e4c0faea488bdd4) by @Zhaocl1997 **tooling** 字数门禁 + 文档架构（F7/F8）+ prepush 长串改成门禁表与并行执行器
- [`3edfa7c`](https://github.com/walnut-admin/walnut-admin/commit/3edfa7c7f42b31ab9ff6164b300d98f15d8dca8d) by @Zhaocl1997 **tooling** turbo 缓存边界门禁 + 三处边界修正
- [`a157e08`](https://github.com/walnut-admin/walnut-admin/commit/a157e08ad960b4b419b1851dcc9f76256fb17b39) by @Zhaocl1997 **tooling** 根级 lint 变成可缓存的 turbo 根任务
- [`8dfde30`](https://github.com/walnut-admin/walnut-admin/commit/8dfde3056634df76017450d7b9a05057d6134805) by @Zhaocl1997 **tooling** 门禁接线反向断言 + catalog 锁步门禁（A1/A2/A3/A4/B1/B2）
- [`cfb7b57`](https://github.com/walnut-admin/walnut-admin/commit/cfb7b575391b0414d541fd3e6d4ce01cbbe34b02) by @Zhaocl1997 **tooling** 新增入口 nginx 安全响应头门禁（lint:nginx-headers）
- [`6cf07f6`](https://github.com/walnut-admin/walnut-admin/commit/6cf07f60014aa4df7568a38386ed4f20dc11a3a6) by @Zhaocl1997 **tooling** 产物去密体检（lint:dist）
- [`b823a01`](https://github.com/walnut-admin/walnut-admin/commit/b823a0116e2adfa552267ce434c0c3a160d56e29) by @Zhaocl1997 **tooling** 源码密钥形态门禁（lint:secrets）—— 被一次真实的 push 拒绝逼出来的
- [`ab240c8`](https://github.com/walnut-admin/walnut-admin/commit/ab240c869695d2b39c6d44417434fed748589f0f) by @Zhaocl1997 **tooling** exports-shape 门禁（lint:exports）+ 对比页状态补齐
- [`cac3590`](https://github.com/walnut-admin/walnut-admin/commit/cac359017cb8424bdfe29c809f170cbaf832abfe) by @Zhaocl1997 **tooling** 新门禁 lint:pre-hooks —— 跑 vite / vue-tsc 的脚本必须先接生成（那次 CI 事故的守卫）
- [`a01d451`](https://github.com/walnut-admin/walnut-admin/commit/a01d45150fdda280b3ce926b82efb112b9153916) by @Zhaocl1997 **tooling** 新增 `lint:dts` —— 手写 .d.ts 关掉 skipLibCheck 查一遍
- [`f0f2636`](https://github.com/walnut-admin/walnut-admin/commit/f0f2636d86b7c7d1783bba4ab241bcbb316348de) by @Zhaocl1997 **tooling** 新增本地规则「注释里不许有 emoji」+ 全仓清理存量
- [`970d669`](https://github.com/walnut-admin/walnut-admin/commit/970d669d20fa89a87aa8eaa99865da294220a4b2) by @Zhaocl1997 **tooling** 新增 `pnpm lint:seed` —— 初始化数据的形态门禁（含 12 条反例用例）
- [`7426bfc`](https://github.com/walnut-admin/walnut-admin/commit/7426bfcf4d0068c4fb97feda2e446418231c3192) by @Zhaocl1997 **tooling** 新增 `pnpm lint:emoji` —— 注释里不许有 emoji（跨所有被跟踪文本文件）+ 常驻文档去 emoji

### 修复

- [`30f6017`](https://github.com/walnut-admin/walnut-admin/commit/30f6017c988950c0f51c05394aefb7d7791bb4ac) by @Zhaocl1997 **release** auto-changeset 显式提及 fixed 组代表包，修复共享包永不升级
- [`3e9d34b`](https://github.com/walnut-admin/walnut-admin/commit/3e9d34b61487e9cb6e05e003b6052251d066acca) by @Zhaocl1997 **release** 归属表里的幽灵包 `@walnut/tooling` + 补上该模块缺失的测试守卫
- [`45b87cd`](https://github.com/walnut-admin/walnut-admin/commit/45b87cddaba3b438c8261836289a1e89d7faf365) by @Zhaocl1997 **tooling** turbo 配置门禁在 CI 上跑不了（Windows-only）+ 补 tags 三条不变量
- [`d4089e3`](https://github.com/walnut-admin/walnut-admin/commit/d4089e3254de4b0379cd8446a467ae641cc74932) by @Zhaocl1997 **tooling** lint 的 --concurrency=auto 换成固定 4（12 worker 偶发 0xC0000005）

### 重构

- [`2f8cb86`](https://github.com/walnut-admin/walnut-admin/commit/2f8cb86e9a946ae92b5d7fd08f556091b581f9f2) by @Zhaocl1997 **release** 接入 changelog-github per-package CHANGELOG，移除 git-cliff 并统一 repository
