# @walnut/contract

## 0.4.6

## 0.4.5

## 0.4.4

## 0.4.3

### 新功能

- [`b2eede7`](https://github.com/walnut-admin/walnut-admin/commit/b2eede75a9772c7942cf8b95b1c235801631665a) by @Zhaocl1997 **contract** 账号-角色-权限与多端会话契约统一为全局单一模型

## 0.4.2

## 0.4.1

### 新功能

- [`389afcc`](https://github.com/walnut-admin/walnut-admin/commit/389afccef25183f51b01c9f154137654203eafe7) by @Zhaocl1997 **server** unify TOTP self-service, open shared capabilities and repair journey auth

### 修复

- [`66bba44`](https://github.com/walnut-admin/walnut-admin/commit/66bba440525eac9a53efeff98d1cfb16e3d05a71) by @Zhaocl1997 **contract** align policy-center mutation wire schema and add parity drift gate

## 0.4.0

### 新功能

- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`5e674da`](https://github.com/walnut-admin/walnut-admin/commit/5e674da7f36ccd9a4d4ffb1ef2d6e8b98da5c7e1) by @Zhaocl1997 **server** response signing v3, SignGuard split and MFA login fix
- [`f73cfe6`](https://github.com/walnut-admin/walnut-admin/commit/f73cfe678d500f2f4288027e3ba10db3726714d6) by @Zhaocl1997 **server** remove signing legacy, integrate device SDK and add docs norms
- [`452f51b`](https://github.com/walnut-admin/walnut-admin/commit/452f51b5aa2e37cd82ac1d366dd08289379e4d90) by @Zhaocl1997 **security** make request and response signing v3-only

## 0.3.2

## 0.3.1

## 0.3.0

### 新功能

- [`5e21fd4`](https://github.com/walnut-admin/walnut-admin/commit/5e21fd4a2f73356ebe85927d84d5ff6209410fdb) **contract** share visitor read-only suffixes and auth routes
- [`3a3af38`](https://github.com/walnut-admin/walnut-admin/commit/3a3af38e3103584b3d490f7425c36e2cdf3b85ab) **server** manage WebAuthn credentials with session-scoped MFA proof
- [`e70b2c1`](https://github.com/walnut-admin/walnut-admin/commit/e70b2c1dde58a19c7fcc472f2f570885a462a493) **contract** add typed auth policy declarations and capability ceilings
- [`c6dc774`](https://github.com/walnut-admin/walnut-admin/commit/c6dc774fe65e8f764f5b1bdf07b157eee562a185) **server** require standard CAP for desktop and mobile app
- [`2e6dbb1`](https://github.com/walnut-admin/walnut-admin/commit/2e6dbb17948ee15372f02b573ba15f3b199a61a9) **contract** add unified OPAQUE and password strength routes
- [`46a156a`](https://github.com/walnut-admin/walnut-admin/commit/46a156ae3633d02615c5dfd6d8ff77962e013b05) **contract** add policy center and miniapp wasm auth contracts
- [`eb8ee61`](https://github.com/walnut-admin/walnut-admin/commit/eb8ee6118be9f6c2a5ac7908a56c35fe332d9eed) **contract** add policy center runtime, desktop loopback, and closure auth contracts
- [`69f497f`](https://github.com/walnut-admin/walnut-admin/commit/69f497fe292d439a0893168b036a69e2ce8765f0) **sign-sdk** add multi-end request signing SDK and pilot integrations
- [`4dda3c3`](https://github.com/walnut-admin/walnut-admin/commit/4dda3c3135ccac8ef98077940a9e02776dd1cfb7) **sign-sdk** merge multi-end request signing SDK pilot
- [`a36bbaa`](https://github.com/walnut-admin/walnut-admin/commit/a36bbaa2d76ba0d641514db01a941b7be282a7ca) **sign-sdk** fold native key id into X-Sign v1 envelope
- [`1e09360`](https://github.com/walnut-admin/walnut-admin/commit/1e0936069a2302fb1395d7427a1adca9c3da8191) **contract** default same-client login to replace old session
- [`fef8ed6`](https://github.com/walnut-admin/walnut-admin/commit/fef8ed6fe93f0926d44e9a9e2d0d7d88045aef51) **contract** share session end reason vocabulary
- [`356ed89`](https://github.com/walnut-admin/walnut-admin/commit/356ed89a6df5a55e6c5c820d823475a657e9da9f) **server** unify per-session sessionExportKey across login methods and clients
- [`2709b30`](https://github.com/walnut-admin/walnut-admin/commit/2709b306c28ed4c3c90b155872ba6bfcd29ef621) **server** share access-gated endpoints across admin and app
- [`674037e`](https://github.com/walnut-admin/walnut-admin/commit/674037e53dd43f5ee579ad2a756333ba77d4fe26) **server** switch native signing to browser-only PoP channel
- [`82e39a0`](https://github.com/walnut-admin/walnut-admin/commit/82e39a018b2ab4746ec24a3ee16131bee97198c0) **sign-sdk** add sign v2 protocol across four ends and guard
- [`435ba90`](https://github.com/walnut-admin/walnut-admin/commit/435ba90d40a98e4b885684602d75c4fab9ed68d0) **server** require old-key proof for sign rotation and add secure reset (R2-B)
- [`9e3b0ee`](https://github.com/walnut-admin/walnut-admin/commit/9e3b0eeeb0d5b4ff3c921ff3e1158fc445fb97de) **server** high-value response signing (X-Response-Sign) with fail-closed client verify
- [`1f06018`](https://github.com/walnut-admin/walnut-admin/commit/1f06018bbbb3ac33634454bf6a580f1d69faf147) **sign-sdk** add sign v2 protocol across four ends and guard
- [`8a04d70`](https://github.com/walnut-admin/walnut-admin/commit/8a04d70cf94779c32c73911f78888aae7e09fedd) **server** one-time sensitive step-up tickets replace device grant

### 修复

- [`1c66e2a`](https://github.com/walnut-admin/walnut-admin/commit/1c66e2aa15fc2f850cde5fb04708c53f62c51777) **server** fail closed auth policy, MFA and OTP capability decisions
- [`4ce687a`](https://github.com/walnut-admin/walnut-admin/commit/4ce687acb8c1fb6a28ba502c8dc5a3d574d26731) **contract** expose native sign headers in the CORS allowlist
- [`2400137`](https://github.com/walnut-admin/walnut-admin/commit/2400137df2dc555c4cb055b5ceff164673cebf69) **server** require proof of possession for signing key registration
- [`a33e8d5`](https://github.com/walnut-admin/walnut-admin/commit/a33e8d5384605ddf3e75c66fc0598507dc073e3d) **server** align response-sign with sign-v2 session hash and add real API E2E
- [`0abcb12`](https://github.com/walnut-admin/walnut-admin/commit/0abcb125338103a482740b385f22c9a42f77762a) **server** align sensitive ticket merge with reset paths and unit tests
- [`a573de3`](https://github.com/walnut-admin/walnut-admin/commit/a573de312d4dadad5a0e069c848201c2d5d5eb64) **server** harden required v2 paths and reset step-up policies

### 重构

- [`e8e8d3a`](https://github.com/walnut-admin/walnut-admin/commit/e8e8d3a3edacd8d64d51d4b6921b5441d4da0676) **contract** remove deprecated app-password login channel
- [`70af2f9`](https://github.com/walnut-admin/walnut-admin/commit/70af2f961f1578bb4c48af920f1b68382c81ae00) **contract** remove dead self-service permission points
- [`82c4c38`](https://github.com/walnut-admin/walnut-admin/commit/82c4c38f6d98fe7fc10e1fbf097e09d691b69d65) **auth** name per-session key sessionDataKey
- [`48e50c4`](https://github.com/walnut-admin/walnut-admin/commit/48e50c474e462984d244282e3aa51b603da7d76d) **server** source exportKey client-side and stop server-issued sessionDataKey
- [`ee8ceb6`](https://github.com/walnut-admin/walnut-admin/commit/ee8ceb6280c4144a8d6662323cc0788ea11c4c05) **server** retire native signKey service and legacy interceptors

## 0.2.8

## 0.2.7

### 新功能

- [`2c7c649`](https://github.com/walnut-admin/walnut-admin/commit/2c7c649c79cca470e3f2deaf9a8004d1f9f80447) by @Zhaocl1997 **contract** AT 增加 av，新增 40120 AUTHZ_VERSION_STALE
- [`d38cb5e`](https://github.com/walnut-admin/walnut-admin/commit/d38cb5e49c05aa6f1149d75bdb809ef79f1fe226) by @Zhaocl1997 **server** P1 多端认证内核（clientType/policy/RT 通道/会话管理）
- [`69fc6c8`](https://github.com/walnut-admin/walnut-admin/commit/69fc6c8922a8bd2772b360699369ca636c045991) by @Zhaocl1997 **server** 认证内核收口（P1-9 再认证/P1-10 Google/MFA 入口/WS 撤销）
- [`5672cfa`](https://github.com/walnut-admin/walnut-admin/commit/5672cfa84895e03dbb6bd13777d044d0455b094d) by @Zhaocl1997 **contract** 多端契约、错误码与缓存键收口
- [`d18089b`](https://github.com/walnut-admin/walnut-admin/commit/d18089b13fb9758dd6d26f54b6c34cf520c928fd) by @Zhaocl1997 **contract** 40137 与 app capabilities
- [`9046ff1`](https://github.com/walnut-admin/walnut-admin/commit/9046ff1ce145132a8a01ba53cda20c4be03f946e) by @Zhaocl1997 **contract** 桌面快捷登录契约与 ADR 0042
- [`5abe05f`](https://github.com/walnut-admin/walnut-admin/commit/5abe05f76a333b7f895e16e4494e1ca565c38f4f) by @Zhaocl1997 **server** Q1 QR 登录端点
- [`5d0ec67`](https://github.com/walnut-admin/walnut-admin/commit/5d0ec67121dabc641b7171d12ad5eb595bb25065) by @Zhaocl1997 **server** B4 app 密码与 reauth OTP
- [`b595763`](https://github.com/walnut-admin/walnut-admin/commit/b5957634e53f1835f740f26a91a0edabd29527d2) by @Zhaocl1997 **server** D0 device intent 端点
- [`a649f86`](https://github.com/walnut-admin/walnut-admin/commit/a649f865462a121ebe3090558fd77e3700bf6a15) by @Zhaocl1997 **server** K7a 账号权威收口
- [`932d403`](https://github.com/walnut-admin/walnut-admin/commit/932d4033675f3f767aae14d50643e166317082d1) by @Zhaocl1997 **server** K7b 策略按客户端与安全默认值
- [`08e2f81`](https://github.com/walnut-admin/walnut-admin/commit/08e2f81b8893629dc8dd398f331981965ce2d88f) by @Zhaocl1997 **server** K7c admin native 与移除 admin-mobile

### 修复

- [`c77b822`](https://github.com/walnut-admin/walnut-admin/commit/c77b822331903fdc6bec423cbadd14b72a6c17a1) by @Zhaocl1997 **contract** clientType header 常量单一真源
- [`cf181c0`](https://github.com/walnut-admin/walnut-admin/commit/cf181c0ff5dd37931b8f76fc3dfadfac3dc4c694) by @Zhaocl1997 **server** 数据库去重迁移（策略维度/无用索引/CHECK/RT claims）
- [`95c28e0`](https://github.com/walnut-admin/walnut-admin/commit/95c28e0f8646c2610d22d618bad1efa90df1e995) by @Zhaocl1997 **desktop** 移除 summary 账号暴露

### 重构

- [`e3d8164`](https://github.com/walnut-admin/walnut-admin/commit/e3d8164f33dc6337dc7c6a9e21e63b719bb760a2) by @Zhaocl1997 **server** 类型加固 roleMode/clientType

## 0.2.6

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`7497999`](https://github.com/walnut-admin/walnut-admin/commit/749799933a428f59772e25bc4bc3253713b0f35c) by @Zhaocl1997 **server** B9 回收站 PG 化收官——恢复注册表装配，Mongo 数据访问全量下线
- [`f90bcd5`](https://github.com/walnut-admin/walnut-admin/commit/f90bcd51a35f2390a13ce5c34ff3ad895008ca18) by @Zhaocl1997 **server** 数据权限二期批 2——demo 部门归属 + 六档角色表单 + M1-M10 测试矩阵
- [`4f7baba`](https://github.com/walnut-admin/walnut-admin/commit/4f7baba51573476ecba4c9684e652443e28614c6) by @Zhaocl1997 **contract** 数据权限六档常量进契约——DataScope 前后端同源
- [`1dc0a3d`](https://github.com/walnut-admin/walnut-admin/commit/1dc0a3d655696d64ec9e9eacdb49643988aa74cf) by @Zhaocl1997 **server** libs 解耦批 4——list/crud/scope-resolver/token 抽入 libs
- [`3c63372`](https://github.com/walnut-admin/walnut-admin/commit/3c6337201246f43c8c3092db8649b8881c6fd194) by @Zhaocl1997 **server** libs 解耦批 5——repository/rsa/ip 抽入 libs（全计划最重一批）
- [`6f93a49`](https://github.com/walnut-admin/walnut-admin/commit/6f93a49d2f86b5573d03d6f9907c6c2c59d2219a) by @Zhaocl1997 **server** W3+W4——分层守卫补盲 + 命名卫生 + CI openapi 门禁
- [`d654102`](https://github.com/walnut-admin/walnut-admin/commit/d65410238aee758f8562f3919888b1f3db9754b6) by @Zhaocl1997 **contract** U1——契约上收批（六模块 + entries 门禁 + 双端接线）
- [`55d89ac`](https://github.com/walnut-admin/walnut-admin/commit/55d89ac4881e4f962e9a64435b81b08fa1129afd) by @Zhaocl1997 **contract** U2——路由目录批（parity 门禁 + 前缀全常量化 + admin 清零）
- [`c7dcdaf`](https://github.com/walnut-admin/walnut-admin/commit/c7dcdaf1843e39598e1a94129646186787f3a076) by @Zhaocl1997 **contract** list 入参换显式 filters wire，排序补主键兜底
- [`570b744`](https://github.com/walnut-admin/walnut-admin/commit/570b7448f92a3e39ac1641b8c070f857855bab57) by @Zhaocl1997 **server** 风控按端点分级 fail-close、撤掉多余 IpFree、心跳行键改服务端 deviceId
- [`befd06f`](https://github.com/walnut-admin/walnut-admin/commit/befd06f5aa65a6529ac999ca2f0eb8d5982efda0) by @Zhaocl1997 **server** DecryptRequest 修正并接通请求加密信封
- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）
- [`a58072c`](https://github.com/walnut-admin/walnut-admin/commit/a58072c5e3ecdd546a5f2e509142f9635d64910c) by @Zhaocl1997 **server** ESM P0 预备——contract/utils 双格式 dist、170 处 import type、lodash 子路径
- [`a2ba22f`](https://github.com/walnut-admin/walnut-admin/commit/a2ba22f4d68faffd9fee44ecdce2dec1b6d405c2) by @Zhaocl1997 **contract** 新增权限码契约模块（C3）
- [`84f7966`](https://github.com/walnut-admin/walnut-admin/commit/84f7966d3957c1deea7db98d7dbfc45f7a67f4b2) by @Zhaocl1997 **contract** wire 枚举上收——identity/security/audit/domain/cache 五模块（C5）
- [`5464d60`](https://github.com/walnut-admin/walnut-admin/commit/5464d608789b32c9fbf2d6ea6092bb2e9d9482ae) by @Zhaocl1997 **contract** 校验常量上收——分页/口令/锁屏/TOTP/limits 单一真源（C6）
- [`3e072a9`](https://github.com/walnut-admin/walnut-admin/commit/3e072a9949f3c85a2a680a575fbb4b53ff19a4ee) by @Zhaocl1997 **contract** 字典契约模块——14 个 dict type 名 + 布尔值协议（C7）
- [`8c53384`](https://github.com/walnut-admin/walnut-admin/commit/8c5338458cdcdc767270295a872cc53f957c57f3) by @Zhaocl1997 **contract** 路由常量补全——monitor 心跳/强踢、OAuth SSE、device/log 动作与 sensitive verify（C8）
- [`a326a86`](https://github.com/walnut-admin/walnut-admin/commit/a326a869fb08deb5bccd68ec6c420cd4f1aade08) by @Zhaocl1997 **contract** 路由占位语法统一为 {id}（parity 归一 + admin 消费面同步）
- [`3e2d5f0`](https://github.com/walnut-admin/walnut-admin/commit/3e2d5f0cfbdf541e2a544e09db4a9cb21ac7c23c) by @Zhaocl1997 **contract** 删除无消费者的静态实例路由 KEY_AES_URL
- [`8cbf611`](https://github.com/walnut-admin/walnut-admin/commit/8cbf6119ea281cdf6511a3454f19e18791959212) by @Zhaocl1997 **contract** 上收加密信封类型、uuid 判据与批量 id 分隔符
- [`43beddb`](https://github.com/walnut-admin/walnut-admin/commit/43beddb06f24c238f2135b9c90612d8bba9fc152) by @Zhaocl1997 **contract** 上收表格界面态 IWalnutTableListState

### 修复

- [`771d06d`](https://github.com/walnut-admin/walnut-admin/commit/771d06da5f375a73f0745753313ca50f5c44247b) by @Zhaocl1997 **pnpm** 依赖安全升版——24 条 catalog + Nest 线 + 6 override，清 72 条 audit 通告
- [`8f1a5c1`](https://github.com/walnut-admin/walnut-admin/commit/8f1a5c16628abbe33521304387ad088823132a7f) by @Zhaocl1997 **contract** 契约收口 C0——MFA WebAuthn transport 值集补齐 7 值
- [`0146464`](https://github.com/walnut-admin/walnut-admin/commit/0146464e07f8b782d5d48eb242dd3b977489a32c) by @Zhaocl1997 **contract** validation 常量注释与实现对齐（C6 P3-2/P3-3）
- [`d058440`](https://github.com/walnut-admin/walnut-admin/commit/d058440aab15bb0e2b6ebd867c437928680b0777) by @Zhaocl1997 **tooling** contract test 去掉脚本内重建 dist，消除与 e2e 读 dist 的竞态（C6 P3-7）
- [`d85cd83`](https://github.com/walnut-admin/walnut-admin/commit/d85cd83f8de6637ebd342b207be2d815ccab1461) by @Zhaocl1997 **contract** cache 分类注释对齐 server 保护集（C7 review P3-1）

### 重构

- [`356f872`](https://github.com/walnut-admin/walnut-admin/commit/356f872b61c8c415b1ea2531d10f9e96f8cd1fd4) by @Zhaocl1997 **server** schema 层并入 dto——24 个基座类改 DTOBase，schema 目录消失
- [`c9f43f2`](https://github.com/walnut-admin/walnut-admin/commit/c9f43f2bc5bec29cf3dd06f59b6b5496758626d5) by @Zhaocl1997 **contract** UA 形状收纯类型 IWalnutAdminSharedUserAgent（X1）
- [`9dfead4`](https://github.com/walnut-admin/walnut-admin/commit/9dfead4b63e2f8f42534b600882f40b500410f36) by @Zhaocl1997 **hoc** 删除 WithValue HOC 并清理依赖与全仓引用

### 基建（CI / 构建 / 部署）

- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`55258b8`](https://github.com/walnut-admin/walnut-admin/commit/55258b80778ecfcf6e41b7e4953e365bec1ee086) by @Zhaocl1997 **contract** tsdown 接管共享包 CJS 构建（utils-core+contract），移除 vite lib 管线
- [`6086088`](https://github.com/walnut-admin/walnut-admin/commit/60860886f37d45c7997e076de794973eaa162319) by @Zhaocl1997 **pnpm** tsrs 影子接线（types:check:tsrs report-only），server tsBuildInfo 分离
- [`6e0e68d`](https://github.com/walnut-admin/walnut-admin/commit/6e0e68db007611fdc41a46f6be2687d884bc2857) by @Zhaocl1997 **pnpm** tsrs 整批转正——types:check 主脚本切换，影子面退役
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）
- [`a5b2a5e`](https://github.com/walnut-admin/walnut-admin/commit/a5b2a5ee17113e3eeb51ae225d5a70d4d1d25aa3) by @Zhaocl1997 **pnpm** vitest 5.1.2 升级，contract test/build dist 竞态修复，test:debug 修复

## 0.1.0

### 新功能

- [`04130cf`](https://github.com/walnut-admin/walnut-admin/commit/04130cf295d6bb7acfbade28b4becb5097859f48) by @Zhaocl1997 Step 2.1 — add socket/cookie/token/AES-GCM constants to contract, de-duplicate across FE/BE
- [`0261bf1`](https://github.com/walnut-admin/walnut-admin/commit/0261bf184ae59314972b9c805fd37c64856eaed4) by @Zhaocl1997 **contract** 补全路由常量，迁移 admin 硬编码 API 路径
- [`ca07d53`](https://github.com/walnut-admin/walnut-admin/commit/ca07d532bb10416e41e200eed4a5922c36831134) by @Zhaocl1997 **tooling** 新增共享测试预设 @walnut/vitest-config（第 6 个 tooling 包，P3-14）
- [`ffb03cb`](https://github.com/walnut-admin/walnut-admin/commit/ffb03cb69f62e31cfdbd856d9e4c0faea488bdd4) by @Zhaocl1997 **tooling** 字数门禁 + 文档架构（F7/F8）+ prepush 长串改成门禁表与并行执行器

### 修复

- [`5c64f2a`](https://github.com/walnut-admin/walnut-admin/commit/5c64f2a4f494c652911c4acb22f741e7739e8791) by @Zhaocl1997 **utils** anchor phone regex with ^, commit contract snapshots
- [`d4089e3`](https://github.com/walnut-admin/walnut-admin/commit/d4089e3254de4b0379cd8446a467ae641cc74932) by @Zhaocl1997 **tooling** lint 的 --concurrency=auto 换成固定 4（12 worker 偶发 0xC0000005）
