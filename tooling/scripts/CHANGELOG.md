# @walnut/scripts

## 0.4.6

### 修复

- [`fc6fddd`](https://github.com/walnut-admin/walnut-admin/commit/fc6fdddbd033579097f986d07b6d784fe83080d5) by @Zhaocl1997 **tooling** 归一化 data-plane 索引定义的等价标识符引号

## 0.4.5

### 修复

- [`900ba28`](https://github.com/walnut-admin/walnut-admin/commit/900ba28d28dedf3c77b76ce506a07e27d197d7e8) by @Zhaocl1997 **server** 新增 #38 legacy realm 前向收敛迁移并登记已评审 DML 例外

## 0.4.4

### 基建（CI / 构建 / 部署）

- [`d0ab60d`](https://github.com/walnut-admin/walnut-admin/commit/d0ab60d7c3f90b76bc842e458e9d19429a02a521) by @Zhaocl1997 **tooling** 修复 release verify 缺少 Playwright headless-shell 安装

## 0.4.3

### 修复

- [`fc88b5f`](https://github.com/walnut-admin/walnut-admin/commit/fc88b5fb2a5ca3c6c02fcee1fecc1ff964d5c20e) by @Zhaocl1997 **tooling** 修复 Cloudflare Oxlint 采纳规则命中的跨包源码
- [`ec6a4fd`](https://github.com/walnut-admin/walnut-admin/commit/ec6a4fd41f70cf5b8645e73b43d8ea1f12413432) by @Zhaocl1997 **tooling** 等待 OPAQUE ready 后再创建 seed serverSetup

### 性能

- [`7d2dac8`](https://github.com/walnut-admin/walnut-admin/commit/7d2dac8b5abcc3dae612cb153a8ce652f461289c) by @Zhaocl1997 **admin** 启用路由级 CSS 拆分并移除 untyper 依赖

### 基建（CI / 构建 / 部署）

- [`13baa9c`](https://github.com/walnut-admin/walnut-admin/commit/13baa9cd9fde3d4843daa204edf6ecf8eb19bffd) by @Zhaocl1997 **deploy** OpenAPI job 改为无数据库、无密钥的纯静态检查
- [`dffa017`](https://github.com/walnut-admin/walnut-admin/commit/dffa01754b9321c2c105227ee515864c93e56b1d) by @Zhaocl1997 **tooling** 按需安装浏览器并补跑根文件扫描测试

## 0.4.2

### 新功能

- [`f3029bc`](https://github.com/walnut-admin/walnut-admin/commit/f3029bc680d16ae33e0ed098422fb197f74f1bb9) by @Zhaocl1997 **tooling** consolidate dependency security governance

### 修复

- [`61a4712`](https://github.com/walnut-admin/walnut-admin/commit/61a4712e575e8a37278d629e33ec8ac02cc607a0) by @Zhaocl1997 **tooling** bound smoke static server paths to dist root
- [`6268253`](https://github.com/walnut-admin/walnut-admin/commit/6268253e7b3651479d37f6bc559c5079b8f628ad) by @Zhaocl1997 **tooling** inline smoke path boundary guard for CodeQL
- [`469d918`](https://github.com/walnut-admin/walnut-admin/commit/469d9181217e7b7341af06b59bfff18950d28472) by @Zhaocl1997 **deploy** harden release and deployment failure paths
- [`2a408bc`](https://github.com/walnut-admin/walnut-admin/commit/2a408bc8ccee51cc8917efe761cb927495d09033) by @Zhaocl1997 **tooling** harden CI gates and operational workflows

## 0.4.1

### 新功能

- [`dcc8f0e`](https://github.com/walnut-admin/walnut-admin/commit/dcc8f0e151ce4808ccccae3932bd0def67a25cda) by @Zhaocl1997 **tooling** add text encoding integrity gate
- [`e4d5968`](https://github.com/walnut-admin/walnut-admin/commit/e4d59686b7ec6f10ff2605ebeae694ee3b43060c) by @Zhaocl1997 **tooling** add verification evidence coverage gate
- [`c675f67`](https://github.com/walnut-admin/walnut-admin/commit/c675f67c6e97d5b3d7ef809d4494f8a6387f5138) by @Zhaocl1997 **tooling** add docs-home gate and Sentry-free build configuration

### 修复

- [`66bba44`](https://github.com/walnut-admin/walnut-admin/commit/66bba440525eac9a53efeff98d1cfb16e3d05a71) by @Zhaocl1997 **contract** align policy-center mutation wire schema and add parity drift gate

### 重构

- [`0a80e15`](https://github.com/walnut-admin/walnut-admin/commit/0a80e151b3c160baf7c7289b5420dd6c0a50b277) by @Zhaocl1997 **tooling** derive docs version from package metadata

## 0.4.0

### 新功能

- [`cc80f63`](https://github.com/walnut-admin/walnut-admin/commit/cc80f6363f99d560a00cd196d5d788ae813891a8) by @Zhaocl1997 **scripts** add db:auth-readiness production gate
- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`5e674da`](https://github.com/walnut-admin/walnut-admin/commit/5e674da7f36ccd9a4d4ffb1ef2d6e8b98da5c7e1) by @Zhaocl1997 **server** response signing v3, SignGuard split and MFA login fix
- [`9d0257d`](https://github.com/walnut-admin/walnut-admin/commit/9d0257db1e5cc158af2649fdb69c9662c16ba983) by @Zhaocl1997 **sdk** split sign-sdk, move primitives to crypto-sdk, add device identity SDK core
- [`f73cfe6`](https://github.com/walnut-admin/walnut-admin/commit/f73cfe678d500f2f4288027e3ba10db3726714d6) by @Zhaocl1997 **server** remove signing legacy, integrate device SDK and add docs norms

### 修复

- [`5cfcb40`](https://github.com/walnut-admin/walnut-admin/commit/5cfcb40fecc992573d278ce1737efa98da7c62db) by @Zhaocl1997 **tooling** avoid single-arg Array constructor in doc-norm gate
- [`fef4462`](https://github.com/walnut-admin/walnut-admin/commit/fef446268b4aff59ef38c4fb9f252c171c92fd39) by @Zhaocl1997 **scripts** satisfy new oxlint correctness rules

### 重构

- [`fcae7cf`](https://github.com/walnut-admin/walnut-admin/commit/fcae7cfc65d196141cb7e5a339ab68f8136b71d6) by @Zhaocl1997 **utils** drop v1 raw builder and move terminal auth copy

## 0.3.2

## 0.3.0

### 新功能

- [`0c40a88`](https://github.com/walnut-admin/walnut-admin/commit/0c40a880e806e74c5ca38009b40edecbab13a821) **tooling** enforce adminSignup defaults in seed checks
- [`3b02fd7`](https://github.com/walnut-admin/walnut-admin/commit/3b02fd7342d48b0e7de8e0d73842fa113949772d) **tooling** emit strict opaque-v1 credential metadata
- [`c644225`](https://github.com/walnut-admin/walnut-admin/commit/c644225175b4aff3e14e2423c69054d142dc12c0) **tooling** enforce policy key seed boundaries
- [`fea45ad`](https://github.com/walnut-admin/walnut-admin/commit/fea45ad7377d6af3f7dddca3b5fa5503d029ff58) **deploy** harden monitoring alerts, worker heartbeat, and nginx SSE routing
- [`fccd148`](https://github.com/walnut-admin/walnut-admin/commit/fccd148507be5276680f913802c4002c9f756041) **tooling** add Demo-Prod data plane and deterministic demo dataset
- [`491b553`](https://github.com/walnut-admin/walnut-admin/commit/491b55340d40650b37e11f53a84010df31a281ce) **request** add shared business request layer and wire admin http pipeline
- [`1f7a6f3`](https://github.com/walnut-admin/walnut-admin/commit/1f7a6f3ac78f313d2b006f135051281a58e89190) **crypto-sdk** add stateless crypto SDK and wire admin crypto
- [`fc76ad6`](https://github.com/walnut-admin/walnut-admin/commit/fc76ad62877b67019f11cadd0cb706904fef5bf3) **auth-sdk** add auth session SDK and wire admin session port
- [`c163105`](https://github.com/walnut-admin/walnut-admin/commit/c163105aa9825a7009ef0e72865afa7ec9278118) **storage-sdk** add encrypted storage SDK and Web vault migration
- [`ec1c561`](https://github.com/walnut-admin/walnut-admin/commit/ec1c561e6bfa30bc4ea629e845c6c3bfbb67c855) **tooling** unify four SDK tsdown bundles and bundle verification

### 修复

- [`3e45a9f`](https://github.com/walnut-admin/walnut-admin/commit/3e45a9f554d9856820ee0753b39d4b5dc6fefffc) **tooling** harden data-plane privacy redaction
- [`1b48d4f`](https://github.com/walnut-admin/walnut-admin/commit/1b48d4f07151f7e4d58fd910e53ecab1cfd7573b) **server** drop monitor visitor unique index
- [`33a6fcd`](https://github.com/walnut-admin/walnut-admin/commit/33a6fcd456923a8b07e91d8ec8f3f031cfa6b7fe) **server** final round7 lint, format and contract approvals
- [`79bfafa`](https://github.com/walnut-admin/walnut-admin/commit/79bfafa9e2344c115c5c663690399b7395c80486) **admin** drop retired sensitive retry flag and update round7 warning ledger

### 重构

- [`70af2f9`](https://github.com/walnut-admin/walnut-admin/commit/70af2f961f1578bb4c48af920f1b68382c81ae00) **contract** remove dead self-service permission points
- [`228e097`](https://github.com/walnut-admin/walnut-admin/commit/228e0978555ea3469dc43310e4995e762286644f) **sign-sdk** move signing SDK into platform-any/sdk group container

### 基建（CI / 构建 / 部署）

- [`3e0941e`](https://github.com/walnut-admin/walnut-admin/commit/3e0941e5b9ffa09e708e7a40a445bea4315b5ccc) **tooling** upgrade GitHub Actions to node24 majors and osv-scanner v2.8.0

## 0.2.8

### 修复

- [`b2ce623`](https://github.com/walnut-admin/walnut-admin/commit/b2ce623bbe5f4c795509c523e3e796baa34e3fb8) by @Zhaocl1997 **deploy** include api migrations in backend image and serialize recreate

## 0.2.7

### 新功能

- [`061a436`](https://github.com/walnut-admin/walnut-admin/commit/061a4368086bb4e5c770c1c7e0c79238310cc27b) by @Zhaocl1997 **tooling** reconcile 升级三向对账并生成 auto-triage 规则内容
- [`a29ee78`](https://github.com/walnut-admin/walnut-admin/commit/a29ee7826e24f666fd7ef3f79d3c13e3bb52d8db) by @Zhaocl1997 **tooling** dedupe 卫生门禁进 prepush/CI/发版电池
- [`76645fd`](https://github.com/walnut-admin/walnut-admin/commit/76645fd9380f3f82e6621eb5fe093646ef6afcfc) by @Zhaocl1997 **tooling** 集成 osv-scanner 第二审计源（投影生成器 + CI weekly + SBOM）
- [`efa304d`](https://github.com/walnut-admin/walnut-admin/commit/efa304d59c8a0c75e2a8ca2e010bb1d3cb16fcde) by @Zhaocl1997 **tooling** docs-refs 登记迁移规划中的待落地路径
- [`e239d23`](https://github.com/walnut-admin/walnut-admin/commit/e239d233bdf462e9a1fdefe6a6ca35002b61839d) by @Zhaocl1997 **miniapp** axios 请求层与首页真实接口接入（纯逻辑接缝 + 传输适配）
- [`88778f3`](https://github.com/walnut-admin/walnut-admin/commit/88778f3981366921726172cb254aaedbeec3af14) by @Zhaocl1997 **http** 上收 platform-any 并新增 ADR 0041（miniapp/admin 跨端复用）
- [`5672cfa`](https://github.com/walnut-admin/walnut-admin/commit/5672cfa84895e03dbb6bd13777d044d0455b094d) by @Zhaocl1997 **contract** 多端契约、错误码与缓存键收口
- [`a509586`](https://github.com/walnut-admin/walnut-admin/commit/a509586c68f63fd36406780628ed2d332b3844c5) by @Zhaocl1997 **tooling** 登录标识审计与 canonical 迁移
- [`5abe05f`](https://github.com/walnut-admin/walnut-admin/commit/5abe05f76a333b7f895e16e4494e1ca565c38f4f) by @Zhaocl1997 **server** Q1 QR 登录端点
- [`b595763`](https://github.com/walnut-admin/walnut-admin/commit/b5957634e53f1835f740f26a91a0edabd29527d2) by @Zhaocl1997 **server** D0 device intent 端点
- [`f87644c`](https://github.com/walnut-admin/walnut-admin/commit/f87644c06cca9ad4c095403dbdc8cf040b9eeb46) by @Zhaocl1997 **server** D1 设备密钥端点
- [`a2ccb88`](https://github.com/walnut-admin/walnut-admin/commit/a2ccb88920d2d04aaa68fae68ba32840897e9f0d) by @Zhaocl1997 **tooling** auth:manifest 与源码 digest
- [`a5a34c3`](https://github.com/walnut-admin/walnut-admin/commit/a5a34c3f8d42f906b460630478894f077cf3ed76) by @Zhaocl1997 **tooling** 禁止脚本调用 npx/npm
- [`23c396b`](https://github.com/walnut-admin/walnut-admin/commit/23c396b80c68bd3285481f017374255e6060c65f) by @Zhaocl1997 **tooling** reconcile 输出 EPSS 并校验登记 owner/review-by 元数据
- [`dd2bfd5`](https://github.com/walnut-admin/walnut-admin/commit/dd2bfd53a113e9243a4bab9af7bc77a188d7badb) by @Zhaocl1997 **tooling** 依赖安全例外登记迁至 dependency-exceptions.yaml（单一真源 + 投影/门禁改造）

### 修复

- [`cdf1cb3`](https://github.com/walnut-admin/walnut-admin/commit/cdf1cb39a12425c5935222bf5dbb56a0415c3358) by @Zhaocl1997 **pnpm** audit 登记键迁移 audit.ignore 并启用 ignorePrune
- [`4e6e6ea`](https://github.com/walnut-admin/walnut-admin/commit/4e6e6ead8cdc21a08f4be91b5fdfb5a79127c78c) by @Zhaocl1997 **server** OAuth 结果页静态化并移除 hbs 视图引擎（GHSA-7f5c 欠账清零）
- [`ff6552d`](https://github.com/walnut-admin/walnut-admin/commit/ff6552dfe8bba6e5fce48c8da448a14557c32a8f) by @Zhaocl1997 **tooling** check-catalog-lockstep 支持 scoped override selector 判定
- [`aa9f8c6`](https://github.com/walnut-admin/walnut-admin/commit/aa9f8c6704c024049b320b8518daa345a6967609) by @Zhaocl1997 **server** 默认配置止血（defaultRole/OTP 注册/visitor 设备）
- [`d83dbfa`](https://github.com/walnut-admin/walnut-admin/commit/d83dbfa8d170a78010b2064f26c5ed4e0da75292) by @Zhaocl1997 **tooling** 管道输出处理 EAGAIN 背压与部分写（修复 E2E 夜跑构建日志写入崩溃）
- [`cb5703d`](https://github.com/walnut-admin/walnut-admin/commit/cb5703d2cdfd99a3968b63477c2688f6ef93efee) by @Zhaocl1997 **docker** split backend image layers and bound registry pushes

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.1

### 新功能

- [`ed2a092`](https://github.com/walnut-admin/walnut-admin/commit/ed2a092dd2ab50c9af686340cb3577d13e7b200a) by @Zhaocl1997 **tooling** 新增 worktree:init 并修 worktree 门禁根判定

## 0.2.0

### 新功能

- [`b5837c3`](https://github.com/walnut-admin/walnut-admin/commit/b5837c3f3f54361d315cd407f94f6a35097fc291) by @Zhaocl1997 **tooling** 新增仓库级命令表与按名解析
- [`349e10f`](https://github.com/walnut-admin/walnut-admin/commit/349e10f8bbf94e0cd304530b7f852df9c4bd84ac) by @Zhaocl1997 **tooling** 新增统一入口 pnpm walnut
- [`2d41b22`](https://github.com/walnut-admin/walnut-admin/commit/2d41b22779705136d49e8b26b5cab60de5759525) by @Zhaocl1997 **tooling** clean:all 改为入口进程内删除
- [`9624c76`](https://github.com/walnut-admin/walnut-admin/commit/9624c7687611783eec373b53ab3120f719204160) by @Zhaocl1997 **tooling** GitHub 工具下沉共享 lib
- [`9ed2ccd`](https://github.com/walnut-admin/walnut-admin/commit/9ed2ccd3df3b0e6d7ae90cba40a58860745c4242) by @Zhaocl1997 **tooling** docs:version 刷新文档站版本号
- [`688ab8d`](https://github.com/walnut-admin/walnut-admin/commit/688ab8d930eac570a543507a78afe566a0d66a4f) by @Zhaocl1997 **tooling** post-verify 行为测试接成门禁
- [`df9c9ad`](https://github.com/walnut-admin/walnut-admin/commit/df9c9ad0cdd218ef8ae88df38fd823a1c4062834) by @Zhaocl1997 **tooling** 推送前门禁——重道互斥、逐段预算、原生崩溃识别
- [`276116b`](https://github.com/walnut-admin/walnut-admin/commit/276116b060751e890b4f278bf705805c39bc5cb5) by @Zhaocl1997 **tooling** 本地 CI 的 admin 构建关闭 Sentry 上传
- [`d7dd07f`](https://github.com/walnut-admin/walnut-admin/commit/d7dd07f9375e890be6fba5b9f07952966235097f) by @Zhaocl1997 **tooling** 命令表新增 gen:doc
- [`7057f74`](https://github.com/walnut-admin/walnut-admin/commit/7057f746b3f5b8a3d87797660845b5d3f621ad1a) by @Zhaocl1997 **tooling** 命令表新增 e2e 入口
- [`c6a23d8`](https://github.com/walnut-admin/walnut-admin/commit/c6a23d83cffac33c99ff54b284e870271a5a3562) by @Zhaocl1997 **tooling** 命令表新增 e2e:stack:* / e2e:clean / e2e:redis-gc
- [`6dc1cd8`](https://github.com/walnut-admin/walnut-admin/commit/6dc1cd8a8f56ddfa33a8f2c7543cd98a93e1047c) by @Zhaocl1997 **e2e** stack-per-profile——profile 真源、IP 段偏移、锁嵌套与栈命令感知
- [`2fe256e`](https://github.com/walnut-admin/walnut-admin/commit/2fe256e4e79ccf28a7e24718d51ad75b15f71a13) by @Zhaocl1997 **e2e** pages/journey 两 profile 与 CI matrix 扩至 5 job
- [`aaf602e`](https://github.com/walnut-admin/walnut-admin/commit/aaf602e90304dd8840cd041b786fcfb334082706) by @Zhaocl1997 **e2e** 新增 e2e:default 入口；自愈标记按消费者隔离
- [`239f73b`](https://github.com/walnut-admin/walnut-admin/commit/239f73bfa62b61a6bccd138c68a72dd2b1fb0c9a) by @Zhaocl1997 **tooling** db:credential-check 口令凭证探针命令
- [`8e5b5f8`](https://github.com/walnut-admin/walnut-admin/commit/8e5b5f82ba444d99b4b1cc1732233687873b2717) by @Zhaocl1997 **tooling** prepush 对 Windows 原生崩溃（0xC0000005）自动重试一次
- [`dd0ed33`](https://github.com/walnut-admin/walnut-admin/commit/dd0ed3340a8d9253fc6efe53a7a1b5b79c1942bc) by @Zhaocl1997 **tooling** 前端循环依赖门禁与首屏载荷预算门禁
- [`0d6e7fe`](https://github.com/walnut-admin/walnut-admin/commit/0d6e7fe13c183de99fd4290d73b0094d3e432b83) by @Zhaocl1997 **tooling** C12——解开 menu glob 真环与 demo 自环，eager glob 边纳入 cycles 判定
- [`959859f`](https://github.com/walnut-admin/walnut-admin/commit/959859f180dd6cb88879b2c9aa17d67ddb3cd29c) by @Zhaocl1997 **tooling** C13 首屏专项——懒包组 4→19、入口闭包 -40%，门禁三件套固化
- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）
- [`e3447f2`](https://github.com/walnut-admin/walnut-admin/commit/e3447f2f4c047543daca74dd0ffffc3463b4c9aa) by @Zhaocl1997 **admin** Sentry replay 本地化——@sentry/replay 直依赖去第三方 CDN
- [`7532e4a`](https://github.com/walnut-admin/walnut-admin/commit/7532e4aab5b29beb142e867dc3e2a422d530d9cc) by @Zhaocl1997 **server** ESM P3——deploy staging 断言产品化 + WSL 真实部署实测 + ESM 迁移/seed 验证
- [`1f373f4`](https://github.com/walnut-admin/walnut-admin/commit/1f373f4a999dc794ccf9312ea0daaba303ab10d1) by @Zhaocl1997 **tooling** C11——Spectral/oasdiff 契约工具（contract:lint / contract:diff）
- [`cea948b`](https://github.com/walnut-admin/walnut-admin/commit/cea948bcc879dc8c4df68bc938383026260f98db) by @Zhaocl1997 **tooling** C11——契约门禁接进 prepush 与发版电池（30→32 段）
- [`d88b908`](https://github.com/walnut-admin/walnut-admin/commit/d88b9083718ec7fa0eb292d416c2a7f308cbbb7c) by @Zhaocl1997 **tooling** 契约 diff 的 WARN 收敛账本与 fail-on WARN 档位
- [`5b5369e`](https://github.com/walnut-admin/walnut-admin/commit/5b5369ee221914ce86940d59b6aa7e3d5160c77a) by @Zhaocl1997 **tooling** parity 四件迁入 contract 命令族并接入 prepush / CI / 发版电池
- [`a326a86`](https://github.com/walnut-admin/walnut-admin/commit/a326a869fb08deb5bccd68ec6c420cd4f1aade08) by @Zhaocl1997 **contract** 路由占位语法统一为 {id}（parity 归一 + admin 消费面同步）
- [`6faab53`](https://github.com/walnut-admin/walnut-admin/commit/6faab537a2db7bcdebd593d39b94306d7183e7af) by @Zhaocl1997 **ui** 建立 @walnut/ui 包并迁移 DatePicker/InputNumber/Switch
- [`b54486d`](https://github.com/walnut-admin/walnut-admin/commit/b54486de929445ae3347a43e16e7dda653244296) by @Zhaocl1997 **tooling** 新增 lint:ui-layers 门禁
- [`c073f3b`](https://github.com/walnut-admin/walnut-admin/commit/c073f3ba7614f2af6f5a5ea6fb9b25038fac61bc) by @Zhaocl1997 **tooling** prepush 接入 lint:ui-layers 并同步 CI/发版电池
- [`b42ce0d`](https://github.com/walnut-admin/walnut-admin/commit/b42ce0ddb79843d53527b6866f542eaeb0bfd36f) by @Zhaocl1997 **ui-composite** 建包并把 5 个 composite 组件从 base 平移
- [`a41b145`](https://github.com/walnut-admin/walnut-admin/commit/a41b1451d06fc95a4b2b0ef61433f16c0190faac) by @Zhaocl1997 **tooling** lint:ui-layers 增加跨层依赖方向检查
- [`25576ec`](https://github.com/walnut-admin/walnut-admin/commit/25576ec472aac88c9faf4feb5d9d8f593fa1aca7) by @Zhaocl1997 **ui-motion** 建立 motion 子包与机械登记面
- [`1ae8932`](https://github.com/walnut-admin/walnut-admin/commit/1ae89323015464868f5b9b580640e208345b89f4) by @Zhaocl1997 **tooling** lint:ui-layers 增加 motion 禁 naive-ui 守卫
- [`859b24e`](https://github.com/walnut-admin/walnut-admin/commit/859b24eb0e10367831e24882ac98db56c3941f8b) by @Zhaocl1997 **ui-plugin** 建包并登记 optional peer 形态
- [`c830326`](https://github.com/walnut-admin/walnut-admin/commit/c8303262d01e846c8379ef5200bdec624218ca7a) by @Zhaocl1997 **tooling** lint:ui-layers 增加 plugin 依赖声明守卫
- [`40caba9`](https://github.com/walnut-admin/walnut-admin/commit/40caba94b184dcaf7bd01fa1abbb8712930e9a7d) by @Zhaocl1997 **tooling** 机械核对 plugin optional peer 三处登记
- [`90810d4`](https://github.com/walnut-admin/walnut-admin/commit/90810d4d1f553812fc2251ed742cca9e321f0ab0) by @Zhaocl1997 **tooling** lint:ui-layers 新增 naive 私有路径规则
- [`e636764`](https://github.com/walnut-admin/walnut-admin/commit/e636764c1a564e643306e651811f07993a527fd5) by @Zhaocl1997 **admin** IconPicker / WFormItem 接入 form-item 座位

### 修复

- [`7961dc4`](https://github.com/walnut-admin/walnut-admin/commit/7961dc48d18097ef7849308fd4a60ac7cafd2226) by @Zhaocl1997 **tooling** db:seed:pg --admin 的 OPAQUE 注册补 identifiers
- [`43f11ef`](https://github.com/walnut-admin/walnut-admin/commit/43f11ef570e9d8e7e3bbecf862477e48b81c9917) by @Zhaocl1997 **e2e** GC 补锁键族、数据路径清单合一与 stack status --strict
- [`f6c4678`](https://github.com/walnut-admin/walnut-admin/commit/f6c4678f72056227c1772894bd6572fe766877b4) by @Zhaocl1997 **server** password 身份落库改走 AES 加密与盐化哈希
- [`65fe3b2`](https://github.com/walnut-admin/walnut-admin/commit/65fe3b2cdcdb98253e318abb10d16f16dad778d0) by @Zhaocl1997 **tooling** check-dist-secrets argv 转发与 dist-staging 纳入扫描
- [`f17e08f`](https://github.com/walnut-admin/walnut-admin/commit/f17e08f8ed57f9c35302beca9fcd2dc8e4d45e26) by @Zhaocl1997 **pnpm** catalog-lockstep 识别 override 覆盖形态，文档收口 tsrs 转正态
- [`4504406`](https://github.com/walnut-admin/walnut-admin/commit/45044065974fe13195df8ba2c731985142204732) by @Zhaocl1997 **tooling** 消掉两处 type-aware 真实缺陷（诊断消息链与异步 forEach 陷阱）
- [`f4ccc2f`](https://github.com/walnut-admin/walnut-admin/commit/f4ccc2fa32e3ea09ac1368ec879d0f18dddc7c7d) by @Zhaocl1997 **tooling** C11——oasdiff 探测超时放宽到 30s（杀软/满载下的假『工具缺失』）
- [`a09a87e`](https://github.com/walnut-admin/walnut-admin/commit/a09a87ef80203003d3965e3f84c3692556e3fff7) by @Zhaocl1997 **tooling** 契约 diff 的镜像覆盖、WARN 口径与放行表生命周期
- [`fbe9ba9`](https://github.com/walnut-admin/walnut-admin/commit/fbe9ba99144366cfc4e92704b854d768b67c283c) by @Zhaocl1997 **tooling** maskSource 识别正则字面量，注释不再被引号带偏
- [`3528492`](https://github.com/walnut-admin/walnut-admin/commit/3528492aa99ad691445a0bab9fbf0b5b9a8891c8) by @Zhaocl1997 **tooling** lint:ui-layers 修字符串假红与 manifest/层覆盖 fail-open
- [`d52528c`](https://github.com/walnut-admin/walnut-admin/commit/d52528ca2d25c37f318fca3066be39f5fd4de438) by @Zhaocl1997 **tooling** platform-web 包必须同时声明 shared tag

### 性能

- [`602b9e3`](https://github.com/walnut-admin/walnut-admin/commit/602b9e3d64ab92f6b08b55261610a3736d49aba1) by @Zhaocl1997 **admin** C15 二级刀——opaque 与 sentry replay 出首屏（入口再 -23.2%）

### 重构

- [`7679c76`](https://github.com/walnut-admin/walnut-admin/commit/7679c76e95eee9c1ca66afce5a2d61cdb1dba3ea) by @Zhaocl1997 **tooling** scripts 迁移适配——仓库根定位 / workspace 枚举 / 基础 lib
- [`207e448`](https://github.com/walnut-admin/walnut-admin/commit/207e44830d39b548f9a7fe62d8dedfbb844234df) by @Zhaocl1997 **tooling** db / env / scaffold / smoke 迁移修正
- [`c136417`](https://github.com/walnut-admin/walnut-admin/commit/c1364175318954aa37c5ca2f167c4575389bd911) by @Zhaocl1997 **tooling** 本地 CI 通道接入命令表
- [`71f1415`](https://github.com/walnut-admin/walnut-admin/commit/71f1415f8159d8a75f9c6b06ea433ebb85b46dab) by @Zhaocl1997 **tooling** 其余门禁模块适配入口形态、守卫测试重写
- [`dc93c47`](https://github.com/walnut-admin/walnut-admin/commit/dc93c473cc3bbbfd282b2ae67a2862650597105c) by @Zhaocl1997 **tooling** check-pre-hooks 消费者名单数据驱动，P0 类型检查基线留档
- [`75f0703`](https://github.com/walnut-admin/walnut-admin/commit/75f0703e73f309ed79faa2b4513ff92f22aacd89) by @Zhaocl1997 **tooling** 全仓启用 noUncheckedIndexedAccess 并清零（三刀约 990 处）
- [`fdc99ae`](https://github.com/walnut-admin/walnut-admin/commit/fdc99ae9c9fde227fc4b5c93720610fe04092094) by @Zhaocl1997 **ui** 组容器化并将 @walnut/ui 下沉 base/
- [`9dfead4`](https://github.com/walnut-admin/walnut-admin/commit/9dfead4b63e2f8f42534b600882f40b500410f36) by @Zhaocl1997 **hoc** 删除 WithValue HOC 并清理依赖与全仓引用

### 基建（CI / 构建 / 部署）

- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`396320b`](https://github.com/walnut-admin/walnut-admin/commit/396320b42e12214f7e5bf9b8652e7c9f8f64c97d) by @Zhaocl1997 **tooling** oxfmt 正式接入，ESLint 拆除 stylistic，format:check 进门禁三表
- [`6ee45d6`](https://github.com/walnut-admin/walnut-admin/commit/6ee45d62353e1a0cf516e7c8719d72efbb445c6a) by @Zhaocl1997 **tooling** oxlint 双轨接入（correctness 兜底+去重两段式），lint:oxlint 进 CI
- [`6086088`](https://github.com/walnut-admin/walnut-admin/commit/60860886f37d45c7997e076de794973eaa162319) by @Zhaocl1997 **pnpm** tsrs 影子接线（types:check:tsrs report-only），server tsBuildInfo 分离
- [`6e0e68d`](https://github.com/walnut-admin/walnut-admin/commit/6e0e68db007611fdc41a46f6be2687d884bc2857) by @Zhaocl1997 **pnpm** tsrs 整批转正——types:check 主脚本切换，影子面退役
- [`25cd245`](https://github.com/walnut-admin/walnut-admin/commit/25cd245cb7b041c44683bb714affe69ab5c5fca6) by @Zhaocl1997 **admin** vue-tsc 3.3.14（修 JSONEditor handler 类型+dts 缩减竞态），oxlint 进 prepush
- [`413f6ad`](https://github.com/walnut-admin/walnut-admin/commit/413f6ad995baa187304a190d3e1f85d1a29032bb) by @Zhaocl1997 **pnpm** knip 修绿（142→0）与依赖卫生，docs 接入 vue-tsc，迁移 Ledger 落盘
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）
- [`ca080bf`](https://github.com/walnut-admin/walnut-admin/commit/ca080bf06d76f5045711d84a3f20fd82f914d054) by @Zhaocl1997 **tooling** review 收口——规则选项对齐/排序所有权窄版/ignore 语义/check 入口
- [`9a51303`](https://github.com/walnut-admin/walnut-admin/commit/9a51303c01e9fb1f747f2a6117ba0aeefa3e7be3) by @Zhaocl1997 **tooling** C11——openapi job 接契约 lint 与 main 基线 breaking diff

## 0.1.24

### 修复

- [`65e18c8`](https://github.com/walnut-admin/walnut-admin/commit/65e18c8a61f8531ef8251e698595bffe9f4d8459) **tooling** 产物冒烟支持模拟后端故障，负对照断言错误屏

## 0.1.7

### 基建（CI / 构建 / 部署）

- [`5ee3a50`](https://github.com/walnut-admin/walnut-admin/commit/5ee3a5048ddc8d1033c15d8d12b2934225bc0678) by @Zhaocl1997 **tooling** 新增 workflow shell 语法门禁（逐块 bash -n）+ 五处接线
- [`6be9d81`](https://github.com/walnut-admin/walnut-admin/commit/6be9d81d21b4bfaec20c217af935e4debda07131) by @Zhaocl1997 **tooling** CI 的 admin 构建改为 --force（缓存掩盖过一次发版事故）

## 0.1.3

### 修复

- [`7aee87d`](https://github.com/walnut-admin/walnut-admin/commit/7aee87d301eeb42c7c0f1e2f877b6db968c281ca) by @Zhaocl1997 **tooling** smoke:dist 的 Chrome 参数与新版本兼容（CI 假红的真因）

## 0.1.0

### 新功能

- [`9100a41`](https://github.com/walnut-admin/walnut-admin/commit/9100a4138cb99f87509895807f34fc87708445e4) by @Zhaocl1997 **tooling** 新增「文档引用」门禁 —— 活文档里的包名与仓库路径必须真实存在
- [`64512cc`](https://github.com/walnut-admin/walnut-admin/commit/64512cc754ca6d3af00f71b782615ebeca9a9f0e) by @Zhaocl1997 **tooling** 文档门禁扩到 markdown 链接 + R11 收尾（又抓出 17 类真失效）
- [`ca07d53`](https://github.com/walnut-admin/walnut-admin/commit/ca07d532bb10416e41e200eed4a5922c36831134) by @Zhaocl1997 **tooling** 新增共享测试预设 @walnut/vitest-config（第 6 个 tooling 包，P3-14）
- [`27b092f`](https://github.com/walnut-admin/walnut-admin/commit/27b092faa080ab1dd2df143fb311ca4fd3ade0af) by @Zhaocl1997 **tooling** 文档代码块门禁落地（F2③）—— 先量后做，把「必须编译」收窄成「必须能解析」
- [`ffb03cb`](https://github.com/walnut-admin/walnut-admin/commit/ffb03cb69f62e31cfdbd856d9e4c0faea488bdd4) by @Zhaocl1997 **tooling** 字数门禁 + 文档架构（F7/F8）+ prepush 长串改成门禁表与并行执行器
- [`f70d9e5`](https://github.com/walnut-admin/walnut-admin/commit/f70d9e5ac6f29113e5acd8b70c5d21322f74fca7) by @Zhaocl1997 **tooling** 别名门禁扩到 apps/server/libs 下的文档（P2-22）
- [`3edfa7c`](https://github.com/walnut-admin/walnut-admin/commit/3edfa7c7f42b31ab9ff6164b300d98f15d8dca8d) by @Zhaocl1997 **tooling** turbo 缓存边界门禁 + 三处边界修正
- [`a157e08`](https://github.com/walnut-admin/walnut-admin/commit/a157e08ad960b4b419b1851dcc9f76256fb17b39) by @Zhaocl1997 **tooling** 根级 lint 变成可缓存的 turbo 根任务
- [`8dfde30`](https://github.com/walnut-admin/walnut-admin/commit/8dfde3056634df76017450d7b9a05057d6134805) by @Zhaocl1997 **tooling** 门禁接线反向断言 + catalog 锁步门禁（A1/A2/A3/A4/B1/B2）
- [`cfb7b57`](https://github.com/walnut-admin/walnut-admin/commit/cfb7b575391b0414d541fd3e6d4ce01cbbe34b02) by @Zhaocl1997 **tooling** 新增入口 nginx 安全响应头门禁（lint:nginx-headers）
- [`6cf07f6`](https://github.com/walnut-admin/walnut-admin/commit/6cf07f60014aa4df7568a38386ed4f20dc11a3a6) by @Zhaocl1997 **tooling** 产物去密体检（lint:dist）
- [`b88227d`](https://github.com/walnut-admin/walnut-admin/commit/b88227d0d035da8d71764f15874e08f4a5d90c50) by @Zhaocl1997 **eslint-config** 两条脚本入口规则（文件头 / 退出码三态）+ 本包第一套测试
- [`b823a01`](https://github.com/walnut-admin/walnut-admin/commit/b823a0116e2adfa552267ce434c0c3a160d56e29) by @Zhaocl1997 **tooling** 源码密钥形态门禁（lint:secrets）—— 被一次真实的 push 拒绝逼出来的
- [`ab240c8`](https://github.com/walnut-admin/walnut-admin/commit/ab240c869695d2b39c6d44417434fed748589f0f) by @Zhaocl1997 **tooling** exports-shape 门禁（lint:exports）+ 对比页状态补齐
- [`cac3590`](https://github.com/walnut-admin/walnut-admin/commit/cac359017cb8424bdfe29c809f170cbaf832abfe) by @Zhaocl1997 **tooling** 新门禁 lint:pre-hooks —— 跑 vite / vue-tsc 的脚本必须先接生成（那次 CI 事故的守卫）
- [`baebffd`](https://github.com/walnut-admin/walnut-admin/commit/baebffde2a2428edc2df6905fab2176cc4f516a3) by @Zhaocl1997 **tooling** lint:doc-ts 校验 `json` 块 + 7 处标错语言的块改标 `jsonc`
- [`a01d451`](https://github.com/walnut-admin/walnut-admin/commit/a01d45150fdda280b3ce926b82efb112b9153916) by @Zhaocl1997 **tooling** 新增 `lint:dts` —— 手写 .d.ts 关掉 skipLibCheck 查一遍
- [`f0f2636`](https://github.com/walnut-admin/walnut-admin/commit/f0f2636d86b7c7d1783bba4ab241bcbb316348de) by @Zhaocl1997 **tooling** 新增本地规则「注释里不许有 emoji」+ 全仓清理存量
- [`71c8b7c`](https://github.com/walnut-admin/walnut-admin/commit/71c8b7c5e3f07445daba8045bbf858a9e9ce0b7f) by @Zhaocl1997 **tooling** 新增 `pnpm db:seed` —— 初始化数据播种（幂等；app_key 现生成）
- [`8db6801`](https://github.com/walnut-admin/walnut-admin/commit/8db680112af00935ebaf09c43b82c259d1294237) by @Zhaocl1997 **tooling** 新增 `pnpm db:export` + `--with-areas`（seed 数据从此"可再生成"）
- [`970d669`](https://github.com/walnut-admin/walnut-admin/commit/970d669d20fa89a87aa8eaa99865da294220a4b2) by @Zhaocl1997 **tooling** 新增 `pnpm lint:seed` —— 初始化数据的形态门禁（含 12 条反例用例）
- [`7426bfc`](https://github.com/walnut-admin/walnut-admin/commit/7426bfcf4d0068c4fb97feda2e446418231c3192) by @Zhaocl1997 **tooling** 新增 `pnpm lint:emoji` —— 注释里不许有 emoji（跨所有被跟踪文本文件）+ 常驻文档去 emoji
- [`001cc83`](https://github.com/walnut-admin/walnut-admin/commit/001cc831715fb52860b793543571d8026add42b9) by @Zhaocl1997 **tooling** 新增 `pnpm smoke:dist` 产物冒烟（真实浏览器断言已挂载）+ 进 CI
- [`c724f89`](https://github.com/walnut-admin/walnut-admin/commit/c724f89c25e13d9279f81274ae266c58e63c5f45) by @Zhaocl1997 **tooling** `db:seed --admin` —— 在本机建口令凭证，并当场验证登录握手（seed 链路收口）
- [`96c2143`](https://github.com/walnut-admin/walnut-admin/commit/96c214336c22fb4f1c51b5fa5f2f4272f7ab7e2d) by @Zhaocl1997 **tooling** `pnpm seed:pack` + 随 Release 发布初始化数据资产
- [`4e924e6`](https://github.com/walnut-admin/walnut-admin/commit/4e924e673dfed6aa865f58cc6086e5e0fdc8f046) by @Zhaocl1997 **tooling** `db:seed --if-missing` —— 只插不改（生产注入用）
- [`b069302`](https://github.com/walnut-admin/walnut-admin/commit/b0693026ce9d0a64b74d6579857bc30bb8c174b6) by @Zhaocl1997 **tooling** `db:export --anonymize` —— 脱敏规则落地（通道 2），并接进 lint:seed 门禁

### 修复

- [`6fdd679`](https://github.com/walnut-admin/walnut-admin/commit/6fdd6795811a2874777de4d6652e86fb72fdc864) by @Zhaocl1997 **server** staging 构建落到独立的 dist-stage（P3-22）
- [`45b87cd`](https://github.com/walnut-admin/walnut-admin/commit/45b87cddaba3b438c8261836289a1e89d7faf365) by @Zhaocl1997 **tooling** turbo 配置门禁在 CI 上跑不了（Windows-only）+ 补 tags 三条不变量
- [`71b6115`](https://github.com/walnut-admin/walnut-admin/commit/71b6115433d3c1b2a5c70195e0aa70b2f14dcc94) by @Zhaocl1997 **tooling** 两处「本地全绿、CI 全红」的判据 —— doc-refs 与环境无关化 + 三条 env 依赖用例写明前提
- [`d4089e3`](https://github.com/walnut-admin/walnut-admin/commit/d4089e3254de4b0379cd8446a467ae641cc74932) by @Zhaocl1997 **tooling** lint 的 --concurrency=auto 换成固定 4（12 worker 偶发 0xC0000005）
- [`a303efb`](https://github.com/walnut-admin/walnut-admin/commit/a303efbeb66a64f1a120acabe60e08fe688034d3) by @Zhaocl1997 **tooling** 修掉三条「本机绿、CI 红」的平台相关用例（CI run 36548656157）

### 重构

- [`aef0cf7`](https://github.com/walnut-admin/walnut-admin/commit/aef0cf749e70c5f2d8b08600f2088222cd4dfbf6) by @Zhaocl1997 **tooling** 门禁接上已有的输出/错误层（唯一映射 + 统一文案）—— C1
