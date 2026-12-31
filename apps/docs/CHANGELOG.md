# @walnut/docs

## 0.4.6

## 0.4.5

### 修复

- [`24f7ebc`](https://github.com/walnut-admin/walnut-admin/commit/24f7ebc9bb6bbdf73ba4087563029b43cf0647aa) by @Zhaocl1997 **deploy** 部署迁移前强制 pg_dump 备份、校验与保留最近 5 份

## 0.4.4

## 0.4.3

### 性能

- [`7d2dac8`](https://github.com/walnut-admin/walnut-admin/commit/7d2dac8b5abcc3dae612cb153a8ce652f461289c) by @Zhaocl1997 **admin** 启用路由级 CSS 拆分并移除 untyper 依赖

## 0.4.2

### 新功能

- [`f3029bc`](https://github.com/walnut-admin/walnut-admin/commit/f3029bc680d16ae33e0ed098422fb197f74f1bb9) by @Zhaocl1997 **tooling** consolidate dependency security governance

## 0.4.1

### 新功能

- [`f2d0c1f`](https://github.com/walnut-admin/walnut-admin/commit/f2d0c1f1931c8c6d4f8a759e35c8aeefe637f837) by @Zhaocl1997 **docs** add interactive media, popovers and wide layout
- [`dcc8f0e`](https://github.com/walnut-admin/walnut-admin/commit/dcc8f0e151ce4808ccccae3932bd0def67a25cda) by @Zhaocl1997 **tooling** add text encoding integrity gate
- [`e4d5968`](https://github.com/walnut-admin/walnut-admin/commit/e4d59686b7ec6f10ff2605ebeae694ee3b43060c) by @Zhaocl1997 **tooling** add verification evidence coverage gate

### 修复

- [`a6c061e`](https://github.com/walnut-admin/walnut-admin/commit/a6c061effe795c6ef1282a9265ece03bdcc6a28e) by @Zhaocl1997 **docs** keep error catalog generator inside package boundaries
- [`fc98f6d`](https://github.com/walnut-admin/walnut-admin/commit/fc98f6d643e209a54f7f3e3d0d8440924289ec77) by @Zhaocl1997 **docs** satisfy oxlint no-cond-assign in ADR reference parser
- [`e413d74`](https://github.com/walnut-admin/walnut-admin/commit/e413d74d5797680494127ac8a19d03502427829c) by @Zhaocl1997 **docs** replace WPageTitle with native markdown headings
- [`20b417d`](https://github.com/walnut-admin/walnut-admin/commit/20b417da9ce102d444734c59d344600a5e1fbd55) by @Zhaocl1997 **docs** point WFrontLink at current repo paths

### 重构

- [`0a80e15`](https://github.com/walnut-admin/walnut-admin/commit/0a80e151b3c160baf7c7289b5420dd6c0a50b277) by @Zhaocl1997 **tooling** derive docs version from package metadata

## 0.4.0

### 新功能

- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`5e674da`](https://github.com/walnut-admin/walnut-admin/commit/5e674da7f36ccd9a4d4ffb1ef2d6e8b98da5c7e1) by @Zhaocl1997 **server** response signing v3, SignGuard split and MFA login fix
- [`9d0257d`](https://github.com/walnut-admin/walnut-admin/commit/9d0257db1e5cc158af2649fdb69c9662c16ba983) by @Zhaocl1997 **sdk** split sign-sdk, move primitives to crypto-sdk, add device identity SDK core
- [`f73cfe6`](https://github.com/walnut-admin/walnut-admin/commit/f73cfe678d500f2f4288027e3ba10db3726714d6) by @Zhaocl1997 **server** remove signing legacy, integrate device SDK and add docs norms
- [`e610f26`](https://github.com/walnut-admin/walnut-admin/commit/e610f26191d37895a9a4d61504dcc52b30ed413b) by @Zhaocl1997 **docs** add error-code evidence archive and flow guides
- [`5a8baed`](https://github.com/walnut-admin/walnut-admin/commit/5a8baedc2c8f10d8847354a5a7986433156285e3) by @Zhaocl1997 **docs** expand error-code and auth-flow media coverage
- [`6d803fb`](https://github.com/walnut-admin/walnut-admin/commit/6d803fb2df59a2747abf25dd402ddf6a851e2533) by @Zhaocl1997 **docs** complete UI error-code evidence coverage
- [`415ec00`](https://github.com/walnut-admin/walnut-admin/commit/415ec00ac6c1fcb32422e505b01d3afe164eb34c) by @Zhaocl1997 **docs** add auth-flow evidence and recapture P3 screens
- [`2dbec92`](https://github.com/walnut-admin/walnut-admin/commit/2dbec927d381658a82bd5c32b06446e8a9c180ca) by @Zhaocl1997 **security** complete v3-only migration, evidence and docs

### 修复

- [`bdfbb98`](https://github.com/walnut-admin/walnut-admin/commit/bdfbb98089430f4f61243a4ac2d2dea2fbc96e45) by @Zhaocl1997 **server** allow native refresh origin for revoked token reasons
- [`fc50f5b`](https://github.com/walnut-admin/walnut-admin/commit/fc50f5bf896d19f9e8a8ff514158522fae79a723) by @Zhaocl1997 **server** adapt i18n types and dependency configs for Renovate bump

### 重构

- [`fcae7cf`](https://github.com/walnut-admin/walnut-admin/commit/fcae7cfc65d196141cb7e5a339ab68f8136b71d6) by @Zhaocl1997 **utils** drop v1 raw builder and move terminal auth copy

## 0.3.2

### 修复

- [`92b8f42`](https://github.com/walnut-admin/walnut-admin/commit/92b8f42357a5eef21bafb048330871311229d510) by @Zhaocl1997 harden round10 e2e, bootstrap diagnostics and post-verify
- [`2520eec`](https://github.com/walnut-admin/walnut-admin/commit/2520eecc1a0493bbe5edb84e71a62ac91ab691cc) by @Zhaocl1997 tight scanner path filter, step copy and round10 docs

## 0.3.1

### 修复

- [`0cb194f`](https://github.com/walnut-admin/walnut-admin/commit/0cb194f69887fbf1b85c3a92fbb7c2b9831e0d6f) by @Zhaocl1997 **deploy** ignore crawler 5xx noise and serve robots.txt

## 0.3.0

### 新功能

- [`9093ccc`](https://github.com/walnut-admin/walnut-admin/commit/9093ccc6e79b3ec7a2df6857c957957302e66a59) by @Zhaocl1997 **tooling** automate release PR merge workflow
- [`69f497f`](https://github.com/walnut-admin/walnut-admin/commit/69f497fe292d439a0893168b036a69e2ce8765f0) **sign-sdk** add multi-end request signing SDK and pilot integrations
- [`4dda3c3`](https://github.com/walnut-admin/walnut-admin/commit/4dda3c3135ccac8ef98077940a9e02776dd1cfb7) **sign-sdk** merge multi-end request signing SDK pilot
- [`a36bbaa`](https://github.com/walnut-admin/walnut-admin/commit/a36bbaa2d76ba0d641514db01a941b7be282a7ca) **sign-sdk** fold native key id into X-Sign v1 envelope
- [`ec1c561`](https://github.com/walnut-admin/walnut-admin/commit/ec1c561e6bfa30bc4ea629e845c6c3bfbb67c855) **tooling** unify four SDK tsdown bundles and bundle verification
- [`f276dbf`](https://github.com/walnut-admin/walnut-admin/commit/f276dbf4b06d523cf1379266ddc1a3646c4104c0) **request** add four-end error-code decision matrix
- [`356ed89`](https://github.com/walnut-admin/walnut-admin/commit/356ed89a6df5a55e6c5c820d823475a657e9da9f) **server** unify per-session sessionExportKey across login methods and clients
- [`2709b30`](https://github.com/walnut-admin/walnut-admin/commit/2709b306c28ed4c3c90b155872ba6bfcd29ef621) **server** share access-gated endpoints across admin and app
- [`8a04d70`](https://github.com/walnut-admin/walnut-admin/commit/8a04d70cf94779c32c73911f78888aae7e09fedd) **server** one-time sensitive step-up tickets replace device grant

### 修复

- [`1b48d4f`](https://github.com/walnut-admin/walnut-admin/commit/1b48d4f07151f7e4d58fd910e53ecab1cfd7573b) **server** drop monitor visitor unique index
- [`479026e`](https://github.com/walnut-admin/walnut-admin/commit/479026ec125397e79070ece33e48c2e39a49c634) **admin** drop legacy device RSA migration and document four-end coverage
- [`34c4890`](https://github.com/walnut-admin/walnut-admin/commit/34c4890a8a7e404dc3754dc4e010d85f406479ee) **server** enforce strict request envelopes for lock password fields
- [`33a6fcd`](https://github.com/walnut-admin/walnut-admin/commit/33a6fcd456923a8b07e91d8ec8f3f031cfa6b7fe) **server** final round7 lint, format and contract approvals
- [`a573de3`](https://github.com/walnut-admin/walnut-admin/commit/a573de312d4dadad5a0e069c848201c2d5d5eb64) **server** harden required v2 paths and reset step-up policies

### 重构

- [`228e097`](https://github.com/walnut-admin/walnut-admin/commit/228e0978555ea3469dc43310e4995e762286644f) **sign-sdk** move signing SDK into platform-any/sdk group container
- [`82c4c38`](https://github.com/walnut-admin/walnut-admin/commit/82c4c38f6d98fe7fc10e1fbf097e09d691b69d65) **auth** name per-session key sessionDataKey
- [`c9bbdb3`](https://github.com/walnut-admin/walnut-admin/commit/c9bbdb390f2d4237c9c797f9b0693e95180023a2) **auth** remove OPAQUE exportKey special path; unify sessionDataKey
- [`48e50c4`](https://github.com/walnut-admin/walnut-admin/commit/48e50c474e462984d244282e3aa51b603da7d76d) **server** source exportKey client-side and stop server-issued sessionDataKey
- [`ee8ceb6`](https://github.com/walnut-admin/walnut-admin/commit/ee8ceb6280c4144a8d6662323cc0788ea11c4c05) **server** retire native signKey service and legacy interceptors

### 基建（CI / 构建 / 部署）

- [`3e0941e`](https://github.com/walnut-admin/walnut-admin/commit/3e0941e5b9ffa09e708e7a40a445bea4315b5ccc) **tooling** upgrade GitHub Actions to node24 majors and osv-scanner v2.8.0

## 0.2.8

### 新功能

- [`cb50262`](https://github.com/walnut-admin/walnut-admin/commit/cb502625487aa0ee8e6878e00ccb957f82842ffa) by @Zhaocl1997 **deploy** add warm-registry-base workflow for pre-seeding base image layers

## 0.2.7

### 新功能

- [`a29ee78`](https://github.com/walnut-admin/walnut-admin/commit/a29ee7826e24f666fd7ef3f79d3c13e3bb52d8db) by @Zhaocl1997 **tooling** dedupe 卫生门禁进 prepush/CI/发版电池
- [`76645fd`](https://github.com/walnut-admin/walnut-admin/commit/76645fd9380f3f82e6621eb5fe093646ef6afcfc) by @Zhaocl1997 **tooling** 集成 osv-scanner 第二审计源（投影生成器 + CI weekly + SBOM）
- [`88778f3`](https://github.com/walnut-admin/walnut-admin/commit/88778f3981366921726172cb254aaedbeec3af14) by @Zhaocl1997 **http** 上收 platform-any 并新增 ADR 0041（miniapp/admin 跨端复用）
- [`ebace9c`](https://github.com/walnut-admin/walnut-admin/commit/ebace9c33d2d0ae0bd8ebd1a875eb6b8b0b9efc3) by @Zhaocl1997 **tooling** 注释规范 Lint 规则（禁临时信息/行数阈值）
- [`5672cfa`](https://github.com/walnut-admin/walnut-admin/commit/5672cfa84895e03dbb6bd13777d044d0455b094d) by @Zhaocl1997 **contract** 多端契约、错误码与缓存键收口
- [`d18089b`](https://github.com/walnut-admin/walnut-admin/commit/d18089b13fb9758dd6d26f54b6c34cf520c928fd) by @Zhaocl1997 **contract** 40137 与 app capabilities
- [`8236e74`](https://github.com/walnut-admin/walnut-admin/commit/8236e74d60f09e4129ecbb5147bd49693f0ee38d) by @Zhaocl1997 **server** B2 account OTP
- [`a509586`](https://github.com/walnut-admin/walnut-admin/commit/a509586c68f63fd36406780628ed2d332b3844c5) by @Zhaocl1997 **tooling** 登录标识审计与 canonical 迁移
- [`9046ff1`](https://github.com/walnut-admin/walnut-admin/commit/9046ff1ce145132a8a01ba53cda20c4be03f946e) by @Zhaocl1997 **contract** 桌面快捷登录契约与 ADR 0042
- [`0fa748f`](https://github.com/walnut-admin/walnut-admin/commit/0fa748fccf4890d29a09505e89c5a552549cfe03) by @Zhaocl1997 **server** R3-B2 清理任务与指标
- [`042d4a4`](https://github.com/walnut-admin/walnut-admin/commit/042d4a47b3f47809d8b332c06e087c7b31fb6388) by @Zhaocl1997 **server** R3-B1 跨实例事件总线
- [`b774ed6`](https://github.com/walnut-admin/walnut-admin/commit/b774ed6d697adb9e5321bcfcc148bb55ee565e0d) by @Zhaocl1997 **server** contract 纳入准入 digest
- [`932d403`](https://github.com/walnut-admin/walnut-admin/commit/932d4033675f3f767aae14d50643e166317082d1) by @Zhaocl1997 **server** K7b 策略按客户端与安全默认值
- [`a5a34c3`](https://github.com/walnut-admin/walnut-admin/commit/a5a34c3f8d42f906b460630478894f077cf3ed76) by @Zhaocl1997 **tooling** 禁止脚本调用 npx/npm

### 修复

- [`cdf1cb3`](https://github.com/walnut-admin/walnut-admin/commit/cdf1cb39a12425c5935222bf5dbb56a0415c3358) by @Zhaocl1997 **pnpm** audit 登记键迁移 audit.ignore 并启用 ignorePrune
- [`ac3d817`](https://github.com/walnut-admin/walnut-admin/commit/ac3d817d149cbfcfb685eb642473d541ca73e83c) by @Zhaocl1997 **miniapp** 替换 miniprogram-automator 为 @weapp-vite 实现，移除 jimp 远古链
- [`4e6e6ea`](https://github.com/walnut-admin/walnut-admin/commit/4e6e6ead8cdc21a08f4be91b5fdfb5a79127c78c) by @Zhaocl1997 **server** OAuth 结果页静态化并移除 hbs 视图引擎（GHSA-7f5c 欠账清零）
- [`807426d`](https://github.com/walnut-admin/walnut-admin/commit/807426d845dc056fbd1aaf872efa9f3c650d06f3) by @Zhaocl1997 **miniapp** 复审修复 keep-alive 跨账号泄漏与投影/校验缺口
- [`b03cee9`](https://github.com/walnut-admin/walnut-admin/commit/b03cee92c46f1c80ce3c9200fbc6bb21d48a4911) by @Zhaocl1997 **server** 升级窗口 Redis 租约候选排除 DB15
- [`8bb8682`](https://github.com/walnut-admin/walnut-admin/commit/8bb86829d5c04b82622389cd5ddb4ac27a2d6225) by @Zhaocl1997 **server** R3-B1 OAuth SSE 非持有者不消费
- [`3ed374c`](https://github.com/walnut-admin/walnut-admin/commit/3ed374cdbbe3fc5e6502e49b45e5f92c0947dc2c) by @Zhaocl1997 **server** 收紧清单豁免与 digest 解析
- [`95c28e0`](https://github.com/walnut-admin/walnut-admin/commit/95c28e0f8646c2610d22d618bad1efa90df1e995) by @Zhaocl1997 **desktop** 移除 summary 账号暴露
- [`39b16a7`](https://github.com/walnut-admin/walnut-admin/commit/39b16a764838bcbde03410472ff737f681a5680f) by @Zhaocl1997 **server** K7a 载体白名单校验
- [`abb0883`](https://github.com/walnut-admin/walnut-admin/commit/abb0883170a4394207e4e22a3731fdd8e385c254) by @Zhaocl1997 **miniapp** 引导未绑定 MFA 的管理员
- [`47e760e`](https://github.com/walnut-admin/walnut-admin/commit/47e760e3ee92ad75b30e29a89eb969e52c18087b) by @Zhaocl1997 **docs** 固定 pagefind 索引命令
- [`db6eab3`](https://github.com/walnut-admin/walnut-admin/commit/db6eab37337c5ec8dbccdf2afafb68b05b7149ba) by @Zhaocl1997 **server** 迁移 prom-client 至 @prometheus-io/client（官方续作，清 deprecated）
- [`cb5703d`](https://github.com/walnut-admin/walnut-admin/commit/cb5703d2cdfd99a3968b63477c2688f6ef93efee) by @Zhaocl1997 **docker** split backend image layers and bound registry pushes

### 重构

- [`a53ba7a`](https://github.com/walnut-admin/walnut-admin/commit/a53ba7a46913072197f0613ebab8d881f395a552) by @Zhaocl1997 **server** K6 删除旧开关与第二套判定

### 基建（CI / 构建 / 部署）

- [`5522e54`](https://github.com/walnut-admin/walnut-admin/commit/5522e547acc2e6f4a912a3b936049dce37b7a816) by @Zhaocl1997 **tooling** 引入 Renovate 配置（overrides 冻结 + 周期维护 + 漏洞 PR 插队）

## 0.2.6

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650
- [`31bb7b1`](https://github.com/walnut-admin/walnut-admin/commit/31bb7b100bbe8cf84a6ebdb4aef8efce1f909e0a) **tooling** 修复 openapi 门禁必红与 pnpm 直写 changelog 段

## 0.2.0

### 新功能

- [`4b4b47f`](https://github.com/walnut-admin/walnut-admin/commit/4b4b47fd40a667aa8586dcb2427043b0b4fc07d3) by @Zhaocl1997 **server** OpenAPI codegen 第一期——swagger 导出 + api-types 生成包 + menu 全链
- [`8f5ce31`](https://github.com/walnut-admin/walnut-admin/commit/8f5ce31afc45a71ada8303feec38adda498fa5bf) by @Zhaocl1997 **server** OpenAPI codegen 收尾——swagger 全文档化，IResponseData 退役
- [`c9b7694`](https://github.com/walnut-admin/walnut-admin/commit/c9b76942b97ac2406c5cde56d4ca9047c7477921) by @Zhaocl1997 **server** 数据权限一期——应用层 scope 注入 + 实体注册表 fail-closed + 角色档位
- [`afc8cde`](https://github.com/walnut-admin/walnut-admin/commit/afc8cdeb92b5170e2c4397ffa81dac87a69a31ed) by @Zhaocl1997 **server** 数据权限二期批 1——部门维度迁移与六档解析器
- [`f90bcd5`](https://github.com/walnut-admin/walnut-admin/commit/f90bcd51a35f2390a13ce5c34ff3ad895008ca18) by @Zhaocl1997 **server** 数据权限二期批 2——demo 部门归属 + 六档角色表单 + M1-M10 测试矩阵
- [`c1a175d`](https://github.com/walnut-admin/walnut-admin/commit/c1a175da485f52f9108fcfd6fc52458932cf3cad) by @Zhaocl1997 **server** libs 解耦批 3——mailer + sms 抽入 libs
- [`1dc0a3d`](https://github.com/walnut-admin/walnut-admin/commit/1dc0a3d655696d64ec9e9eacdb49643988aa74cf) by @Zhaocl1997 **server** libs 解耦批 4——list/crud/scope-resolver/token 抽入 libs
- [`3c63372`](https://github.com/walnut-admin/walnut-admin/commit/3c6337201246f43c8c3092db8649b8881c6fd194) by @Zhaocl1997 **server** libs 解耦批 5——repository/rsa/ip 抽入 libs（全计划最重一批）
- [`11f9492`](https://github.com/walnut-admin/walnut-admin/commit/11f94926416376f4d1d0f73f9c2bc36f7045e41d) by @Zhaocl1997 **server** libs 解耦批 6——system 用户身份栈抽为共享内核 libs/identity
- [`7353e2a`](https://github.com/walnut-admin/walnut-admin/commit/7353e2a79721447f605c16f2d073d8e5fb62b0a5) by @Zhaocl1997 **server** libs 解耦批 7——system 域剩余下沉 + 回收站登记制改造
- [`78003ab`](https://github.com/walnut-admin/walnut-admin/commit/78003ab87a6fa19d207bdb5b299c6d51f34121c0) by @Zhaocl1997 **server** libs 解耦批 8——auth/security 域下沉 + guard 装配层
- [`ffeee02`](https://github.com/walnut-admin/walnut-admin/commit/ffeee029a4c8dbe8865f24341e9d9ba96aaeef24) by @Zhaocl1997 **server** libs 解耦批 9——app 域剩余下沉，34 个 lib 全部就位
- [`c4a3c28`](https://github.com/walnut-admin/walnut-admin/commit/c4a3c28a28b39ef781c92d2ba75df584a7c8354d) by @Zhaocl1997 **server** libs 解耦批 10——worker/cli 组合入口 + ADR 0022 文档收尾（收官）
- [`e1c75d9`](https://github.com/walnut-admin/walnut-admin/commit/e1c75d9fac619889e9280b624d81689d54e6be94) by @Zhaocl1997 **server** libs 解耦 V1——lib 八层方向门禁落地 + 运行态/文档卫生收尾
- [`76e338a`](https://github.com/walnut-admin/walnut-admin/commit/76e338afdfdbc85e63acd8436328821c1d716e47) by @Zhaocl1997 **server** W2——任务正确性 + 健康探针 + 终审遗留收口（三切面终审修复）
- [`6f93a49`](https://github.com/walnut-admin/walnut-admin/commit/6f93a49d2f86b5573d03d6f9907c6c2c59d2219a) by @Zhaocl1997 **server** W3+W4——分层守卫补盲 + 命名卫生 + CI openapi 门禁
- [`c8d7259`](https://github.com/walnut-admin/walnut-admin/commit/c8d725917b380c088127215a71aa688e72999bca) by @Zhaocl1997 **tooling** 门禁可信化——补 frontend 边界、knip 共享包可见性、madge 进 prepush、lib 脚手架
- [`75a308f`](https://github.com/walnut-admin/walnut-admin/commit/75a308f65d0d2861b919921abbd64f9f52491777) by @Zhaocl1997 **tooling** seed 真源重建为 PG 行形态，退役 938 行映射层（D5）
- [`570b744`](https://github.com/walnut-admin/walnut-admin/commit/570b7448f92a3e39ac1641b8c070f857855bab57) by @Zhaocl1997 **server** 风控按端点分级 fail-close、撤掉多余 IpFree、心跳行键改服务端 deviceId
- [`30698eb`](https://github.com/walnut-admin/walnut-admin/commit/30698ebf30c6c48eb27dd5c49a8c6f11163eb70c) by @Zhaocl1997 **tooling** 新增 pnpm ci:local——把 CI 的构建类步骤搬进本地
- [`9ed2ccd`](https://github.com/walnut-admin/walnut-admin/commit/9ed2ccd3df3b0e6d7ae90cba40a58860745c4242) by @Zhaocl1997 **tooling** docs:version 刷新文档站版本号
- [`350fdf1`](https://github.com/walnut-admin/walnut-admin/commit/350fdf1b1dcb30c5256d6d496071040677f9b285) by @Zhaocl1997 **tooling** vite-config legacy 现代产物目标调新（modernTargets）
- [`a6a1e4c`](https://github.com/walnut-admin/walnut-admin/commit/a6a1e4c1f7fba73477a307d192fd35a0cc9c9dac) by @Zhaocl1997 **admin** CAP WASM 自托管到 public/vendor/cap，移除 jsDelivr 依赖
- [`581cec7`](https://github.com/walnut-admin/walnut-admin/commit/581cec7b425598f9c06ec5f0be302bf701d73776) by @Zhaocl1997 **server** 用户详情响应暴露 roles
- [`ed659e7`](https://github.com/walnut-admin/walnut-admin/commit/ed659e70977216a463709f68b22a3ac0d1221de5) by @Zhaocl1997 **admin** 40119 二次验证接线 VerifyAuth——拦截、验证与自动重试
- [`2fe256e`](https://github.com/walnut-admin/walnut-admin/commit/2fe256e4e79ccf28a7e24718d51ad75b15f71a13) by @Zhaocl1997 **e2e** pages/journey 两 profile 与 CI matrix 扩至 5 job
- [`239f73b`](https://github.com/walnut-admin/walnut-admin/commit/239f73bfa62b61a6bccd138c68a72dd2b1fb0c9a) by @Zhaocl1997 **tooling** db:credential-check 口令凭证探针命令
- [`dd0ed33`](https://github.com/walnut-admin/walnut-admin/commit/dd0ed3340a8d9253fc6efe53a7a1b5b79c1942bc) by @Zhaocl1997 **tooling** 前端循环依赖门禁与首屏载荷预算门禁
- [`0d6e7fe`](https://github.com/walnut-admin/walnut-admin/commit/0d6e7fe13c183de99fd4290d73b0094d3e432b83) by @Zhaocl1997 **tooling** C12——解开 menu glob 真环与 demo 自环，eager glob 边纳入 cycles 判定
- [`959859f`](https://github.com/walnut-admin/walnut-admin/commit/959859f180dd6cb88879b2c9aa17d67ddb3cd29c) by @Zhaocl1997 **tooling** C13 首屏专项——懒包组 4→19、入口闭包 -40%，门禁三件套固化
- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）
- [`cea948b`](https://github.com/walnut-admin/walnut-admin/commit/cea948bcc879dc8c4df68bc938383026260f98db) by @Zhaocl1997 **tooling** C11——契约门禁接进 prepush 与发版电池（30→32 段）
- [`d88b908`](https://github.com/walnut-admin/walnut-admin/commit/d88b9083718ec7fa0eb292d416c2a7f308cbbb7c) by @Zhaocl1997 **tooling** 契约 diff 的 WARN 收敛账本与 fail-on WARN 档位
- [`5b5369e`](https://github.com/walnut-admin/walnut-admin/commit/5b5369ee221914ce86940d59b6aa7e3d5160c77a) by @Zhaocl1997 **tooling** parity 四件迁入 contract 命令族并接入 prepush / CI / 发版电池
- [`61a9868`](https://github.com/walnut-admin/walnut-admin/commit/61a986817f29d1053ad79bf81147e75f0f35a93a) by @Zhaocl1997 **ui** 补迁 DynamicTags 与 TimePicker 完成批次 1
- [`6f57279`](https://github.com/walnut-admin/walnut-admin/commit/6f572799bf278b9d316399126677ebce084caffd) by @Zhaocl1997 **client** 迁入暗色模式控制器与 OAuth 弹窗打开函数
- [`3a56393`](https://github.com/walnut-admin/walnut-admin/commit/3a56393fb83b619c2e17ef08efda8394c085f0c0) by @Zhaocl1997 **tooling** M6 C5 kind-lib 升 allow 并清理冗余 deny
- [`9795ef2`](https://github.com/walnut-admin/walnut-admin/commit/9795ef2decdde02ea2333810da2f3c87f1a65144) by @Zhaocl1997 **ui** 新增主题与语言两个座位供 Vendor 封装解耦
- [`9f3cb61`](https://github.com/walnut-admin/walnut-admin/commit/9f3cb612cd8e909c7192ceec6ccbac4d1e8d7e2b) by @Zhaocl1997 **server** UA 白名单放行第一方桌面客户端（@walnut/desktop/*）

### 修复

- [`a506924`](https://github.com/walnut-admin/walnut-admin/commit/a506924e88431ba350e23664f96b738775061681) by @Zhaocl1997 **server** DESIGN-ISSUES 批 2——P2 语义八条与 P3 契约三修四登记
- [`f7b5d26`](https://github.com/walnut-admin/walnut-admin/commit/f7b5d2683d81bd79d0ad62f7fafa1028b146a4aa) by @Zhaocl1997 **server** 复审修复批 A+B——P0-6 私钥暴露与 P1 三条产品口径
- [`8769004`](https://github.com/walnut-admin/walnut-admin/commit/87690047bd0f8b3b6defe2ac3e90977f7c00fd0d) by @Zhaocl1997 **server** DESIGN-ISSUES 批 C+D——会话安全三条与数据一致性四条（含 F1 根修）
- [`1afc7f4`](https://github.com/walnut-admin/walnut-admin/commit/1afc7f4864574b86b2eed473f4925b4e6733d67e) by @Zhaocl1997 **server** 第一梯队五修——备用码通道/菜单树 visitor 拒绝/改密清三键/nonce 原子化/nginx XFF
- [`274efcc`](https://github.com/walnut-admin/walnut-admin/commit/274efcc4471e6f8b7ae755f33f180534df65f77f) by @Zhaocl1997 **server** 文档债收批——swagger 七条补齐/行为小修六条/前端契约落字/单实例口径登记
- [`8deb953`](https://github.com/walnut-admin/walnut-admin/commit/8deb953505c5f34b04963a748ec0c96092ebb471) by @Zhaocl1997 **server** P2 功能域九条全修——缓存对称/switchRole/oauth 恢复/级联恢复/MFA 判据/敏感面/锁屏通道/回填时序/monitor 残留
- [`e693fe9`](https://github.com/walnut-admin/walnut-admin/commit/e693fe9b4b90878f6a01e5f88fb29fd5273cde94) by @Zhaocl1997 **server** V5+V5b——终审遗留集中修复 + 三切面终审收口
- [`57c287f`](https://github.com/walnut-admin/walnut-admin/commit/57c287f16c566383ba8a099d58734e2832d17006) by @Zhaocl1997 **docs** netlify 构建版本对齐仓库 engines——修 PR 预览部署失败
- [`ff5ffdf`](https://github.com/walnut-admin/walnut-admin/commit/ff5ffdfe45bbbc8e035e64a0085e2b5772c35e6f) by @Zhaocl1997 **admin** 表单组件注册表改静态映射并删除 @walnut/ui
- [`c429167`](https://github.com/walnut-admin/walnut-admin/commit/c42916787986fb00d67d2ffcceff8cce57a33f0e) by @Zhaocl1997 **tooling** 补齐 circular 电池的 fixture 与文档条目（批次 2 R3 挡提交项）
- [`31bdb8b`](https://github.com/walnut-admin/walnut-admin/commit/31bdb8bb5b9a2c7179b2f7e23b403f203b713af3) by @Zhaocl1997 **server** CAP 配置三单位归一、缓存窗口对齐 token 寿命、Lock 判空修正
- [`4436d82`](https://github.com/walnut-admin/walnut-admin/commit/4436d825cda73d7749898f43cd1fad155da4b8fb) by @Zhaocl1997 **tooling** 两个全仓扫描用例显式放宽超时，避免大树上假红
- [`431938a`](https://github.com/walnut-admin/walnut-admin/commit/431938ab7ab161dc4ae29deb492175a65c0a98d6) by @Zhaocl1997 **server** signout 凭 RT 可登出；门禁补 test 段与 exports 通配语义；guard 顺序写进 AGENTS
- [`d70d8d0`](https://github.com/walnut-admin/walnut-admin/commit/d70d8d045723a63ad2ac21ad839ac7ff32f1dd55) by @Zhaocl1997 **contract** priority 在 OpenAPI 里诚实化、字典布尔值筛选可用、knip 判据与文档收口
- [`6e49684`](https://github.com/walnut-admin/walnut-admin/commit/6e49684ce556fff3c2a831614289de286d8f089a) by @Zhaocl1997 **tooling** 门禁第四态——「跳过」不再与「通过」同形
- [`582f32e`](https://github.com/walnut-admin/walnut-admin/commit/582f32e979cfefd2df2d27e7d3b7b196db778a18) by @Zhaocl1997 **server** SIGN_TICKET 坏签名不再崩成 50000，改为视同缺失走重签自愈
- [`3eed153`](https://github.com/walnut-admin/walnut-admin/commit/3eed1532a11d16b704ebce070e3a187193b73d36) by @Zhaocl1997 **admin** stage 构建在缓存命中时也清空产物目录
- [`43f11ef`](https://github.com/walnut-admin/walnut-admin/commit/43f11ef570e9d8e7e3bbecf862477e48b81c9917) by @Zhaocl1997 **e2e** GC 补锁键族、数据路径清单合一与 stack status --strict
- [`f6c4678`](https://github.com/walnut-admin/walnut-admin/commit/f6c4678f72056227c1772894bd6572fe766877b4) by @Zhaocl1997 **server** password 身份落库改走 AES 加密与盐化哈希
- [`6f25ed4`](https://github.com/walnut-admin/walnut-admin/commit/6f25ed45ab6d6dbd95d36827dec40c0de2d984c1) by @Zhaocl1997 **server** TOTP unbind 同步账号 mfa_setup
- [`65fe3b2`](https://github.com/walnut-admin/walnut-admin/commit/65fe3b2cdcdb98253e318abb10d16f16dad778d0) by @Zhaocl1997 **tooling** check-dist-secrets argv 转发与 dist-staging 纳入扫描
- [`33a4948`](https://github.com/walnut-admin/walnut-admin/commit/33a494824b394ad60ec8e389990849e21e61def3) by @Zhaocl1997 **server** finishChangePassword 改 upsert——无口令用户可设初始密码
- [`f17e08f`](https://github.com/walnut-admin/walnut-admin/commit/f17e08f8ed57f9c35302beca9fcd2dc8e4d45e26) by @Zhaocl1997 **pnpm** catalog-lockstep 识别 override 覆盖形态，文档收口 tsrs 转正态
- [`e189fe1`](https://github.com/walnut-admin/walnut-admin/commit/e189fe1445d72b4e6b8831431d4c294849c740d6) by @Zhaocl1997 **admin** vite-plugin-checker 1.1.0 + publicHoist bridge + vueTsc 单 checker
- [`31c0dac`](https://github.com/walnut-admin/walnut-admin/commit/31c0dacdcd1d6339f8c3a258ed97577d415b32c0) by @Zhaocl1997 **admin** 部门树 40105 根因修复，废弃菜单删除——两条 e2e fixme 清零
- [`964b333`](https://github.com/walnut-admin/walnut-admin/commit/964b3332d3e67b5a61daec0fb35da3e36903b9d6) by @Zhaocl1997 **deploy** C10 运维三项落地——Redis maxmemory、CAP 持久卷、Admin UI 口径
- [`a0a2e6f`](https://github.com/walnut-admin/walnut-admin/commit/a0a2e6f8aff2623aed7c1c6d48363ea44921f0a1) by @Zhaocl1997 **pnpm** C09 全量处置——8 条 override 精确钉版，audit 134→3（93 条登记接受）
- [`a09a87e`](https://github.com/walnut-admin/walnut-admin/commit/a09a87ef80203003d3965e3f84c3692556e3fff7) by @Zhaocl1997 **tooling** 契约 diff 的镜像覆盖、WARN 口径与放行表生命周期
- [`0ffa63b`](https://github.com/walnut-admin/walnut-admin/commit/0ffa63be1487766a032708ddf938f374a7d37f64) by @Zhaocl1997 **ui-plugin** 修复 CodeMirror 默认 phrasesLoader 失效

### 性能

- [`602b9e3`](https://github.com/walnut-admin/walnut-admin/commit/602b9e3d64ab92f6b08b55261610a3736d49aba1) by @Zhaocl1997 **admin** C15 二级刀——opaque 与 sentry replay 出首屏（入口再 -23.2%）

### 重构

- [`bb50281`](https://github.com/walnut-admin/walnut-admin/commit/bb502811f24798aa7a96a1a178184949868f7b45) by @Zhaocl1997 **server** L1 de-Mongo 命名清理——populated 键/WalnutDB 族/modelName 值/durationMs
- [`c089422`](https://github.com/walnut-admin/walnut-admin/commit/c08942247f9527512802ac2e28f0f6eb24ffd1a0) by @Zhaocl1997 **admin** U2b——API 路由字面量清零，全面消费 contract 常量
- [`3e16a11`](https://github.com/walnut-admin/walnut-admin/commit/3e16a11cfb9c753e8713faf598add28eddcda8ba) by @Zhaocl1997 **server** 锁端口化、域缓存显式化、Repository 收敛为两模式
- [`41be94a`](https://github.com/walnut-admin/walnut-admin/commit/41be94ab4f046e2a9fed7a858e848f842a9f5a91) by @Zhaocl1997 **server** 删掉死库 libs/delay，注册面与文档计数一起清
- [`9238dcc`](https://github.com/walnut-admin/walnut-admin/commit/9238dcc885b2cb06ab7aca675cbafe2aa8c95ca6) by @Zhaocl1997 **server** 测试目录重整——接口按模块、集成按领域、单测收进 __tests__/
- [`d3cd2b5`](https://github.com/walnut-admin/walnut-admin/commit/d3cd2b5c17c59ed550d83dfa1246106578b3a582) by @Zhaocl1997 **server** 退役 DEVICE_ID_ENCRYPTION_KEY（0 消费者，部署契约同步缩到 4 个）
- [`5aa128f`](https://github.com/walnut-admin/walnut-admin/commit/5aa128f5a99ccc587f6bf2773f3197d303d59021) by @Zhaocl1997 **admin** axios 分层收敛 C0–C2——接缝清理，@walnut/http 零 workspace 依赖
- [`e3a067d`](https://github.com/walnut-admin/walnut-admin/commit/e3a067d13315b85564b8e528957de4197694d1bf) by @Zhaocl1997 **http** 删除永不触发的 requestInterceptorsCatch 死接线

### 基建（CI / 构建 / 部署）

- [`24df8c5`](https://github.com/walnut-admin/walnut-admin/commit/24df8c500f767d94d3ec7d969ee35e3dacaa99a4) by @Zhaocl1997 **tooling** nightly E2E 工作流——严格 artifact 口径（junit/json/脱敏日志/stack/基线清单）
- [`ff90d96`](https://github.com/walnut-admin/walnut-admin/commit/ff90d96f05e6cb74d0af736975200fb112e15995) by @Zhaocl1997 **tooling** nightly 基线跨 run 缓存并切回基线路径
- [`ce66440`](https://github.com/walnut-admin/walnut-admin/commit/ce66440ee53aa8a32bc6aa5afd2f80395298664a) by @Zhaocl1997 **tooling** nightly prepare job 产物共享与 admin prod 构建 clean
- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`396320b`](https://github.com/walnut-admin/walnut-admin/commit/396320b42e12214f7e5bf9b8652e7c9f8f64c97d) by @Zhaocl1997 **tooling** oxfmt 正式接入，ESLint 拆除 stylistic，format:check 进门禁三表
- [`6ee45d6`](https://github.com/walnut-admin/walnut-admin/commit/6ee45d62353e1a0cf516e7c8719d72efbb445c6a) by @Zhaocl1997 **tooling** oxlint 双轨接入（correctness 兜底+去重两段式），lint:oxlint 进 CI
- [`55258b8`](https://github.com/walnut-admin/walnut-admin/commit/55258b80778ecfcf6e41b7e4953e365bec1ee086) by @Zhaocl1997 **contract** tsdown 接管共享包 CJS 构建（utils-core+contract），移除 vite lib 管线
- [`25cd245`](https://github.com/walnut-admin/walnut-admin/commit/25cd245cb7b041c44683bb714affe69ab5c5fca6) by @Zhaocl1997 **admin** vue-tsc 3.3.14（修 JSONEditor handler 类型+dts 缩减竞态），oxlint 进 prepush
- [`413f6ad`](https://github.com/walnut-admin/walnut-admin/commit/413f6ad995baa187304a190d3e1f85d1a29032bb) by @Zhaocl1997 **pnpm** knip 修绿（142→0）与依赖卫生，docs 接入 vue-tsc，迁移 Ledger 落盘
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）
- [`a5b2a5e`](https://github.com/walnut-admin/walnut-admin/commit/a5b2a5ee17113e3eeb51ae225d5a70d4d1d25aa3) by @Zhaocl1997 **pnpm** vitest 5.1.2 升级，contract test/build dist 竞态修复，test:debug 修复

## 0.1.7

### 基建（CI / 构建 / 部署）

- [`5ee3a50`](https://github.com/walnut-admin/walnut-admin/commit/5ee3a5048ddc8d1033c15d8d12b2934225bc0678) by @Zhaocl1997 **tooling** 新增 workflow shell 语法门禁（逐块 bash -n）+ 五处接线

## 0.1.1

### 修复

- [`6d4598b`](https://github.com/walnut-admin/walnut-admin/commit/6d4598b7d9c7f3a02b3a11b486ed3c28fe7bca45) **release** 只改基建的提交不再被当成噪声丢弃 —— 归到 `infra` 桶并按 type 参与发版
- [`d26566b`](https://github.com/walnut-admin/walnut-admin/commit/d26566bd5bc831c2ce4baafdef969f4d5ec8dc9b) **release** 载体包改成真实包名 `@walnut/scripts`（上一版自造的 `infra` 被 pnpm 拒了）

## 0.1.0

### 新功能

- [`b63ec42`](https://github.com/walnut-admin/walnut-admin/commit/b63ec42ad270db58522cf0d1385a432fb94b4175) by @Zhaocl1997 three-repo monorepo merge — Phase 1 complete
- [`b4db0d2`](https://github.com/walnut-admin/walnut-admin/commit/b4db0d2b34015e55e6dda6a04b88ebdc66a718f9) by @Zhaocl1997 dotenvx encrypted env management + staging->stage unification
- [`f00f980`](https://github.com/walnut-admin/walnut-admin/commit/f00f98089af3800384f85cac38802a16842bc20e) by @Zhaocl1997 add turbo boundaries with tag-based architecture enforcement
- [`baf5207`](https://github.com/walnut-admin/walnut-admin/commit/baf52075dc83dd36d146cf16df76998f98509ab6) by @Zhaocl1997 selective barrel exports for all packages, add ADR 0013
- [`2c3c604`](https://github.com/walnut-admin/walnut-admin/commit/2c3c6042f89d3d04be2739bc5b5acd665daa2fdb) by @Zhaocl1997 **deploy** 部署后验证（post-verify）——轮询容器日志 + 端到端校验
- [`9100a41`](https://github.com/walnut-admin/walnut-admin/commit/9100a4138cb99f87509895807f34fc87708445e4) by @Zhaocl1997 **tooling** 新增「文档引用」门禁 —— 活文档里的包名与仓库路径必须真实存在
- [`64512cc`](https://github.com/walnut-admin/walnut-admin/commit/64512cc754ca6d3af00f71b782615ebeca9a9f0e) by @Zhaocl1997 **tooling** 文档门禁扩到 markdown 链接 + R11 收尾（又抓出 17 类真失效）
- [`ca07d53`](https://github.com/walnut-admin/walnut-admin/commit/ca07d532bb10416e41e200eed4a5922c36831134) by @Zhaocl1997 **tooling** 新增共享测试预设 @walnut/vitest-config（第 6 个 tooling 包，P3-14）
- [`27b092f`](https://github.com/walnut-admin/walnut-admin/commit/27b092faa080ab1dd2df143fb311ca4fd3ade0af) by @Zhaocl1997 **tooling** 文档代码块门禁落地（F2③）—— 先量后做，把「必须编译」收窄成「必须能解析」
- [`ffb03cb`](https://github.com/walnut-admin/walnut-admin/commit/ffb03cb69f62e31cfdbd856d9e4c0faea488bdd4) by @Zhaocl1997 **tooling** 字数门禁 + 文档架构（F7/F8）+ prepush 长串改成门禁表与并行执行器
- [`a157e08`](https://github.com/walnut-admin/walnut-admin/commit/a157e08ad960b4b419b1851dcc9f76256fb17b39) by @Zhaocl1997 **tooling** 根级 lint 变成可缓存的 turbo 根任务
- [`da2c36d`](https://github.com/walnut-admin/walnut-admin/commit/da2c36d4d80026ccf148c217d6cf673760242b83) by @Zhaocl1997 **tooling** turbo 升到 2.11.2，拿到本地缓存回收与并发上限
- [`23d63c4`](https://github.com/walnut-admin/walnut-admin/commit/23d63c45a35f30da6fe2971d3fda58051e3169a2) by @Zhaocl1997 **tooling** 接 eslint-plugin-turbo，未声明的环境变量不再被静默剥离
- [`8dfde30`](https://github.com/walnut-admin/walnut-admin/commit/8dfde3056634df76017450d7b9a05057d6134805) by @Zhaocl1997 **tooling** 门禁接线反向断言 + catalog 锁步门禁（A1/A2/A3/A4/B1/B2）
- [`6cf07f6`](https://github.com/walnut-admin/walnut-admin/commit/6cf07f60014aa4df7568a38386ed4f20dc11a3a6) by @Zhaocl1997 **tooling** 产物去密体检（lint:dist）
- [`b88227d`](https://github.com/walnut-admin/walnut-admin/commit/b88227d0d035da8d71764f15874e08f4a5d90c50) by @Zhaocl1997 **eslint-config** 两条脚本入口规则（文件头 / 退出码三态）+ 本包第一套测试
- [`b823a01`](https://github.com/walnut-admin/walnut-admin/commit/b823a0116e2adfa552267ce434c0c3a160d56e29) by @Zhaocl1997 **tooling** 源码密钥形态门禁（lint:secrets）—— 被一次真实的 push 拒绝逼出来的
- [`ab240c8`](https://github.com/walnut-admin/walnut-admin/commit/ab240c869695d2b39c6d44417434fed748589f0f) by @Zhaocl1997 **tooling** exports-shape 门禁（lint:exports）+ 对比页状态补齐
- [`cac3590`](https://github.com/walnut-admin/walnut-admin/commit/cac359017cb8424bdfe29c809f170cbaf832abfe) by @Zhaocl1997 **tooling** 新门禁 lint:pre-hooks —— 跑 vite / vue-tsc 的脚本必须先接生成（那次 CI 事故的守卫）
- [`baebffd`](https://github.com/walnut-admin/walnut-admin/commit/baebffde2a2428edc2df6905fab2176cc4f516a3) by @Zhaocl1997 **tooling** lint:doc-ts 校验 `json` 块 + 7 处标错语言的块改标 `jsonc`
- [`a01d451`](https://github.com/walnut-admin/walnut-admin/commit/a01d45150fdda280b3ce926b82efb112b9153916) by @Zhaocl1997 **tooling** 新增 `lint:dts` —— 手写 .d.ts 关掉 skipLibCheck 查一遍
- [`f0f2636`](https://github.com/walnut-admin/walnut-admin/commit/f0f2636d86b7c7d1783bba4ab241bcbb316348de) by @Zhaocl1997 **tooling** 新增本地规则「注释里不许有 emoji」+ 全仓清理存量
- [`970d669`](https://github.com/walnut-admin/walnut-admin/commit/970d669d20fa89a87aa8eaa99865da294220a4b2) by @Zhaocl1997 **tooling** 新增 `pnpm lint:seed` —— 初始化数据的形态门禁（含 12 条反例用例）
- [`7426bfc`](https://github.com/walnut-admin/walnut-admin/commit/7426bfcf4d0068c4fb97feda2e446418231c3192) by @Zhaocl1997 **tooling** 新增 `pnpm lint:emoji` —— 注释里不许有 emoji（跨所有被跟踪文本文件）+ 常驻文档去 emoji
- [`96c2143`](https://github.com/walnut-admin/walnut-admin/commit/96c214336c22fb4f1c51b5fa5f2f4272f7ab7e2d) by @Zhaocl1997 **tooling** `pnpm seed:pack` + 随 Release 发布初始化数据资产
- [`b287256`](https://github.com/walnut-admin/walnut-admin/commit/b287256a3df31b1c247fbf02d0807e4695383684) by @Zhaocl1997 **deploy** 首次部署注入参考数据（默认关闭的开关；只插不改）+ 部署侧文档

### 修复

- [`576964d`](https://github.com/walnut-admin/walnut-admin/commit/576964d1002b07c33237adda15e1b1251964f851) by @Zhaocl1997 **eslint** move @antfu/eslint-config to catalog, declare in all consumers
- [`c3b6780`](https://github.com/walnut-admin/walnut-admin/commit/c3b6780b788753256e645f7839d740d7c4bd5e4f) by @Zhaocl1997 **docs** add netlify.toml for VitePress deployment
- [`30f6017`](https://github.com/walnut-admin/walnut-admin/commit/30f6017c988950c0f51c05394aefb7d7791bb4ac) by @Zhaocl1997 **release** auto-changeset 显式提及 fixed 组代表包，修复共享包永不升级
- [`134f057`](https://github.com/walnut-admin/walnut-admin/commit/134f0577fe9f4779b7f9ed1679b40aceb771f8ce) by @Zhaocl1997 **admin** enable brotli precompression, fix server prod paths, update env docs
- [`06864c5`](https://github.com/walnut-admin/walnut-admin/commit/06864c51dab3a769370b7c49977366e57bd1b440) by @Zhaocl1997 **server** encrypt-env 全量重建 .env.keys，消除密钥无限累积
- [`b6ac29a`](https://github.com/walnut-admin/walnut-admin/commit/b6ac29ae4abc0e0339725814efefed0c61a59fb2) by @Zhaocl1997 **server** setup-env 纳入基础 .env 加密，修复 CI 构建缺变量
- [`3e9d34b`](https://github.com/walnut-admin/walnut-admin/commit/3e9d34b61487e9cb6e05e003b6052251d066acca) by @Zhaocl1997 **release** 归属表里的幽灵包 `@walnut/tooling` + 补上该模块缺失的测试守卫
- [`6fdd679`](https://github.com/walnut-admin/walnut-admin/commit/6fdd6795811a2874777de4d6652e86fb72fdc864) by @Zhaocl1997 **server** staging 构建落到独立的 dist-stage（P3-22）
- [`730e759`](https://github.com/walnut-admin/walnut-admin/commit/730e759c2d3be90dd6fa010dd45287d4c4681dca) by @Zhaocl1997 **tooling** 把 NODE_ENV 移出缓存哈希（可见但不参与）
- [`45b87cd`](https://github.com/walnut-admin/walnut-admin/commit/45b87cddaba3b438c8261836289a1e89d7faf365) by @Zhaocl1997 **tooling** turbo 配置门禁在 CI 上跑不了（Windows-only）+ 补 tags 三条不变量
- [`98423b5`](https://github.com/walnut-admin/walnut-admin/commit/98423b55a8fc9678c25fbdba85c299431b23a355) by @Zhaocl1997 **admin** 两个 unplugin 的 dts 移出跟踪面（生成物不该被 git 追踪）
- [`d4089e3`](https://github.com/walnut-admin/walnut-admin/commit/d4089e3254de4b0379cd8446a467ae641cc74932) by @Zhaocl1997 **tooling** lint 的 --concurrency=auto 换成固定 4（12 worker 偶发 0xC0000005）

### 重构

- [`c1f2c8a`](https://github.com/walnut-admin/walnut-admin/commit/c1f2c8adef9cecc129fc9020dd82010efbd433f2) by @Zhaocl1997 **lint** extract shared @walnut/eslint-config package, add curated barrel exports
- [`2f8cb86`](https://github.com/walnut-admin/walnut-admin/commit/2f8cb86e9a946ae92b5d7fd08f556091b581f9f2) by @Zhaocl1997 **release** 接入 changelog-github per-package CHANGELOG，移除 git-cliff 并统一 repository
- [`1dc9e10`](https://github.com/walnut-admin/walnut-admin/commit/1dc9e100e6331e709a99d99c9aac3a13295950c8) by @Zhaocl1997 **server** remove env template dirs, keep env-encrypted (comments as template) + env-local
- [`aef0cf7`](https://github.com/walnut-admin/walnut-admin/commit/aef0cf749e70c5f2d8b08600f2088222cd4dfbf6) by @Zhaocl1997 **tooling** 门禁接上已有的输出/错误层（唯一映射 + 统一文案）—— C1
