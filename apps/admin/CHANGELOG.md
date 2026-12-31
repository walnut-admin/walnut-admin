# @walnut/admin

## 0.4.5

### 修复

- [`24f7ebc`](https://github.com/walnut-admin/walnut-admin/commit/24f7ebc9bb6bbdf73ba4087563029b43cf0647aa) by @Zhaocl1997 **deploy** 部署迁移前强制 pg_dump 备份、校验与保留最近 5 份
- [`d799f06`](https://github.com/walnut-admin/walnut-admin/commit/d799f06ef2e56ff86b5e9cd11bddf5a6f34ee790) by @Zhaocl1997 **pnpm** 升级传递依赖 override 修复新公告
- [`6f07b1e`](https://github.com/walnut-admin/walnut-admin/commit/6f07b1e704ac9f360e73028519f718479fa29309) by @Zhaocl1997 **pnpm** 将 ws override 升至 8.23.4 修复新公告
- [`735e52d`](https://github.com/walnut-admin/walnut-admin/commit/735e52dda8b6c1fc35061874cb4de94a1611f2dd) by @Zhaocl1997 **pnpm** 升级 glob 至 15.0.20 修复新公告并联动依赖

## 0.4.4

### 基建（CI / 构建 / 部署）

- [`d0ab60d`](https://github.com/walnut-admin/walnut-admin/commit/d0ab60d7c3f90b76bc842e458e9d19429a02a521) by @Zhaocl1997 **tooling** 修复 release verify 缺少 Playwright headless-shell 安装

## 0.4.3

### 新功能

- [`760ceb6`](https://github.com/walnut-admin/walnut-admin/commit/760ceb652639c8b53acf0bd390a6de1c232c7148) by @Zhaocl1997 **admin** 管理端会话、角色与策略页面对齐全局模型
- [`3bea372`](https://github.com/walnut-admin/walnut-admin/commit/3bea37242479ef0493a1a821deeeefe6ec5418df) by @Zhaocl1997 **mobile-app** 请求准入统一并新增共享能力消费
- [`26185c7`](https://github.com/walnut-admin/walnut-admin/commit/26185c777893716e018dc1c06bc43bfb388edcb4) by @Zhaocl1997 **eslint-config** 接入 Cloudflare Oxlint 预设并迁移类型感知规则

### 修复

- [`fc88b5f`](https://github.com/walnut-admin/walnut-admin/commit/fc88b5fb2a5ca3c6c02fcee1fecc1ff964d5c20e) by @Zhaocl1997 **tooling** 修复 Cloudflare Oxlint 采纳规则命中的跨包源码

### 性能

- [`0aaa87e`](https://github.com/walnut-admin/walnut-admin/commit/0aaa87e03cb0a693d5664cb46635e11ef1b8a8f9) by @Zhaocl1997 **admin** 启用 chunkImportMap 与 inlineChunks 优化首屏与回访加载
- [`7d2dac8`](https://github.com/walnut-admin/walnut-admin/commit/7d2dac8b5abcc3dae612cb153a8ce652f461289c) by @Zhaocl1997 **admin** 启用路由级 CSS 拆分并移除 untyper 依赖

### 基建（CI / 构建 / 部署）

- [`aaa4e5c`](https://github.com/walnut-admin/walnut-admin/commit/aaa4e5c2587cc0ee88e93f8126f4f430968df453) by @Zhaocl1997 **deploy** CI/CD 工作流与监控告警同步统一模型
- [`8c9a6ba`](https://github.com/walnut-admin/walnut-admin/commit/8c9a6baed6df31ff05c41d08632a5d9b8d790112) by @Zhaocl1997 **deploy** PR CI 移除 DB-backed 集成与真实进程 e2e job
- [`13baa9c`](https://github.com/walnut-admin/walnut-admin/commit/13baa9cd9fde3d4843daa204edf6ecf8eb19bffd) by @Zhaocl1997 **deploy** OpenAPI job 改为无数据库、无密钥的纯静态检查
- [`dffa017`](https://github.com/walnut-admin/walnut-admin/commit/dffa01754b9321c2c105227ee515864c93e56b1d) by @Zhaocl1997 **tooling** 按需安装浏览器并补跑根文件扫描测试

## 0.4.2

### 新功能

- [`f3029bc`](https://github.com/walnut-admin/walnut-admin/commit/f3029bc680d16ae33e0ed098422fb197f74f1bb9) by @Zhaocl1997 **tooling** consolidate dependency security governance

### 修复

- [`469d918`](https://github.com/walnut-admin/walnut-admin/commit/469d9181217e7b7341af06b59bfff18950d28472) by @Zhaocl1997 **deploy** harden release and deployment failure paths
- [`2a408bc`](https://github.com/walnut-admin/walnut-admin/commit/2a408bc8ccee51cc8917efe761cb927495d09033) by @Zhaocl1997 **tooling** harden CI gates and operational workflows

## 0.4.1

### 新功能

- [`dcc8f0e`](https://github.com/walnut-admin/walnut-admin/commit/dcc8f0e151ce4808ccccae3932bd0def67a25cda) by @Zhaocl1997 **tooling** add text encoding integrity gate
- [`e4d5968`](https://github.com/walnut-admin/walnut-admin/commit/e4d59686b7ec6f10ff2605ebeae694ee3b43060c) by @Zhaocl1997 **tooling** add verification evidence coverage gate
- [`c675f67`](https://github.com/walnut-admin/walnut-admin/commit/c675f67c6e97d5b3d7ef809d4494f8a6387f5138) by @Zhaocl1997 **tooling** add docs-home gate and Sentry-free build configuration

### 修复

- [`a6c061e`](https://github.com/walnut-admin/walnut-admin/commit/a6c061effe795c6ef1282a9265ece03bdcc6a28e) by @Zhaocl1997 **docs** keep error catalog generator inside package boundaries
- [`c77b550`](https://github.com/walnut-admin/walnut-admin/commit/c77b550a7a4401de02bf5142ef4a70eee977a3cd) by @Zhaocl1997 **tooling** keep dependency residual note comment-lint clean
- [`a799a0e`](https://github.com/walnut-admin/walnut-admin/commit/a799a0e8e25651042334fbc724477980237546ea) by @Zhaocl1997 **e2e** include sign/crypto SDK dists in nightly stage bundle
- [`66bba44`](https://github.com/walnut-admin/walnut-admin/commit/66bba440525eac9a53efeff98d1cfb16e3d05a71) by @Zhaocl1997 **contract** align policy-center mutation wire schema and add parity drift gate
- [`beff80a`](https://github.com/walnut-admin/walnut-admin/commit/beff80aa1ba8e0d78cffed3059a58c1645394377) by @Zhaocl1997 **admin** remove Sentry and finish session-end, lock and user-detail UX

## 0.4.0

### 新功能

- [`cc80f63`](https://github.com/walnut-admin/walnut-admin/commit/cc80f6363f99d560a00cd196d5d788ae813891a8) by @Zhaocl1997 **scripts** add db:auth-readiness production gate
- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`5e674da`](https://github.com/walnut-admin/walnut-admin/commit/5e674da7f36ccd9a4d4ffb1ef2d6e8b98da5c7e1) by @Zhaocl1997 **server** response signing v3, SignGuard split and MFA login fix
- [`9d0257d`](https://github.com/walnut-admin/walnut-admin/commit/9d0257db1e5cc158af2649fdb69c9662c16ba983) by @Zhaocl1997 **sdk** split sign-sdk, move primitives to crypto-sdk, add device identity SDK core
- [`f73cfe6`](https://github.com/walnut-admin/walnut-admin/commit/f73cfe678d500f2f4288027e3ba10db3726714d6) by @Zhaocl1997 **server** remove signing legacy, integrate device SDK and add docs norms
- [`a9a48fd`](https://github.com/walnut-admin/walnut-admin/commit/a9a48fd9f1d39412c1a758fe7a47b3f61653c068) by @Zhaocl1997 **error-presentation** add 90-code presentation policy package
- [`6e9e1c1`](https://github.com/walnut-admin/walnut-admin/commit/6e9e1c1fe9849bc0ca11d5f3c87e1e7b2d623c7b) by @Zhaocl1997 **admin** integrate error presentation and device-block UX across three surfaces
- [`e610f26`](https://github.com/walnut-admin/walnut-admin/commit/e610f26191d37895a9a4d61504dcc52b30ed413b) by @Zhaocl1997 **docs** add error-code evidence archive and flow guides
- [`452f51b`](https://github.com/walnut-admin/walnut-admin/commit/452f51b5aa2e37cd82ac1d366dd08289379e4d90) by @Zhaocl1997 **security** make request and response signing v3-only
- [`2dbec92`](https://github.com/walnut-admin/walnut-admin/commit/2dbec927d381658a82bd5c32b06446e8a9c180ca) by @Zhaocl1997 **security** complete v3-only migration, evidence and docs

### 修复

- [`ba4a7c8`](https://github.com/walnut-admin/walnut-admin/commit/ba4a7c893b3fae75f4089ba12b25616b81009d19) by @Zhaocl1997 **ci** build sign-sdk and crypto-sdk dists before OpenAPI export
- [`28bcbe2`](https://github.com/walnut-admin/walnut-admin/commit/28bcbe2ea1c5b07a90eaf49b0e9c72d84b374f84) by @Zhaocl1997 **contract** refresh i18n type coverage for v3 error codes
- [`3e9544c`](https://github.com/walnut-admin/walnut-admin/commit/3e9544ccd48cd71baab0ac04e2dbbfcc095e29a7) by @Zhaocl1997 **admin** skip signing for SignFree bootstrap endpoints
- [`8befa88`](https://github.com/walnut-admin/walnut-admin/commit/8befa88457c136f1d8013e72cfdd7f71cc544e41) by @Zhaocl1997 **ci** build miniapp workspace dependencies for runtime job
- [`cf86984`](https://github.com/walnut-admin/walnut-admin/commit/cf86984d89c5ce60234925168ad84b811913ff08) by @Zhaocl1997 **e2e** declare automator dependency for media capture
- [`2be2e9d`](https://github.com/walnut-admin/walnut-admin/commit/2be2e9d744f21bc6130047706384676a99601f86) by @Zhaocl1997 **ci** avoid backticks in advisory affected summary
- [`c1ca941`](https://github.com/walnut-admin/walnut-admin/commit/c1ca941586937ed055ea62672c9ed463bc68edfb) by @Zhaocl1997 **admin** seed roles count header and localize lock page copy
- [`57c853c`](https://github.com/walnut-admin/walnut-admin/commit/57c853cb6204ccedbbeadbd0a8e7ffdc1824ff70) by @Zhaocl1997 **admin** preserve session-end reason and heal first aes-key 40012
- [`ee441ca`](https://github.com/walnut-admin/walnut-admin/commit/ee441cac1e7e74650ff4c9b7fae4e492b83232cb) by @Zhaocl1997 **session-key** reconcile before 40125 heal across clients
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
- [`272ef62`](https://github.com/walnut-admin/walnut-admin/commit/272ef62a3be8f1d2067e12105344acf22c404463) by @Zhaocl1997 **deploy** keep in-app browser 5xx fail-closed
- [`42cf2c0`](https://github.com/walnut-admin/walnut-admin/commit/42cf2c0a68ef5db29008deadf904c3b04acbad5d) by @Zhaocl1997 **admin** self-heal stale device identity during bootstrap sign
- [`8e2da1e`](https://github.com/walnut-admin/walnut-admin/commit/8e2da1ed464631f6d4a6a3df8f9e8ec5a4a41523) by @Zhaocl1997 **admin** avoid assigning catch binding in bootstrap self-heal

## 0.3.0

### 新功能

- [`5067e9f`](https://github.com/walnut-admin/walnut-admin/commit/5067e9f54cdae3b5366306df0f8eac9fb15b2add) **admin** add shared fallback i18n helper
- [`6902054`](https://github.com/walnut-admin/walnut-admin/commit/69020546aafb315fae8abba28e51f75f278031fb) **admin** add auth policy management page
- [`f8bd500`](https://github.com/walnut-admin/walnut-admin/commit/f8bd5008033e18c8894b7cf69bca0e881950510c) **admin** add session management and MFA security controls
- [`e0ee9b9`](https://github.com/walnut-admin/walnut-admin/commit/e0ee9b90bbab18ec4d09a7ae4a46501fc2436bc9) **admin** add role mode switching and align self profile updates
- [`da024e4`](https://github.com/walnut-admin/walnut-admin/commit/da024e4c9b8f21a4f0700d21f49a5b5d19a1995d) **admin** gate privacy pages for read-only visitors
- [`f465f00`](https://github.com/walnut-admin/walnut-admin/commit/f465f005b5ed455e82cd761ba34b8acf5c6abd17) **admin** add WebAuthn credential and session device management
- [`65936b1`](https://github.com/walnut-admin/walnut-admin/commit/65936b1dae36fce127ccef469e66e46b3cbd541e) **admin** confirm QR login tickets from desktop deep links
- [`5f83ad9`](https://github.com/walnut-admin/walnut-admin/commit/5f83ad97ff4bdb997b2f89adc4d57310b99d6d5c) **server** add client policy channels and unified auth capabilities
- [`f869c41`](https://github.com/walnut-admin/walnut-admin/commit/f869c41ed93db10e0e361378e2a71aff264e4ba9) **admin** drive login by capabilities and add app self-service
- [`c6dc774`](https://github.com/walnut-admin/walnut-admin/commit/c6dc774fe65e8f764f5b1bdf07b157eee562a185) **server** require standard CAP for desktop and mobile app
- [`fe9e4d6`](https://github.com/walnut-admin/walnut-admin/commit/fe9e4d6399df12c545a8e15cf7a788c64b950d6c) **server** unify OPAQUE login and hard cut legacy app passwords
- [`e08a1a6`](https://github.com/walnut-admin/walnut-admin/commit/e08a1a6a8e0778663e7745ace8e854bb1c9cac99) **client** add shared OPAQUE and password strength primitives
- [`37e7076`](https://github.com/walnut-admin/walnut-admin/commit/37e707645caf7853820ce1624ecaa363252e9070) **admin** use unified OPAQUE and add self-service password flows
- [`e3801ff`](https://github.com/walnut-admin/walnut-admin/commit/e3801ff0059db4dd285329d21fa0d21451fa5380) **admin** add policy center management UI
- [`e5b07e7`](https://github.com/walnut-admin/walnut-admin/commit/e5b07e7accc03ab5d77125ea81e1d38ecc3be127) **miniapp** implement WXWebAssembly CAP and OPAQUE auth
- [`c3aca83`](https://github.com/walnut-admin/walnut-admin/commit/c3aca83ccdc7201e006ccb513bb1b2e38ebf3930) **server** add multi-instance shared state and observability
- [`d21f5a2`](https://github.com/walnut-admin/walnut-admin/commit/d21f5a28b6f8270b12a96f4225b2c06cccf8eeb3) **admin** add TOTP backup code regeneration UI
- [`c72cabf`](https://github.com/walnut-admin/walnut-admin/commit/c72cabf1024d571b69755350197a47364b3fc0c6) **admin** add app self-service profile, MFA toggle, and OAuth linkage
- [`c322b94`](https://github.com/walnut-admin/walnut-admin/commit/c322b94f53ad5d01a410c923ee173ec7f29c996a) **admin** add desktop loopback probe and diagnostics view
- [`fea45ad`](https://github.com/walnut-admin/walnut-admin/commit/fea45ad7377d6af3f7dddca3b5fa5503d029ff58) **deploy** harden monitoring alerts, worker heartbeat, and nginx SSE routing
- [`5638868`](https://github.com/walnut-admin/walnut-admin/commit/56388689b49daea3618608042685af755c91b3d1) **mobile-app** add profile UI and harden MFA transport and storage
- [`fccd148`](https://github.com/walnut-admin/walnut-admin/commit/fccd148507be5276680f913802c4002c9f756041) **tooling** add Demo-Prod data plane and deterministic demo dataset
- [`69f497f`](https://github.com/walnut-admin/walnut-admin/commit/69f497fe292d439a0893168b036a69e2ce8765f0) **sign-sdk** add multi-end request signing SDK and pilot integrations
- [`4dda3c3`](https://github.com/walnut-admin/walnut-admin/commit/4dda3c3135ccac8ef98077940a9e02776dd1cfb7) **sign-sdk** merge multi-end request signing SDK pilot
- [`491b553`](https://github.com/walnut-admin/walnut-admin/commit/491b55340d40650b37e11f53a84010df31a281ce) **request** add shared business request layer and wire admin http pipeline
- [`1f7a6f3`](https://github.com/walnut-admin/walnut-admin/commit/1f7a6f3ac78f313d2b006f135051281a58e89190) **crypto-sdk** add stateless crypto SDK and wire admin crypto
- [`2b2c365`](https://github.com/walnut-admin/walnut-admin/commit/2b2c3652cddd1058d0e474609a55f9a4f975ca5c) **mobile-app** use shared request layer via fetch adapter
- [`b0c0986`](https://github.com/walnut-admin/walnut-admin/commit/b0c09861674d10a5138a1e1e4109494004f66054) **miniapp** 接入 @walnut/request 业务请求层
- [`fc76ad6`](https://github.com/walnut-admin/walnut-admin/commit/fc76ad62877b67019f11cadd0cb706904fef5bf3) **auth-sdk** add auth session SDK and wire admin session port
- [`c163105`](https://github.com/walnut-admin/walnut-admin/commit/c163105aa9825a7009ef0e72865afa7ec9278118) **storage-sdk** add encrypted storage SDK and Web vault migration
- [`b4bb4ed`](https://github.com/walnut-admin/walnut-admin/commit/b4bb4edcf9f0034fd3a86846d4cdc33384262761) **auth-sdk** wire miniapp and mobile session ports
- [`a030fd4`](https://github.com/walnut-admin/walnut-admin/commit/a030fd4dcbc0d3cea6aa71a230ed9dbe20628e6f) **mobile-app** add local fingerprint app lock
- [`b446998`](https://github.com/walnut-admin/walnut-admin/commit/b4469989bd5b8f9d50a699032c794ea0b63659b2) **admin** add non-extractable Web device RSA keypair path
- [`1d90e75`](https://github.com/walnut-admin/walnut-admin/commit/1d90e755941e6c10e7589cb142d07615c2a08176) **storage-sdk** adapt miniapp v2 migration and mobile Keystore AAD
- [`ec1c561`](https://github.com/walnut-admin/walnut-admin/commit/ec1c561e6bfa30bc4ea629e845c6c3bfbb67c855) **tooling** unify four SDK tsdown bundles and bundle verification
- [`f276dbf`](https://github.com/walnut-admin/walnut-admin/commit/f276dbf4b06d523cf1379266ddc1a3646c4104c0) **request** add four-end error-code decision matrix
- [`356ed89`](https://github.com/walnut-admin/walnut-admin/commit/356ed89a6df5a55e6c5c820d823475a657e9da9f) **server** unify per-session sessionExportKey across login methods and clients
- [`f5f0fd1`](https://github.com/walnut-admin/walnut-admin/commit/f5f0fd1d05ea6ad4b0d2a370c4032f53fe924c0d) **crypto-sdk** add RsaProvider and node-rsa pure-JS fallback
- [`52d2c34`](https://github.com/walnut-admin/walnut-admin/commit/52d2c34fa5775c31540fa1f5cdc615d18f9dd5e0) **mobile-app** add device RSA PoP handshake and browser-style signing
- [`544fd98`](https://github.com/walnut-admin/walnut-admin/commit/544fd9858042e70b3b80be67211943e90a9232f7) **miniapp** native RSA PoP handshake and browser-only signing
- [`82e39a0`](https://github.com/walnut-admin/walnut-admin/commit/82e39a018b2ab4746ec24a3ee16131bee97198c0) **sign-sdk** add sign v2 protocol across four ends and guard
- [`435ba90`](https://github.com/walnut-admin/walnut-admin/commit/435ba90d40a98e4b885684602d75c4fab9ed68d0) **server** require old-key proof for sign rotation and add secure reset (R2-B)
- [`9e3b0ee`](https://github.com/walnut-admin/walnut-admin/commit/9e3b0eeeb0d5b4ff3c921ff3e1158fc445fb97de) **server** high-value response signing (X-Response-Sign) with fail-closed client verify
- [`1f06018`](https://github.com/walnut-admin/walnut-admin/commit/1f06018bbbb3ac33634454bf6a580f1d69faf147) **sign-sdk** add sign v2 protocol across four ends and guard
- [`8a04d70`](https://github.com/walnut-admin/walnut-admin/commit/8a04d70cf94779c32c73911f78888aae7e09fedd) **server** one-time sensitive step-up tickets replace device grant

### 修复

- [`11bc1ae`](https://github.com/walnut-admin/walnut-admin/commit/11bc1ae248636df7cfcb70bda28187e762744277) **admin** rebuild dynamic routes and bound auth request retries
- [`160343e`](https://github.com/walnut-admin/walnut-admin/commit/160343e0a4ceb1bae514823a9916cddf96e054bd) **admin** refresh policy center catalog filter rows
- [`3cac8bb`](https://github.com/walnut-admin/walnut-admin/commit/3cac8bb4480b4f5815383d005c20f475cfe6a669) **admin** force websocket transport for multi-instance sockets
- [`4a904ec`](https://github.com/walnut-admin/walnut-admin/commit/4a904ec52cbdbd27ab2eadc342271fa55ff79955) **pnpm** override vulnerable semver transitives
- [`33b1849`](https://github.com/walnut-admin/walnut-admin/commit/33b18497c6d643cb20fc46f81a042553bca97cab) **admin** send socket auth via connect payload and improve diagnostics
- [`3af3767`](https://github.com/walnut-admin/walnut-admin/commit/3af376701e0c0471439d5cd59f046f6fb25db089) **admin** harden MFA trusted UX, identity, and self-service flows
- [`5740373`](https://github.com/walnut-admin/walnut-admin/commit/5740373cfefcfbf67c989e98a1053caaced7f78b) **admin** harden desktop login flow and loopback diagnostics
- [`1c66e2a`](https://github.com/walnut-admin/walnut-admin/commit/1c66e2aa15fc2f850cde5fb04708c53f62c51777) **server** fail closed auth policy, MFA and OTP capability decisions
- [`f7dc2a2`](https://github.com/walnut-admin/walnut-admin/commit/f7dc2a2a8d8f21a122b7ecaab126f75369c00cfb) **pnpm** dedupe lockfile and roll back unocss 66.14.0
- [`db63f9b`](https://github.com/walnut-admin/walnut-admin/commit/db63f9b4314a4cce4287b9ce37fcf58df70057b1) **pnpm** roll back nestjs-i18n to 10.6.0 after startup DI break
- [`4e67b29`](https://github.com/walnut-admin/walnut-admin/commit/4e67b29fed3bbc6a5ca0d8509c62ae6dbb0218f2) **admin** make force-quit signout local and single-flight
- [`178f700`](https://github.com/walnut-admin/walnut-admin/commit/178f700844415082a091631a3d3fc35e1b7ebcba) **admin** fail closed on response decryption errors
- [`9bef81e`](https://github.com/walnut-admin/walnut-admin/commit/9bef81e9a9b4b1a01b675ecbb22d30660f1edc72) **admin** avoid sign-material self-wait on signed requests
- [`43f51f6`](https://github.com/walnut-admin/walnut-admin/commit/43f51f67f831692d3044da02464471010a72d6d3) **admin** keep session on client-not-allowed capability denial
- [`534e4b7`](https://github.com/walnut-admin/walnut-admin/commit/534e4b7c8a35e65ebec9b9da7b42aaf18262511f) **admin** break auth-client import cycle on session hot paths
- [`8de04de`](https://github.com/walnut-admin/walnut-admin/commit/8de04de2d4cd8830b0f8d7a1c8ba5cc2ac784d2e) **sign-sdk** align wire body/query signing across clients
- [`b0e5f9d`](https://github.com/walnut-admin/walnut-admin/commit/b0e5f9df4a4217aa589081ef15cabc6f06660014) **mobile-app** stop wiping secure store on AAD failure
- [`479026e`](https://github.com/walnut-admin/walnut-admin/commit/479026ec125397e79070ece33e48c2e39a49c634) **admin** drop legacy device RSA migration and document four-end coverage
- [`ae9afaf`](https://github.com/walnut-admin/walnut-admin/commit/ae9afaf0621975cda23ad2a73e5c5e7b85fadd80) **admin** dedupe cross-tab refresh and wire abort timeout
- [`2400137`](https://github.com/walnut-admin/walnut-admin/commit/2400137df2dc555c4cb055b5ceff164673cebf69) **server** require proof of possession for signing key registration
- [`79bfafa`](https://github.com/walnut-admin/walnut-admin/commit/79bfafa9e2344c115c5c663690399b7395c80486) **admin** drop retired sensitive retry flag and update round7 warning ledger

### 重构

- [`e8e8d3a`](https://github.com/walnut-admin/walnut-admin/commit/e8e8d3a3edacd8d64d51d4b6921b5441d4da0676) **contract** remove deprecated app-password login channel
- [`858c86c`](https://github.com/walnut-admin/walnut-admin/commit/858c86c569938bf9317888e0c031e7af1ef63ae9) **server** enforce strict opaque-v1 password identity
- [`228e097`](https://github.com/walnut-admin/walnut-admin/commit/228e0978555ea3469dc43310e4995e762286644f) **sign-sdk** move signing SDK into platform-any/sdk group container
- [`af240b4`](https://github.com/walnut-admin/walnut-admin/commit/af240b4d1f4d4157ff0ffb91c7f1bae4988ecb6c) **storage-sdk** 移出 Web adapter 与旧主密钥迁移到 client
- [`5d16f00`](https://github.com/walnut-admin/walnut-admin/commit/5d16f00f624c8d17b5b0116d1654d15a6840cee6) **auth-sdk** move refresh retry and failure policy to request
- [`82c4c38`](https://github.com/walnut-admin/walnut-admin/commit/82c4c38f6d98fe7fc10e1fbf097e09d691b69d65) **auth** name per-session key sessionDataKey
- [`c9bbdb3`](https://github.com/walnut-admin/walnut-admin/commit/c9bbdb390f2d4237c9c797f9b0693e95180023a2) **auth** remove OPAQUE exportKey special path; unify sessionDataKey
- [`48e50c4`](https://github.com/walnut-admin/walnut-admin/commit/48e50c474e462984d244282e3aa51b603da7d76d) **server** source exportKey client-side and stop server-issued sessionDataKey
- [`ee8ceb6`](https://github.com/walnut-admin/walnut-admin/commit/ee8ceb6280c4144a8d6662323cc0788ea11c4c05) **server** retire native signKey service and legacy interceptors

### 基建（CI / 构建 / 部署）

- [`953f247`](https://github.com/walnut-admin/walnut-admin/commit/953f2477ee2eb29aa1a9c0eb2f004b24c8252805) **deploy** wire Demo-Prod data sync and production auth preflight
- [`3e0941e`](https://github.com/walnut-admin/walnut-admin/commit/3e0941e5b9ffa09e708e7a40a445bea4315b5ccc) **tooling** upgrade GitHub Actions to node24 majors and osv-scanner v2.8.0

## 0.2.8

### 新功能

- [`cb50262`](https://github.com/walnut-admin/walnut-admin/commit/cb502625487aa0ee8e6878e00ccb957f82842ffa) by @Zhaocl1997 **deploy** add warm-registry-base workflow for pre-seeding base image layers

### 修复

- [`b2ce623`](https://github.com/walnut-admin/walnut-admin/commit/b2ce623bbe5f4c795509c523e3e796baa34e3fb8) by @Zhaocl1997 **deploy** include api migrations in backend image and serialize recreate

## 0.2.7

### 新功能

- [`061a436`](https://github.com/walnut-admin/walnut-admin/commit/061a4368086bb4e5c770c1c7e0c79238310cc27b) by @Zhaocl1997 **tooling** reconcile 升级三向对账并生成 auto-triage 规则内容
- [`a29ee78`](https://github.com/walnut-admin/walnut-admin/commit/a29ee7826e24f666fd7ef3f79d3c13e3bb52d8db) by @Zhaocl1997 **tooling** dedupe 卫生门禁进 prepush/CI/发版电池
- [`76645fd`](https://github.com/walnut-admin/walnut-admin/commit/76645fd9380f3f82e6621eb5fe093646ef6afcfc) by @Zhaocl1997 **tooling** 集成 osv-scanner 第二审计源（投影生成器 + CI weekly + SBOM）
- [`cd94ec4`](https://github.com/walnut-admin/walnut-admin/commit/cd94ec47d4174a508b0cad4aff05fb035aa35619) by @Zhaocl1997 **miniapp** weapp-vite 构建配置与类型/Lint/Knip 骨架
- [`88778f3`](https://github.com/walnut-admin/walnut-admin/commit/88778f3981366921726172cb254aaedbeec3af14) by @Zhaocl1997 **http** 上收 platform-any 并新增 ADR 0041（miniapp/admin 跨端复用）
- [`e85d1bc`](https://github.com/walnut-admin/walnut-admin/commit/e85d1bc6bc9535c170760ca313c0eb0e924170e0) by @Zhaocl1997 **utils** 下沉响应信封/语言包/过渡名，mobile-app 与小程序共用
- [`504fc3d`](https://github.com/walnut-admin/walnut-admin/commit/504fc3d13d8252e77adb048614fc11573c1ea4dc) by @Zhaocl1997 **miniapp** 页面动画/骨架屏/keep-alive 与动态菜单投影接入
- [`1c35f38`](https://github.com/walnut-admin/walnut-admin/commit/1c35f38e4eac831ca1b5ccc2830028b60a26ae45) by @Zhaocl1997 **admin** 40120 复用 40101 刷新路径
- [`ed77f74`](https://github.com/walnut-admin/walnut-admin/commit/ed77f74d72a098d4f9f737cdc652f3d269edc2f9) by @Zhaocl1997 **admin** 忘记密码与改密再认证 UI
- [`91bf73e`](https://github.com/walnut-admin/walnut-admin/commit/91bf73e53763572ddb1688c4028c708417a421cb) by @Zhaocl1997 **miniapp** OTP 登录页与 capabilities
- [`a509586`](https://github.com/walnut-admin/walnut-admin/commit/a509586c68f63fd36406780628ed2d332b3844c5) by @Zhaocl1997 **tooling** 登录标识审计与 canonical 迁移
- [`2e55108`](https://github.com/walnut-admin/walnut-admin/commit/2e5510896e0b5ecee59383f35bb1b8b47de69228) by @Zhaocl1997 **desktop** loopback 固定端口本地通道
- [`4d6b08a`](https://github.com/walnut-admin/walnut-admin/commit/4d6b08a748a27a00bb148c670a508c30a29b8405) by @Zhaocl1997 **admin** 扫码登录 UI 与确认页
- [`5d0ec67`](https://github.com/walnut-admin/walnut-admin/commit/5d0ec67121dabc641b7171d12ad5eb595bb25065) by @Zhaocl1997 **server** B4 app 密码与 reauth OTP
- [`b595763`](https://github.com/walnut-admin/walnut-admin/commit/b5957634e53f1835f740f26a91a0edabd29527d2) by @Zhaocl1997 **server** D0 device intent 端点
- [`ac31579`](https://github.com/walnut-admin/walnut-admin/commit/ac31579cfb9bc89c99df95b19e49adb2bc35d04d) by @Zhaocl1997 **mobile-app** 扫码确认与相机权限
- [`4bd5d4e`](https://github.com/walnut-admin/walnut-admin/commit/4bd5d4e212790baf4d8de1ccc7da5b9ff3dd0325) by @Zhaocl1997 **desktop** 原生确认与设备签名
- [`7d52b85`](https://github.com/walnut-admin/walnut-admin/commit/7d52b85306b9ac6bda0ad59e21241112b4672963) by @Zhaocl1997 **admin** 桌面深链一键登录
- [`042d4a4`](https://github.com/walnut-admin/walnut-admin/commit/042d4a47b3f47809d8b332c06e087c7b31fb6388) by @Zhaocl1997 **server** R3-B1 跨实例事件总线
- [`7eef522`](https://github.com/walnut-admin/walnut-admin/commit/7eef522d7c206815d128ca7b18d6ccb971b469df) by @Zhaocl1997 **mobile-app** Android Keystore 安全存储
- [`08e2f81`](https://github.com/walnut-admin/walnut-admin/commit/08e2f81b8893629dc8dd398f331981965ce2d88f) by @Zhaocl1997 **server** K7c admin native 与移除 admin-mobile
- [`a5a34c3`](https://github.com/walnut-admin/walnut-admin/commit/a5a34c3f8d42f906b460630478894f077cf3ed76) by @Zhaocl1997 **tooling** 禁止脚本调用 npx/npm
- [`dd2bfd5`](https://github.com/walnut-admin/walnut-admin/commit/dd2bfd53a113e9243a4bab9af7bc77a188d7badb) by @Zhaocl1997 **tooling** 依赖安全例外登记迁至 dependency-exceptions.yaml（单一真源 + 投影/门禁改造）

### 修复

- [`cdf1cb3`](https://github.com/walnut-admin/walnut-admin/commit/cdf1cb39a12425c5935222bf5dbb56a0415c3358) by @Zhaocl1997 **pnpm** audit 登记键迁移 audit.ignore 并启用 ignorePrune
- [`b29efe3`](https://github.com/walnut-admin/walnut-admin/commit/b29efe350d93e7ace485b68857cfb78b19fb83df) by @Zhaocl1997 **pnpm** dedupe 合并 esbuild 重复副本（GHSA-g7r4 命中消失）
- [`ac3d817`](https://github.com/walnut-admin/walnut-admin/commit/ac3d817d149cbfcfb685eb642473d541ca73e83c) by @Zhaocl1997 **miniapp** 替换 miniprogram-automator 为 @weapp-vite 实现，移除 jimp 远古链
- [`4e6e6ea`](https://github.com/walnut-admin/walnut-admin/commit/4e6e6ead8cdc21a08f4be91b5fdfb5a79127c78c) by @Zhaocl1997 **server** OAuth 结果页静态化并移除 hbs 视图引擎（GHSA-7f5c 欠账清零）
- [`0c64572`](https://github.com/walnut-admin/walnut-admin/commit/0c64572ce69a7d42bb187c3b0addddb445e7a413) by @Zhaocl1997 **deploy** 只拉应用镜像，基础镜像不随每次部署重拉
- [`39e677d`](https://github.com/walnut-admin/walnut-admin/commit/39e677db909de4ca3993245cbc3b71d7cee93757) by @Zhaocl1997 **deploy** 每次部署强制重建 worker，重置历史 RestartCount
- [`5f76038`](https://github.com/walnut-admin/walnut-admin/commit/5f76038e3eb2eb3289e6b9fd90c4cbc400746333) by @Zhaocl1997 **deploy** 部署时强制重建全部应用容器
- [`01d921f`](https://github.com/walnut-admin/walnut-admin/commit/01d921f99bfd4d11e9b9a304668843b73fd87fad) by @Zhaocl1997 **client** 终态 auth 错误码统一登出
- [`b349459`](https://github.com/walnut-admin/walnut-admin/commit/b349459170de9d1b7b24b5f9a60e867f03b3fda7) by @Zhaocl1997 **admin** 40121/40122 走服务端登出
- [`b530b45`](https://github.com/walnut-admin/walnut-admin/commit/b530b45ce6ba6b20d3c4e5872792b70739020658) by @Zhaocl1997 **server** 真实端 clientType/OAuth/device header/CSRF
- [`d2684ba`](https://github.com/walnut-admin/walnut-admin/commit/d2684ba4db78183219dec7093baca25b7c106856) by @Zhaocl1997 **admin** 恢复登录态与 MFA reauth/40109 自愈
- [`3b9b496`](https://github.com/walnut-admin/walnut-admin/commit/3b9b496841224568302ec2be91f7d6ef76c89146) by @Zhaocl1997 **pnpm** 统一 sharp 0.35.6 并钉 undici 6.29.2
- [`65ea525`](https://github.com/walnut-admin/walnut-admin/commit/65ea5254de1582a6f2e673835a48b501a74ca2ee) by @Zhaocl1997 **tooling** 补齐 Renovate 护栏（gradle-wrapper 与 node-version）
- [`db6eab3`](https://github.com/walnut-admin/walnut-admin/commit/db6eab37337c5ec8dbccdf2afafb68b05b7149ba) by @Zhaocl1997 **server** 迁移 prom-client 至 @prometheus-io/client（官方续作，清 deprecated）
- [`4ed8e26`](https://github.com/walnut-admin/walnut-admin/commit/4ed8e26b87761ff3fe99568c04b20057013216f5) by @Zhaocl1997 **admin** 自托管 DM Mono 字体，移除构建期 Google Fonts 拉取（修复 E2E prepare 网络超时）
- [`cf9acc4`](https://github.com/walnut-admin/walnut-admin/commit/cf9acc48a0b5a3c7711746ef64aba5129ed56097) by @Zhaocl1997 **admin** 角色切换前断开本页 socket，避免自切换触发 FORCE_QUIT 登出
- [`cb5703d`](https://github.com/walnut-admin/walnut-admin/commit/cb5703d2cdfd99a3968b63477c2688f6ef93efee) by @Zhaocl1997 **docker** split backend image layers and bound registry pushes

### 重构

- [`a53ba7a`](https://github.com/walnut-admin/walnut-admin/commit/a53ba7a46913072197f0613ebab8d881f395a552) by @Zhaocl1997 **server** K6 删除旧开关与第二套判定

### 基建（CI / 构建 / 部署）

- [`5522e54`](https://github.com/walnut-admin/walnut-admin/commit/5522e547acc2e6f4a912a3b936049dce37b7a816) by @Zhaocl1997 **tooling** 引入 Renovate 配置（overrides 冻结 + 周期维护 + 漏洞 PR 插队）
- [`6e96822`](https://github.com/walnut-admin/walnut-admin/commit/6e96822d4f54e53977331d7287da0aee39cf1b5e) by @Zhaocl1997 **tooling** 清单过期门禁
- [`d25cd5a`](https://github.com/walnut-admin/walnut-admin/commit/d25cd5aa0856b931797a870c5ea9e681e3bd5c77) by @Zhaocl1997 **tooling** Renovate 护栏（typescript 冻结 / gradle 关闭 / node+postgres major 关闭 / actions major 分组）

## 0.2.6

### 修复

- [`7e30cc9`](https://github.com/walnut-admin/walnut-admin/commit/7e30cc91de454c4848f84b4a7485ac950c753fc1) **deploy** migration 守卫改用 typeorm 1.x 的 cli.js

## 0.2.5

### 修复

- [`ce1ab50`](https://github.com/walnut-admin/walnut-admin/commit/ce1ab502252b65d092dc69c6d595aa876f2dfaed) by @Zhaocl1997 **deploy** migration 守卫分别报缺并补编程式兜底（v0.2.4 教训）
- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

### 基建（CI / 构建 / 部署）

- [`1db23da`](https://github.com/walnut-admin/walnut-admin/commit/1db23dafbe1e303f0ec9f7779c732e2555170c7c) by @Zhaocl1997 **tooling** 新增服务器诊断 workflow（发版排障第一现场采集）

## 0.2.4

### 修复

- [`c442453`](https://github.com/walnut-admin/walnut-admin/commit/c442453ec25f6b5ee96b33aeca5e1f6a4768160b) by @Zhaocl1997 **deploy** 部署流程补 migration:run——全新数据卷首部署自愈（v0.2.x 三连失败根因）

## 0.2.3

### 修复

- [`afddd6a`](https://github.com/walnut-admin/walnut-admin/commit/afddd6a97fbde2625dd9816d01b41912df2fde72) by @Zhaocl1997 **deploy** 数据库角色同步改为幂等 ensure（不存在则 CREATE，全新卷首次部署自愈）

## 0.2.2

### 修复

- [`0400119`](https://github.com/walnut-admin/walnut-admin/commit/040011993062f34c5b2b1de52ab748c1cd06a6c1) by @Zhaocl1997 **deploy** 部署前同步数据库角色口令与 compose 文件（worktree 事故修复）

## 0.2.1

### 基建（CI / 构建 / 部署）

- [`94e4a5b`](https://github.com/walnut-admin/walnut-admin/commit/94e4a5b41b35759448012eb36ac1f406a3e02fa3) by @Zhaocl1997 **tooling** release notes 转义 @ 提及，避免 Contributors 面板误关联陌生用户

## 0.2.0

### 新功能

- [`62b5da8`](https://github.com/walnut-admin/walnut-admin/commit/62b5da89dd181885cc5e2c12887b163ca5797810) by @Zhaocl1997 **server** B5 迁移 menu/role 到 TypeORM（meta 拍平组装 + junction + defaultRole 订正脚本）
- [`7497999`](https://github.com/walnut-admin/walnut-admin/commit/749799933a428f59772e25bc4bc3253713b0f35c) by @Zhaocl1997 **server** B9 回收站 PG 化收官——恢复注册表装配，Mongo 数据访问全量下线
- [`2c27e63`](https://github.com/walnut-admin/walnut-admin/commit/2c27e6321115e3055921c4ac6cb186d36f026348) by @Zhaocl1997 **tooling** Phase 4 数据闭环——ETL/seed:pg/export:pg/对账三重校验
- [`a4c0105`](https://github.com/walnut-admin/walnut-admin/commit/a4c0105caddfc5b026b3f0e4069e0e71f3f54dbc) by @Zhaocl1997 **server** Phase 5a 摘除 MongoDB——单引擎事务/依赖/env/compose 全量清理
- [`24374b1`](https://github.com/walnut-admin/walnut-admin/commit/24374b15b015aa4f2be559f2ac47e87f54d4207d) by @Zhaocl1997 **admin** 前端适配 UUID 主键——_id 全量换 id（类型镜像/表格键/请求载荷）
- [`4b4b47f`](https://github.com/walnut-admin/walnut-admin/commit/4b4b47fd40a667aa8586dcb2427043b0b4fc07d3) by @Zhaocl1997 **server** OpenAPI codegen 第一期——swagger 导出 + api-types 生成包 + menu 全链
- [`f638e43`](https://github.com/walnut-admin/walnut-admin/commit/f638e43ef307ccc1900390d15f44100aaeb943c8) by @Zhaocl1997 **admin** OpenAPI codegen 二期——全模块替换 IModels，手工镜像退役
- [`8f5ce31`](https://github.com/walnut-admin/walnut-admin/commit/8f5ce31afc45a71ada8303feec38adda498fa5bf) by @Zhaocl1997 **server** OpenAPI codegen 收尾——swagger 全文档化，IResponseData 退役
- [`c9b7694`](https://github.com/walnut-admin/walnut-admin/commit/c9b76942b97ac2406c5cde56d4ca9047c7477921) by @Zhaocl1997 **server** 数据权限一期——应用层 scope 注入 + 实体注册表 fail-closed + 角色档位
- [`f90bcd5`](https://github.com/walnut-admin/walnut-admin/commit/f90bcd51a35f2390a13ce5c34ff3ad895008ca18) by @Zhaocl1997 **server** 数据权限二期批 2——demo 部门归属 + 六档角色表单 + M1-M10 测试矩阵
- [`38edbdb`](https://github.com/walnut-admin/walnut-admin/commit/38edbdbd1e8af0727964e67a6e81fb4237ea7702) by @Zhaocl1997 **admin** 角色表单六档选项消费契约常量
- [`a7ec92d`](https://github.com/walnut-admin/walnut-admin/commit/a7ec92d8aec9114ccf9fb5a96bbe6bcf96931009) by @Zhaocl1997 **admin** 角色表单 CUSTOM 非叶子确认框 + CRUD 通用提交前钩子
- [`1dc0a3d`](https://github.com/walnut-admin/walnut-admin/commit/1dc0a3d655696d64ec9e9eacdb49643988aa74cf) by @Zhaocl1997 **server** libs 解耦批 4——list/crud/scope-resolver/token 抽入 libs
- [`c4a3c28`](https://github.com/walnut-admin/walnut-admin/commit/c4a3c28a28b39ef781c92d2ba75df584a7c8354d) by @Zhaocl1997 **server** libs 解耦批 10——worker/cli 组合入口 + ADR 0022 文档收尾（收官）
- [`e1c75d9`](https://github.com/walnut-admin/walnut-admin/commit/e1c75d9fac619889e9280b624d81689d54e6be94) by @Zhaocl1997 **server** libs 解耦 V1——lib 八层方向门禁落地 + 运行态/文档卫生收尾
- [`76e338a`](https://github.com/walnut-admin/walnut-admin/commit/76e338afdfdbc85e63acd8436328821c1d716e47) by @Zhaocl1997 **server** W2——任务正确性 + 健康探针 + 终审遗留收口（三切面终审修复）
- [`6f93a49`](https://github.com/walnut-admin/walnut-admin/commit/6f93a49d2f86b5573d03d6f9907c6c2c59d2219a) by @Zhaocl1997 **server** W3+W4——分层守卫补盲 + 命名卫生 + CI openapi 门禁
- [`d654102`](https://github.com/walnut-admin/walnut-admin/commit/d65410238aee758f8562f3919888b1f3db9754b6) by @Zhaocl1997 **contract** U1——契约上收批（六模块 + entries 门禁 + 双端接线）
- [`5b05134`](https://github.com/walnut-admin/walnut-admin/commit/5b051346a1b0cd3d5eeba8469be1ee0b42e7bd9c) by @Zhaocl1997 **utils** U3——server 消费 @walnut/utils，签名原文与路径序列化真上收
- [`3e407fa`](https://github.com/walnut-admin/walnut-admin/commit/3e407fa24690b67515e65ad678652bf5da43bbe1) by @Zhaocl1997 **tooling** openapi job 补建 @walnut/utils——U3 上收后 export 运行时需其 dist
- [`c737133`](https://github.com/walnut-admin/walnut-admin/commit/c73713395c6ec9744e93650e17c094f073ca06a6) by @Zhaocl1997 **admin** monitor 心跳改 fetch keepalive 并携带 Authorization
- [`c8d7259`](https://github.com/walnut-admin/walnut-admin/commit/c8d725917b380c088127215a71aa688e72999bca) by @Zhaocl1997 **tooling** 门禁可信化——补 frontend 边界、knip 共享包可见性、madge 进 prepush、lib 脚手架
- [`fdf7392`](https://github.com/walnut-admin/walnut-admin/commit/fdf7392f08e59f06efe8e3bf8b53ab57c9806492) by @Zhaocl1997 **deploy** worker 接入生产编排与 CI 冒烟
- [`c7dcdaf`](https://github.com/walnut-admin/walnut-admin/commit/c7dcdaf1843e39598e1a94129646186787f3a076) by @Zhaocl1997 **contract** list 入参换显式 filters wire，排序补主键兜底
- [`07dacfd`](https://github.com/walnut-admin/walnut-admin/commit/07dacfd6e4fd4f0fe5ea90c195f2e9df4ddc7612) by @Zhaocl1997 **contract** filters wire 的联动收尾（缓存列/装饰器/locale/deleted/前端表格）
- [`75a308f`](https://github.com/walnut-admin/walnut-admin/commit/75a308f65d0d2861b919921abbd64f9f52491777) by @Zhaocl1997 **tooling** seed 真源重建为 PG 行形态，退役 938 行映射层（D5）
- [`e90cb37`](https://github.com/walnut-admin/walnut-admin/commit/e90cb37f27d2716719f5e4c53d5a17feb60ae09d) by @Zhaocl1997 **server** B5 收尾——设备 id 形态约束、心跳归属修正、90 天留存、deviceName 摘除
- [`30698eb`](https://github.com/walnut-admin/walnut-admin/commit/30698ebf30c6c48eb27dd5c49a8c6f11163eb70c) by @Zhaocl1997 **tooling** 新增 pnpm ci:local——把 CI 的构建类步骤搬进本地
- [`7e8f438`](https://github.com/walnut-admin/walnut-admin/commit/7e8f438fffb5a344ad4bb7c95b199af2e953dfbb) by @Zhaocl1997 **tooling** 抽出 admin 构建配置层为共享包 @walnut/vite-config
- [`e1c4f3f`](https://github.com/walnut-admin/walnut-admin/commit/e1c4f3f0658bc6fd1c67b619878111393fb63992) by @Zhaocl1997 **tooling** 根脚本收束为 walnut 入口
- [`5c2e2b8`](https://github.com/walnut-admin/walnut-admin/commit/5c2e2b8988ffc12ff90a0c1cc73668c7d52cd8d3) by @Zhaocl1997 **e2e** 测试库封板机制——快照恢复 + 封板清单
- [`a6a1e4c`](https://github.com/walnut-admin/walnut-admin/commit/a6a1e4c1f7fba73477a307d192fd35a0cc9c9dac) by @Zhaocl1997 **admin** CAP WASM 自托管到 public/vendor/cap，移除 jsDelivr 依赖
- [`836936a`](https://github.com/walnut-admin/walnut-admin/commit/836936aa91926c2bc80f066b13a684bacdd2103b) by @Zhaocl1997 **e2e** 数据栈 up/down/status 命令与 .e2e 清理（P2-5）
- [`1228e0d`](https://github.com/walnut-admin/walnut-admin/commit/1228e0de518c5bc5da3a8345de94bce4ccf3373a) by @Zhaocl1997 **e2e** Redis 设备键对账与孤儿清理（P2-2）
- [`cd94a81`](https://github.com/walnut-admin/walnut-admin/commit/cd94a8101c2bbe01297b057306e342a197a74ec1) by @Zhaocl1997 **admin** 登录/侧边栏/MFA 加 data-testid 稳定选择器
- [`6dc1cd8`](https://github.com/walnut-admin/walnut-admin/commit/6dc1cd8a8f56ddfa33a8f2c7543cd98a93e1047c) by @Zhaocl1997 **e2e** stack-per-profile——profile 真源、IP 段偏移、锁嵌套与栈命令感知
- [`01623c7`](https://github.com/walnut-admin/walnut-admin/commit/01623c7e1fa589a6288ad5c13a19186feed5ecc0) by @Zhaocl1997 **admin** 扩面页面补 data-testid 稳定选择器
- [`ed659e7`](https://github.com/walnut-admin/walnut-admin/commit/ed659e70977216a463709f68b22a3ac0d1221de5) by @Zhaocl1997 **admin** 40119 二次验证接线 VerifyAuth——拦截、验证与自动重试
- [`2fe256e`](https://github.com/walnut-admin/walnut-admin/commit/2fe256e4e79ccf28a7e24718d51ad75b15f71a13) by @Zhaocl1997 **e2e** pages/journey 两 profile 与 CI matrix 扩至 5 job
- [`befd06f`](https://github.com/walnut-admin/walnut-admin/commit/befd06f5aa65a6529ac999ca2f0eb8d5982efda0) by @Zhaocl1997 **server** DecryptRequest 修正并接通请求加密信封
- [`a7ba96f`](https://github.com/walnut-admin/walnut-admin/commit/a7ba96f4213afca07d6fa0fa61091ef76ab41038) by @Zhaocl1997 **server** 锁屏密码计次退避与登录口令兜底 verify 端点
- [`b5b9aed`](https://github.com/walnut-admin/walnut-admin/commit/b5b9aedbda0dc089e32d48fb01b0e15e77c29576) by @Zhaocl1997 **admin** 锁屏密码前端三段——设置表单、解锁三态与登录口令兜底
- [`aaf602e`](https://github.com/walnut-admin/walnut-admin/commit/aaf602e90304dd8840cd041b786fcfb334082706) by @Zhaocl1997 **e2e** 新增 e2e:default 入口；自愈标记按消费者隔离
- [`d089802`](https://github.com/walnut-admin/walnut-admin/commit/d089802478249a434e05a41a458bac4b811bc3fc) by @Zhaocl1997 **admin** dev 的 vite 启动前等待后端就绪，消除打开页面时的 502
- [`dd0ed33`](https://github.com/walnut-admin/walnut-admin/commit/dd0ed3340a8d9253fc6efe53a7a1b5b79c1942bc) by @Zhaocl1997 **tooling** 前端循环依赖门禁与首屏载荷预算门禁
- [`0d6e7fe`](https://github.com/walnut-admin/walnut-admin/commit/0d6e7fe13c183de99fd4290d73b0094d3e432b83) by @Zhaocl1997 **tooling** C12——解开 menu glob 真环与 demo 自环，eager glob 边纳入 cycles 判定
- [`959859f`](https://github.com/walnut-admin/walnut-admin/commit/959859f180dd6cb88879b2c9aa17d67ddb3cd29c) by @Zhaocl1997 **tooling** C13 首屏专项——懒包组 4→19、入口闭包 -40%，门禁三件套固化
- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）
- [`e3447f2`](https://github.com/walnut-admin/walnut-admin/commit/e3447f2f4c047543daca74dd0ffffc3463b4c9aa) by @Zhaocl1997 **admin** Sentry replay 本地化——@sentry/replay 直依赖去第三方 CDN
- [`0bdb6ce`](https://github.com/walnut-admin/walnut-admin/commit/0bdb6ce757fd8bad32547bc55e13b2c399ec89b2) by @Zhaocl1997 **server** ESM P2——dev/watch 链路实测通过 + P1 遗留清理（OPAQUE ready 竞态收口等）
- [`7532e4a`](https://github.com/walnut-admin/walnut-admin/commit/7532e4aab5b29beb142e867dc3e2a422d530d9cc) by @Zhaocl1997 **server** ESM P3——deploy staging 断言产品化 + WSL 真实部署实测 + ESM 迁移/seed 验证
- [`1f373f4`](https://github.com/walnut-admin/walnut-admin/commit/1f373f4a999dc794ccf9312ea0daaba303ab10d1) by @Zhaocl1997 **tooling** C11——Spectral/oasdiff 契约工具（contract:lint / contract:diff）
- [`5b5369e`](https://github.com/walnut-admin/walnut-admin/commit/5b5369ee221914ce86940d59b6aa7e3d5160c77a) by @Zhaocl1997 **tooling** parity 四件迁入 contract 命令族并接入 prepush / CI / 发版电池
- [`a326a86`](https://github.com/walnut-admin/walnut-admin/commit/a326a869fb08deb5bccd68ec6c420cd4f1aade08) by @Zhaocl1997 **contract** 路由占位语法统一为 {id}（parity 归一 + admin 消费面同步）
- [`22f3570`](https://github.com/walnut-admin/walnut-admin/commit/22f3570a4663b6be677f4b0e0cc86fea8818aaa2) by @Zhaocl1997 **utils** 收编 error-boundary / list-filters / nonce 三个平台无关纯函数
- [`27a957e`](https://github.com/walnut-admin/walnut-admin/commit/27a957e74edff082868e9bbd8aca478dcc4f07f8) by @Zhaocl1997 **hoc** 建立 @walnut/hoc 并迁入 WithValue
- [`f55a674`](https://github.com/walnut-admin/walnut-admin/commit/f55a6741a0bc9795b01781d8d87d8ffa2bf04cf5) by @Zhaocl1997 **hoc** 统一乐观壳异步组件接管旧 createAsyncComponent
- [`6faab53`](https://github.com/walnut-admin/walnut-admin/commit/6faab537a2db7bcdebd593d39b94306d7183e7af) by @Zhaocl1997 **ui** 建立 @walnut/ui 包并迁移 DatePicker/InputNumber/Switch
- [`44292fe`](https://github.com/walnut-admin/walnut-admin/commit/44292fe9374ac32b1196fb75e88ffabd76f1a8e3) by @Zhaocl1997 **ui** 迁移 TreeSelect 与 Dropdown 进 @walnut/ui
- [`f9d1aa2`](https://github.com/walnut-admin/walnut-admin/commit/f9d1aa29ef9b40ecf0e2b541da56b32a97537572) by @Zhaocl1997 **ui** 迁移 Select/Radio/Checkbox 值转换组件
- [`61a9868`](https://github.com/walnut-admin/walnut-admin/commit/61a986817f29d1053ad79bf81147e75f0f35a93a) by @Zhaocl1997 **ui** 补迁 DynamicTags 与 TimePicker 完成批次 1
- [`c073f3b`](https://github.com/walnut-admin/walnut-admin/commit/c073f3ba7614f2af6f5a5ea6fb9b25038fac61bc) by @Zhaocl1997 **tooling** prepush 接入 lint:ui-layers 并同步 CI/发版电池
- [`90240f2`](https://github.com/walnut-admin/walnut-admin/commit/90240f2cac79fdff1cf54af86765e938f279a1b8) by @Zhaocl1997 **ui** 新增权限座位并在 admin bootstrap 接入
- [`efe5291`](https://github.com/walnut-admin/walnut-admin/commit/efe529138f8ab0dab37b28923d1840aa6c07b705) by @Zhaocl1997 **ui** 迁入 Icon/Message/Title/Arrow/Input/ColorPicker/AbsImage/Button 到 base 并解耦宿主依赖
- [`b42ce0d`](https://github.com/walnut-admin/walnut-admin/commit/b42ce0ddb79843d53527b6866f542eaeb0bfd36f) by @Zhaocl1997 **ui-composite** 建包并把 5 个 composite 组件从 base 平移
- [`25576ec`](https://github.com/walnut-admin/walnut-admin/commit/25576ec472aac88c9faf4feb5d9d8f593fa1aca7) by @Zhaocl1997 **ui-motion** 建立 motion 子包与机械登记面
- [`1ae8932`](https://github.com/walnut-admin/walnut-admin/commit/1ae89323015464868f5b9b580640e208345b89f4) by @Zhaocl1997 **tooling** lint:ui-layers 增加 motion 禁 naive-ui 守卫
- [`859b24e`](https://github.com/walnut-admin/walnut-admin/commit/859b24eb0e10367831e24882ac98db56c3941f8b) by @Zhaocl1997 **ui-plugin** 建包并登记 optional peer 形态
- [`808232a`](https://github.com/walnut-admin/walnut-admin/commit/808232ad75cc3e65ef1fa603605012842fffdbff) by @Zhaocl1997 **ui** 新增消息座位并将 ApiSelect 改为 inject 消费
- [`e5e6289`](https://github.com/walnut-admin/walnut-admin/commit/e5e62896de55e43da8370d15b91313fe811fb598) by @Zhaocl1997 **ui** add accessibility seat and wire Scrollbar to it
- [`6f57279`](https://github.com/walnut-admin/walnut-admin/commit/6f572799bf278b9d316399126677ebce084caffd) by @Zhaocl1997 **client** 迁入暗色模式控制器与 OAuth 弹窗打开函数
- [`f20aa33`](https://github.com/walnut-admin/walnut-admin/commit/f20aa33915ae3d550d436547a1783da079df7694) by @Zhaocl1997 **tooling** M6 C2 platform-any 升 allow
- [`c964cc2`](https://github.com/walnut-admin/walnut-admin/commit/c964cc2ca1a9c33c5ffc9cb6f7973040920abb4d) by @Zhaocl1997 **tooling** M6 C3 kind-tooling / kind-generated 升 allow
- [`6a75e8f`](https://github.com/walnut-admin/walnut-admin/commit/6a75e8fa489a9c691749e9d97afc99fc9692c8a9) by @Zhaocl1997 **tooling** M6 C4 platform-web / platform-node 升 allow + kind-app deny
- [`3a56393`](https://github.com/walnut-admin/walnut-admin/commit/3a56393fb83b619c2e17ef08efda8394c085f0c0) by @Zhaocl1997 **tooling** M6 C5 kind-lib 升 allow 并清理冗余 deny
- [`6681c65`](https://github.com/walnut-admin/walnut-admin/commit/6681c6592ff7650e000c6a02f07403319aa00a60) by @Zhaocl1997 **client** BaseAPI 解绑宿主 axios 实例并下沉平台包
- [`5541612`](https://github.com/walnut-admin/walnut-admin/commit/5541612178a17b597d706361c127c62c420f7db9) by @Zhaocl1997 **ui-composite** 迁入 ApiSelect 并改消费面
- [`19b4870`](https://github.com/walnut-admin/walnut-admin/commit/19b4870269d0e568ff10ba790291ba8cc01539bd) by @Zhaocl1997 **ui-composite** 迁入 DemoCard 并改消费面
- [`08df712`](https://github.com/walnut-admin/walnut-admin/commit/08df712368d80102d3705c4e05470d2a971d3f37) by @Zhaocl1997 **ui-composite** 迁入 ButtonRetry 倒计时包装
- [`4e4c699`](https://github.com/walnut-admin/walnut-admin/commit/4e4c699c85c67ce10e66581e130126db7f96724b) by @Zhaocl1997 **ui-composite** 迁入 AppFullScreen
- [`d703ffb`](https://github.com/walnut-admin/walnut-admin/commit/d703ffb07013c850016e86e1afe84edc10bfef41) by @Zhaocl1997 **ui-composite** 迁入 AppNotAuthorized
- [`bdf2cb1`](https://github.com/walnut-admin/walnut-admin/commit/bdf2cb10eec8577659ca2b57bfa6461d056176c9) by @Zhaocl1997 **ui-composite** 迁入 DictLabel 并 generic 化字典展示
- [`227b949`](https://github.com/walnut-admin/walnut-admin/commit/227b9495b5f791986cf19504a6d4c8c4af212e0a) by @Zhaocl1997 **ui-composite** 迁入 Dict 并 generic 化字典字段
- [`5808f2e`](https://github.com/walnut-admin/walnut-admin/commit/5808f2ee5220a01c28981ed3a945d5588db3e603) by @Zhaocl1997 **ui-composite** 迁入 Modal 并改消费面
- [`17bbfd2`](https://github.com/walnut-admin/walnut-admin/commit/17bbfd22c5b87097be55be37292569cace917dbb) by @Zhaocl1997 **ui-composite** 迁入 Drawer 并移除 showInContent
- [`bf4d958`](https://github.com/walnut-admin/walnut-admin/commit/bf4d95856c87343935144b4de99472bca6c9075e) by @Zhaocl1997 **ui-composite** 迁入 Descriptions 并改消费面
- [`5c3fec3`](https://github.com/walnut-admin/walnut-admin/commit/5c3fec30ac2a1bfea2ae38d5568d7829bb0615f5) by @Zhaocl1997 **ui-composite** 迁入 CountryCallingSelect 并解耦 geo store
- [`772a83a`](https://github.com/walnut-admin/walnut-admin/commit/772a83ade7d5f22f6b7725e9c67204a87c28f59d) by @Zhaocl1997 **ui-plugin** 迁入 PhoneNumberInput 并登记 libphonenumber 可选 peer
- [`cb6b98b`](https://github.com/walnut-admin/walnut-admin/commit/cb6b98bcf36d2289f7cca818572bea186912232f) by @Zhaocl1997 **ui-composite** 迁入 AreaCascader 并改为 loader props
- [`9795ef2`](https://github.com/walnut-admin/walnut-admin/commit/9795ef2decdde02ea2333810da2f3c87f1a65144) by @Zhaocl1997 **ui** 新增主题与语言两个座位供 Vendor 封装解耦
- [`91616df`](https://github.com/walnut-admin/walnut-admin/commit/91616df03da73b2f35d2cfb47826a8016c9413e4) by @Zhaocl1997 **ui-plugin** 迁入 Mindmap 并登记 mind-elixir 可选 peer
- [`bd438a9`](https://github.com/walnut-admin/walnut-admin/commit/bd438a92fe490ba80ac1c12e11011f93187df283) by @Zhaocl1997 **ui-plugin** 迁入 CodeMirrorMerge 并登记 codemirror 可选 peer
- [`1dee800`](https://github.com/walnut-admin/walnut-admin/commit/1dee800bc21c796b51294a9eafc8be04715ca3ba) by @Zhaocl1997 **ui-plugin** 迁入 ECharts 并登记 echarts 可选 peer
- [`d3205b3`](https://github.com/walnut-admin/walnut-admin/commit/d3205b34c7492600e5e1c59033f53df9fc480a64) by @Zhaocl1997 **ui-plugin** 迁入 Tinymce 并登记 tinymce-vue 可选 peer
- [`850ccc7`](https://github.com/walnut-admin/walnut-admin/commit/850ccc738552ad287e524427bce2ebed2f08cae2) by @Zhaocl1997 **ui-plugin** 迁入 Cropper 并登记 cropperjs 可选 peer
- [`0290afe`](https://github.com/walnut-admin/walnut-admin/commit/0290afee90b2dc14ef3a22122b70badbbf602080) by @Zhaocl1997 **ui-plugin** 迁入 CodeMirror 并登记 vue-codemirror 可选 peer
- [`87d663b`](https://github.com/walnut-admin/walnut-admin/commit/87d663b1665ebc4eb2e8bd7020c8a81ef5381e8a) by @Zhaocl1997 **ui-plugin** 迁入 JSONEditor 并登记 json-editor-vue 可选 peer
- [`242a751`](https://github.com/walnut-admin/walnut-admin/commit/242a751825bc145d3795dde4cda3f0443c4f2b6f) by @Zhaocl1997 **ui-plugin** 迁入 LocationPicker 并把 baidu AK 与中心点 props 化
- [`657b24d`](https://github.com/walnut-admin/walnut-admin/commit/657b24d28f461c8a9348800eed6797e5e56e8c2d) by @Zhaocl1997 **ui-plugin** 迁入 OSSUpload 并用 stsProvider 修复入口副作用
- [`40caba9`](https://github.com/walnut-admin/walnut-admin/commit/40caba94b184dcaf7bd01fa1abbb8712930e9a7d) by @Zhaocl1997 **tooling** 机械核对 plugin optional peer 三处登记
- [`e576199`](https://github.com/walnut-admin/walnut-admin/commit/e576199c24f35bbe9b687231e45ee9fa1022db9e) by @Zhaocl1997 **ui-composite** Radio/Checkbox/Select 用 defineModel 接值语义 codec
- [`e5ad6a6`](https://github.com/walnut-admin/walnut-admin/commit/e5ad6a619e49c87d5f47602f94f6f918adbbe1f4) by @Zhaocl1997 **admin** RoleSelect 显式值语义 props 并转发 valueType
- [`90810d4`](https://github.com/walnut-admin/walnut-admin/commit/90810d4d1f553812fc2251ed742cca9e321f0ab0) by @Zhaocl1997 **tooling** lint:ui-layers 新增 naive 私有路径规则
- [`e636764`](https://github.com/walnut-admin/walnut-admin/commit/e636764c1a564e643306e651811f07993a527fd5) by @Zhaocl1997 **admin** IconPicker / WFormItem 接入 form-item 座位
- [`4f62eff`](https://github.com/walnut-admin/walnut-admin/commit/4f62effc3a48ede9327a6960478532539a963842) by @Zhaocl1997 **ui-composite** 补 test runner 与组件挂载冒烟测试
- [`bb8c745`](https://github.com/walnut-admin/walnut-admin/commit/bb8c74598da520e142b1815aaa2ea0a279f97faf) by @Zhaocl1997 **admin** Form 层引入 FieldCodec 绑定与默认值 encode
- [`672466a`](https://github.com/walnut-admin/walnut-admin/commit/672466a2bac5d09e813f3f8641cdfecff81543bc) by @Zhaocl1997 **admin** IconPicker 改为虚拟图标清单薄适配器
- [`dc09b18`](https://github.com/walnut-admin/walnut-admin/commit/dc09b184e5208ace63cefabf1078eefb1864f4c9) by @Zhaocl1997 **desktop** 建桌面壳应用骨架（electron-vite 三段构建跑通）
- [`b1a2fab`](https://github.com/walnut-admin/walnut-admin/commit/b1a2fabc1fa04202805a07811f545966d6a65857) by @Zhaocl1997 **desktop** P2 壳最小闭环与 loopback 接入
- [`407aa5e`](https://github.com/walnut-admin/walnut-admin/commit/407aa5e75b96695e1c278b0ce6e71cd4a6db653a) by @Zhaocl1997 **desktop** P3 NSIS 分发配置与 Fuses 烧制
- [`41ce01f`](https://github.com/walnut-admin/walnut-admin/commit/41ce01f8331709970aa96ec53867e47a8be9fd30) by @Zhaocl1997 **mobile-app** 建移动端骨架（Vue3+Capacitor，共享层经 fetch adapter 打通真实后端）
- [`cefe54f`](https://github.com/walnut-admin/walnut-admin/commit/cefe54f34425a5dc6c399a1bf232ddb4905f6e1f) by @Zhaocl1997 **miniapp** 建微信小程序骨架（Taro Vue3，共享层 compile.include 打通）

### 修复

- [`cbc9f2c`](https://github.com/walnut-admin/walnut-admin/commit/cbc9f2cf9e021a0a9732de7eeb128def024d443e) by @Zhaocl1997 **admin** 错误覆盖层改用仓库既有风格（UnoCSS + i18n + vueuse）
- [`3d0ea4a`](https://github.com/walnut-admin/walnut-admin/commit/3d0ea4a2366235dba3f67ae527cbdb6f392bdc35) by @Zhaocl1997 **server** DESIGN-ISSUES 批 1——P0 安全三修与 P1 行为缺陷十修
- [`1afc7f4`](https://github.com/walnut-admin/walnut-admin/commit/1afc7f4864574b86b2eed473f4925b4e6733d67e) by @Zhaocl1997 **server** 第一梯队五修——备用码通道/菜单树 visitor 拒绝/改密清三键/nonce 原子化/nginx XFF
- [`274efcc`](https://github.com/walnut-admin/walnut-admin/commit/274efcc4471e6f8b7ae755f33f180534df65f77f) by @Zhaocl1997 **server** 文档债收批——swagger 七条补齐/行为小修六条/前端契约落字/单实例口径登记
- [`e693fe9`](https://github.com/walnut-admin/walnut-admin/commit/e693fe9b4b90878f6a01e5f88fb29fd5273cde94) by @Zhaocl1997 **server** V5+V5b——终审遗留集中修复 + 三切面终审收口
- [`e151d7e`](https://github.com/walnut-admin/walnut-admin/commit/e151d7e8cf1bd64c371a5020ed65698dc62608e5) by @Zhaocl1997 **deploy** nginx 对 socket admin UI 路径返回 404
- [`ff5ffdf`](https://github.com/walnut-admin/walnut-admin/commit/ff5ffdfe45bbbc8e035e64a0085e2b5772c35e6f) by @Zhaocl1997 **admin** 表单组件注册表改静态映射并删除 @walnut/ui
- [`c60545d`](https://github.com/walnut-admin/walnut-admin/commit/c60545d152de7fc2609da3665b774e5dab6db9e6) by @Zhaocl1997 **admin** 签名握手失败的错误屏加「重置本机密钥并重试」
- [`6b45edc`](https://github.com/walnut-admin/walnut-admin/commit/6b45edc8fc4f02a209407762c9180d134ca76c91) by @Zhaocl1997 **admin** 启动期消息降级为 console，避免掩盖真实启动错误
- [`7c3570c`](https://github.com/walnut-admin/walnut-admin/commit/7c3570c60c41667e20702767deceb3ec359bca0c) by @Zhaocl1997 **admin** 补 40608 机器人判定映射，兜底错误带码不再写死 Missing Error Code
- [`6dd7c78`](https://github.com/walnut-admin/walnut-admin/commit/6dd7c784df2f1819c164f862398064c847b46d13) by @Zhaocl1997 **admin** 设备 cookie 失效时自愈，监控列表改用设备名
- [`c429167`](https://github.com/walnut-admin/walnut-admin/commit/c42916787986fb00d67d2ffcceff8cce57a33f0e) by @Zhaocl1997 **tooling** 补齐 circular 电池的 fixture 与文档条目（批次 2 R3 挡提交项）
- [`1a04803`](https://github.com/walnut-admin/walnut-admin/commit/1a04803fd4da989263f459f55b2fc7f0de5e40e6) by @Zhaocl1997 **admin** CAP 刷新失败不再无限重放
- [`4436d82`](https://github.com/walnut-admin/walnut-admin/commit/4436d825cda73d7749898f43cd1fad155da4b8fb) by @Zhaocl1997 **tooling** 两个全仓扫描用例显式放宽超时，避免大树上假红
- [`b663d9c`](https://github.com/walnut-admin/walnut-admin/commit/b663d9c60ff5086daa413992e6337551939496b6) by @Zhaocl1997 **deploy** 部署验证覆盖 worker 容器，带 RUN_WORKER 开关
- [`d70d8d0`](https://github.com/walnut-admin/walnut-admin/commit/d70d8d045723a63ad2ac21ad839ac7ff32f1dd55) by @Zhaocl1997 **contract** priority 在 OpenAPI 里诚实化、字典布尔值筛选可用、knip 判据与文档收口
- [`9da88d8`](https://github.com/walnut-admin/walnut-admin/commit/9da88d87b60b1083311ba9cf78d6b56805552786) by @Zhaocl1997 **pnpm** 补根 package.json 的行尾换行
- [`b382a58`](https://github.com/walnut-admin/walnut-admin/commit/b382a5800886841f04e4654dad93decc98b28beb) by @Zhaocl1997 **admin** device initial 用 wire 真源 + satisfies，两处类型松动真修
- [`ed69cb9`](https://github.com/walnut-admin/walnut-admin/commit/ed69cb959b03185ddc18eda543875dbf65537bbc) by @Zhaocl1997 **contract** 生成时关闭 defaultNonNullable，478 个属性从必填回到可选
- [`850f4dc`](https://github.com/walnut-admin/walnut-admin/commit/850f4dcccdd5c52a6c06ea1fa4cf5e2fb8e2af4d) by @Zhaocl1997 **admin** 补上 OPAQUE 服务端静态公钥
- [`7f23f7f`](https://github.com/walnut-admin/walnut-admin/commit/7f23f7f1f186661a2789d1966da9340494cf6fbd) by @Zhaocl1997 **admin** 40605 自愈重放绕开 GET 去重，修复被误踢到无权限页的竞态
- [`2078257`](https://github.com/walnut-admin/walnut-admin/commit/2078257028f288115d54d9f27148d1eb45acf7e3) by @Zhaocl1997 **e2e** run 级互斥、fixtures 自动清理与前置检查
- [`3eed153`](https://github.com/walnut-admin/walnut-admin/commit/3eed1532a11d16b704ebce070e3a187193b73d36) by @Zhaocl1997 **admin** stage 构建在缓存命中时也清空产物目录
- [`3733392`](https://github.com/walnut-admin/walnut-admin/commit/37333925342bf52ec30e5a581e94701a1a9e019a) by @Zhaocl1997 **admin** 国际化管理页补 computed 显式导入（运行时白屏）
- [`29ed0c0`](https://github.com/walnut-admin/walnut-admin/commit/29ed0c043c55270b80eb8464a0be144cb8ff2281) by @Zhaocl1997 **admin** 运行时错误不再弹全屏遮罩，MFA/锁屏流程信号防逃逸
- [`f17e08f`](https://github.com/walnut-admin/walnut-admin/commit/f17e08f8ed57f9c35302beca9fcd2dc8e4d45e26) by @Zhaocl1997 **pnpm** catalog-lockstep 识别 override 覆盖形态，文档收口 tsrs 转正态
- [`0e2362b`](https://github.com/walnut-admin/walnut-admin/commit/0e2362bd6578fda66f6db59f2d9263aafff9c982) by @Zhaocl1997 **admin** 死枚举清理与 dts 注释收口；utils-core 补 drift 测试
- [`e189fe1`](https://github.com/walnut-admin/walnut-admin/commit/e189fe1445d72b4e6b8831431d4c294849c740d6) by @Zhaocl1997 **admin** vite-plugin-checker 1.1.0 + publicHoist bridge + vueTsc 单 checker
- [`276254a`](https://github.com/walnut-admin/walnut-admin/commit/276254a70a71e0153866a9ac7620b36c688a3f53) by @Zhaocl1997 **admin** vite.config 对齐原生 loader 兼容形态，iconfont SVG 清脏属性
- [`31c0dac`](https://github.com/walnut-admin/walnut-admin/commit/31c0dacdcd1d6339f8c3a258ed97577d415b32c0) by @Zhaocl1997 **admin** 部门树 40105 根因修复，废弃菜单删除——两条 e2e fixme 清零
- [`03c77f4`](https://github.com/walnut-admin/walnut-admin/commit/03c77f49b9034199bd399af4f81077397442af6d) by @Zhaocl1997 **deploy** 部署前置断言 APP_PASS 不许是 dev 引导密码
- [`771d06d`](https://github.com/walnut-admin/walnut-admin/commit/771d06da5f375a73f0745753313ca50f5c44247b) by @Zhaocl1997 **pnpm** 依赖安全升版——24 条 catalog + Nest 线 + 6 override，清 72 条 audit 通告
- [`87ba784`](https://github.com/walnut-admin/walnut-admin/commit/87ba7840220e649d0cae5d8d5e647bb62d18238b) by @Zhaocl1997 **admin** 修复 app-tab -1 逃逸与 43 处异步事件处理器浮空
- [`964b333`](https://github.com/walnut-admin/walnut-admin/commit/964b3332d3e67b5a61daec0fb35da3e36903b9d6) by @Zhaocl1997 **deploy** C10 运维三项落地——Redis maxmemory、CAP 持久卷、Admin UI 口径
- [`a0a2e6f`](https://github.com/walnut-admin/walnut-admin/commit/a0a2e6f8aff2623aed7c1c6d48363ea44921f0a1) by @Zhaocl1997 **pnpm** C09 全量处置——8 条 override 精确钉版，audit 134→3（93 条登记接受）
- [`a2db455`](https://github.com/walnut-admin/walnut-admin/commit/a2db455f295e25c77a3fadfdf0642e311a48943d) by @Zhaocl1997 **tooling** vite-config 单测对上游损坏 ESM dist 的隔离——stub + iconify/tools 回退 5.0.11
- [`521c23f`](https://github.com/walnut-admin/walnut-admin/commit/521c23f4d84514d3927d9b198b41df6b14ca43c4) by @Zhaocl1997 **admin** 契约收口 C0——权限错配、TOTP 备用码入口与死物清理
- [`06f75ec`](https://github.com/walnut-admin/walnut-admin/commit/06f75ecceafac78bfae3d83faa74a09a89a0220d) by @Zhaocl1997 **admin** 契约收口 C0 修复——撤回 user 批量删除入口（产品口径：用户不支持批量删除）
- [`f92a326`](https://github.com/walnut-admin/walnut-admin/commit/f92a326cbeaa1b53996e44051bf10a8b20368c9c) by @Zhaocl1997 **pnpm** lint-staged 对 oxfmt/oxlint-ignore 生成物不再假失败
- [`b12ce45`](https://github.com/walnut-admin/walnut-admin/commit/b12ce45745cdbbf257b40b7c4d9c52bc9c0db2a3) by @Zhaocl1997 **admin** locale 消费面按 list 行 / 单行 wire 事实修正
- [`652c911`](https://github.com/walnut-admin/walnut-admin/commit/652c91131ea28c0613382447d080b2c6cc010bca) by @Zhaocl1997 **admin** demo/table/useTable 组件名对齐 seed 菜单 UseTableDemo
- [`950c266`](https://github.com/walnut-admin/walnut-admin/commit/950c266575a3da2951b681b38b5021ec70375cb2) by @Zhaocl1997 **admin** map TransitionSelect and refresh generated component types
- [`ae577dd`](https://github.com/walnut-admin/walnut-admin/commit/ae577dd51a3fdb867a0e52d9cdc731cb12f425ae) by @Zhaocl1997 **ui-motion** declare animate.css and import it with Transition
- [`451d47e`](https://github.com/walnut-admin/walnut-admin/commit/451d47e8071ff044a4949625c52d959b7d354b5b) by @Zhaocl1997 **ui-plugin** LocationPicker 用 akProvider 消除 AK 未就绪竞态
- [`fa04823`](https://github.com/walnut-admin/walnut-admin/commit/fa048238abea5509b1b9e6ccce40a641dc72b967) by @Zhaocl1997 **ui-plugin** CodeMirror 默认词条移入包内并补 test runner
- [`6813976`](https://github.com/walnut-admin/walnut-admin/commit/68139760cd97499dc7c4d494f96ea9a4b4494608) by @Zhaocl1997 **ui** form-item 继承字段显式声明 undefined 默认值

### 性能

- [`0ee6b21`](https://github.com/walnut-admin/walnut-admin/commit/0ee6b210c57700b249755aab0e91ddf4319291f8) by @Zhaocl1997 **e2e** J1 用退避期拒绝语义替代 30s 硬等
- [`450e76d`](https://github.com/walnut-admin/walnut-admin/commit/450e76d0fa71d5a243cb691158aa39adf44f4442) by @Zhaocl1997 **admin** 懒加载依赖出首屏 vendor——初始闭包 gz -34.4%
- [`602b9e3`](https://github.com/walnut-admin/walnut-admin/commit/602b9e3d64ab92f6b08b55261610a3736d49aba1) by @Zhaocl1997 **admin** C15 二级刀——opaque 与 sentry replay 出首屏（入口再 -23.2%）

### 重构

- [`bb50281`](https://github.com/walnut-admin/walnut-admin/commit/bb502811f24798aa7a96a1a178184949868f7b45) by @Zhaocl1997 **server** L1 de-Mongo 命名清理——populated 键/WalnutDB 族/modelName 值/durationMs
- [`c089422`](https://github.com/walnut-admin/walnut-admin/commit/c08942247f9527512802ac2e28f0f6eb24ffd1a0) by @Zhaocl1997 **admin** U2b——API 路由字面量清零，全面消费 contract 常量
- [`3e16a11`](https://github.com/walnut-admin/walnut-admin/commit/3e16a11cfb9c753e8713faf598add28eddcda8ba) by @Zhaocl1997 **server** 锁端口化、域缓存显式化、Repository 收敛为两模式
- [`d9f4233`](https://github.com/walnut-admin/walnut-admin/commit/d9f4233e7c5d52ef29222a18f86d150200561168) by @Zhaocl1997 **server** 切断 guards barrel 到 cap.service 的边，worker 换 AppCoreModule 入口
- [`d3cd2b5`](https://github.com/walnut-admin/walnut-admin/commit/d3cd2b5c17c59ed550d83dfa1246106578b3a582) by @Zhaocl1997 **server** 退役 DEVICE_ID_ENCRYPTION_KEY（0 消费者，部署契约同步缩到 4 个）
- [`71f1415`](https://github.com/walnut-admin/walnut-admin/commit/71f1415f8159d8a75f9c6b06ea433ebb85b46dab) by @Zhaocl1997 **tooling** 其余门禁模块适配入口形态、守卫测试重写
- [`8e34774`](https://github.com/walnut-admin/walnut-admin/commit/8e347749006b4fef159ef8b5187c1803453851a5) by @Zhaocl1997 **admin** vite.config 接线共享包、env 类型改继承
- [`8f2ec60`](https://github.com/walnut-admin/walnut-admin/commit/8f2ec60be1a2eba8726483c86ca664071f099b16) by @Zhaocl1997 **server** oxlint server 段启用 7 条规则并清零命中（no-deprecated 暂缓）
- [`cb2f8c8`](https://github.com/walnut-admin/walnut-admin/commit/cb2f8c84d6f149ef46dfc3e473e6df9a697545a7) by @Zhaocl1997 **admin** 类型面收口——Table 回调语义拆分、web-vitals 真类型、浮空收口、barrel 清噪
- [`568ed82`](https://github.com/walnut-admin/walnut-admin/commit/568ed82d9a97ee6d5739e8f00676f1a69fb88ca3) by @Zhaocl1997 **admin** 消解 60 节点运行时循环巨 SCC——依赖改惰性解析
- [`75f0703`](https://github.com/walnut-admin/walnut-admin/commit/75f0703e73f309ed79faa2b4513ff92f22aacd89) by @Zhaocl1997 **tooling** 全仓启用 noUncheckedIndexedAccess 并清零（三刀约 990 处）
- [`5fbd958`](https://github.com/walnut-admin/walnut-admin/commit/5fbd95840883b17b93054758c1bf1d284efb501e) by @Zhaocl1997 **admin** sass 去化——42 文件迁原生 CSS，删除依赖
- [`5aa128f`](https://github.com/walnut-admin/walnut-admin/commit/5aa128f5a99ccc587f6bf2773f3197d303d59021) by @Zhaocl1997 **admin** axios 分层收敛 C0–C2——接缝清理，@walnut/http 零 workspace 依赖
- [`e3a067d`](https://github.com/walnut-admin/walnut-admin/commit/e3a067d13315b85564b8e528957de4197694d1bf) by @Zhaocl1997 **http** 删除永不触发的 requestInterceptorsCatch 死接线
- [`34f0c60`](https://github.com/walnut-admin/walnut-admin/commit/34f0c608e768e945c40d41c7f77f456668e8a232) by @Zhaocl1997 **admin** 契约收口 C1——请求类型生成化
- [`64e022d`](https://github.com/walnut-admin/walnut-admin/commit/64e022d1def440b4300290bf856c997c87a31ee4) by @Zhaocl1997 **admin** 权限消费面改 contract 常量（C3）
- [`3a28af1`](https://github.com/walnut-admin/walnut-admin/commit/3a28af17fe92db64c2822306a126f79fc11259b9) by @Zhaocl1997 **admin** 40119 链路 contract 类型化 + 日志/OPAQUE 消费面常量化（C5）
- [`55407a0`](https://github.com/walnut-admin/walnut-admin/commit/55407a020ab15fa48e72e519f8bef89ef1e09aaa) by @Zhaocl1997 **admin** 作用域/身份/方法筛选项改引用 contract 常量（C5 review P3）
- [`1761f01`](https://github.com/walnut-admin/walnut-admin/commit/1761f012de624c70080d9afd15aef8b70decfd8a) by @Zhaocl1997 **admin** 口令/锁屏/TOTP/分页规则改引用 contract 常量
- [`543f920`](https://github.com/walnut-admin/walnut-admin/commit/543f920dd8867cdd184ee249cb4acf9b8585bd6f) by @Zhaocl1997 **admin** 字典消费面改引 contract 常量（C7）
- [`fe54b92`](https://github.com/walnut-admin/walnut-admin/commit/fe54b9203c6aad326ba773678e50438497ba2255) by @Zhaocl1997 **admin** BaseAPI 前缀与心跳/SSE 路径改契约常量（C8）
- [`9b8e92a`](https://github.com/walnut-admin/walnut-admin/commit/9b8e92a3696cfb86a800d15eb044645b94be0cb2) by @Zhaocl1997 **admin** 身份类型字面量收编 contract、分页默认值、断点常量改名（X1）
- [`10c776c`](https://github.com/walnut-admin/walnut-admin/commit/10c776c976aa4f34a72cf5e9da3f0eef69e22a98) by @Zhaocl1997 **admin** API 函数 url/query 签名切 paths 推导（C9 第二段）
- [`281a7c9`](https://github.com/walnut-admin/walnut-admin/commit/281a7c930229a68b22cc4bd1ecd615c7bf97c070) by @Zhaocl1997 **admin** 收窄 HelloAPI 配置并补 appendRoute 运行期说明
- [`f185790`](https://github.com/walnut-admin/walnut-admin/commit/f1857904754491687b7e9ee606d4ce499a50fe17) by @Zhaocl1997 **client** 退役 createWalnutStore / useDraggableElement / useExpireTimer
- [`c16b3c5`](https://github.com/walnut-admin/walnut-admin/commit/c16b3c5daf7b9cf0a89f8e2c5fb8fdf463cc3e46) by @Zhaocl1997 **admin** 消费 contract 的信封类型与 uuid/id 分隔符判据
- [`52a39ab`](https://github.com/walnut-admin/walnut-admin/commit/52a39ab4acd96bdd3487bd83768a341e49638449) by @Zhaocl1997 **admin** 三纯函数改消费 @walnut/utils
- [`c2825d5`](https://github.com/walnut-admin/walnut-admin/commit/c2825d59e6f93b43e55248069b0eaa45dfd3bb98) by @Zhaocl1997 **admin** 删 Cookie shim、移除 ~/* 别名、const shim 注明真源
- [`fdc99ae`](https://github.com/walnut-admin/walnut-admin/commit/fdc99ae9c9fde227fc4b5c93720610fe04092094) by @Zhaocl1997 **ui** 组容器化并将 @walnut/ui 下沉 base/
- [`aadb7bb`](https://github.com/walnut-admin/walnut-admin/commit/aadb7bb71cf477f850993d0b0e5668b37b3c1df0) by @Zhaocl1997 **admin** ButtonRetry 倒计时解耦为纯展示件 + admin 包装
- [`2dbd550`](https://github.com/walnut-admin/walnut-admin/commit/2dbd55040f9ea7e56794c8f8e1da248e0b65166c) by @Zhaocl1997 **admin** 三处同步切到 @walnut/ui-composite
- [`365cb30`](https://github.com/walnut-admin/walnut-admin/commit/365cb307fa02449a43e817cc80cc6cf0e6846038) by @Zhaocl1997 **ui** base 依赖收缩并更新组级说明
- [`938934e`](https://github.com/walnut-admin/walnut-admin/commit/938934e7b118ad825586d7fc6f5bf07aca577607) by @Zhaocl1997 **ui** i18n 座位支持插值参数并在 admin bootstrap 提供
- [`ba459d3`](https://github.com/walnut-admin/walnut-admin/commit/ba459d35eccc6791c4f4f774dd66030c250f2bf5) by @Zhaocl1997 **ui-composite** 迁入 ButtonRetry 纯展示件与倒计时 hook
- [`4cc9a4e`](https://github.com/walnut-admin/walnut-admin/commit/4cc9a4e0a62f65f6980da1e5d06ab2fa4f7ed83d) by @Zhaocl1997 **admin** 三处同步切到 ui-composite 并删除已迁组件
- [`c35acbd`](https://github.com/walnut-admin/walnut-admin/commit/c35acbdf1a0e7ffd63b7fd7831a089178abec60d) by @Zhaocl1997 **ui-motion** transition 常量上收，admin 消费方切源并删 barrel 导出
- [`ad41b0f`](https://github.com/walnut-admin/walnut-admin/commit/ad41b0f4fa6b140833e2c18c7e1a4753389be66c) by @Zhaocl1997 **ui-motion** 迁入 Transition/Flipper/FlipClock/TextScroll
- [`702cc5d`](https://github.com/walnut-admin/walnut-admin/commit/702cc5de9c980d4c674faaf242215c0b04953d4e) by @Zhaocl1997 **ui-composite** 迁入 QRCode/JSON/TransitionSelect 并改显式依赖
- [`212bef1`](https://github.com/walnut-admin/walnut-admin/commit/212bef164209ddf91b985d27ba237274b52decb8) by @Zhaocl1997 **ui-plugin** 迁入 Password 并切 admin 三处同步
- [`ce77df5`](https://github.com/walnut-admin/walnut-admin/commit/ce77df544f8509e0e97a3d5ccde176ed33472396) by @Zhaocl1997 **ui-plugin** 迁入 SignPad 并切 admin 三处同步
- [`008bea1`](https://github.com/walnut-admin/walnut-admin/commit/008bea19eaae4aa4b28e7e8e9c4edc22bb5b1301) by @Zhaocl1997 **admin** 合并 Table 列表态构造点注释
- [`9dfead4`](https://github.com/walnut-admin/walnut-admin/commit/9dfead4b63e2f8f42534b600882f40b500410f36) by @Zhaocl1997 **hoc** 删除 WithValue HOC 并清理依赖与全仓引用
- [`138cb76`](https://github.com/walnut-admin/walnut-admin/commit/138cb767223ac5c7f65f75ce7d02eaaa481fab1a) by @Zhaocl1997 **admin** TransitionSelect 表单项类型改用 Select props
- [`dd3de91`](https://github.com/walnut-admin/walnut-admin/commit/dd3de91c0aae8ae5c51bda39acccd0363cec4bdd) by @Zhaocl1997 **admin** naive 深路径类型改从公开入口派生
- [`9ee9d95`](https://github.com/walnut-admin/walnut-admin/commit/9ee9d95f4f9e0fef5bb381ee444a786b10542e4d) by @Zhaocl1997 **admin** demo 两个多选字段改用 Form codec 序列化
- [`a9718cb`](https://github.com/walnut-admin/walnut-admin/commit/a9718cb0c9c9955f2d77c5b48c3edbebff59ef4a) by @Zhaocl1997 **admin** RoleSelect 与 Form 类型删除 valueSeparator

### 基建（CI / 构建 / 部署）

- [`e488556`](https://github.com/walnut-admin/walnut-admin/commit/e488556ee97c83e79b38d0a7b3ac2598e54e0e84) by @Zhaocl1997 **tooling** workflow 步骤收口为入口形态
- [`24df8c5`](https://github.com/walnut-admin/walnut-admin/commit/24df8c500f767d94d3ec7d969ee35e3dacaa99a4) by @Zhaocl1997 **tooling** nightly E2E 工作流——严格 artifact 口径（junit/json/脱敏日志/stack/基线清单）
- [`ff90d96`](https://github.com/walnut-admin/walnut-admin/commit/ff90d96f05e6cb74d0af736975200fb112e15995) by @Zhaocl1997 **tooling** nightly 基线跨 run 缓存并切回基线路径
- [`df0d953`](https://github.com/walnut-admin/walnut-admin/commit/df0d95304e6c996828440cd9b5ccc0eb4f440c1f) by @Zhaocl1997 **tooling** 基线缓存 action 升到 v5（与 ci.yml 同口径）
- [`a6b22a2`](https://github.com/walnut-admin/walnut-admin/commit/a6b22a2885035aca9707ba3a371581e43a4ccc1f) by @Zhaocl1997 **tooling** nightly CI matrix 三 job 并行（per-profile 基线缓存与 artifact）
- [`ce66440`](https://github.com/walnut-admin/walnut-admin/commit/ce66440ee53aa8a32bc6aa5afd2f80395298664a) by @Zhaocl1997 **tooling** nightly prepare job 产物共享与 admin prod 构建 clean
- [`72f1b0a`](https://github.com/walnut-admin/walnut-admin/commit/72f1b0a0c99d62fdde71fe8a97032009739ce081) by @Zhaocl1997 **tooling** E2E 上传加脱敏闸门，敏感验证改用生成类型
- [`1525ddd`](https://github.com/walnut-admin/walnut-admin/commit/1525ddd6b519514b6d61b53b2f733289505ba181) by @Zhaocl1997 **tooling** 解密步骤 ls 改 find，修 actionlint shellcheck SC2012
- [`736c5f9`](https://github.com/walnut-admin/walnut-admin/commit/736c5f903332cbcc34db5641ee375958cdc66c1b) by @Zhaocl1997 **admin** vite 升级 8.4.0，移除弃用的 esbuild minify 取值
- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`396320b`](https://github.com/walnut-admin/walnut-admin/commit/396320b42e12214f7e5bf9b8652e7c9f8f64c97d) by @Zhaocl1997 **tooling** oxfmt 正式接入，ESLint 拆除 stylistic，format:check 进门禁三表
- [`6ee45d6`](https://github.com/walnut-admin/walnut-admin/commit/6ee45d62353e1a0cf516e7c8719d72efbb445c6a) by @Zhaocl1997 **tooling** oxlint 双轨接入（correctness 兜底+去重两段式），lint:oxlint 进 CI
- [`04ca519`](https://github.com/walnut-admin/walnut-admin/commit/04ca519dfc1e78f5a29ef1673cd4a85a717acf5a) by @Zhaocl1997 **pnpm** .oxlintrc.json 登记进 turbo globalDependencies，修 lint 缓存盲区
- [`55258b8`](https://github.com/walnut-admin/walnut-admin/commit/55258b80778ecfcf6e41b7e4953e365bec1ee086) by @Zhaocl1997 **contract** tsdown 接管共享包 CJS 构建（utils-core+contract），移除 vite lib 管线
- [`6086088`](https://github.com/walnut-admin/walnut-admin/commit/60860886f37d45c7997e076de794973eaa162319) by @Zhaocl1997 **pnpm** tsrs 影子接线（types:check:tsrs report-only），server tsBuildInfo 分离
- [`fc786d4`](https://github.com/walnut-admin/walnut-admin/commit/fc786d47b1307342a346abfb599b8106017c62eb) by @Zhaocl1997 **pnpm** TNB 全引擎转正（tsgo 7.0.2），生成链换 tsrs checker
- [`6e0e68d`](https://github.com/walnut-admin/walnut-admin/commit/6e0e68db007611fdc41a46f6be2687d884bc2857) by @Zhaocl1997 **pnpm** tsrs 整批转正——types:check 主脚本切换，影子面退役
- [`25cd245`](https://github.com/walnut-admin/walnut-admin/commit/25cd245cb7b041c44683bb714affe69ab5c5fca6) by @Zhaocl1997 **admin** vue-tsc 3.3.14（修 JSONEditor handler 类型+dts 缩减竞态），oxlint 进 prepush
- [`413f6ad`](https://github.com/walnut-admin/walnut-admin/commit/413f6ad995baa187304a190d3e1f85d1a29032bb) by @Zhaocl1997 **pnpm** knip 修绿（142→0）与依赖卫生，docs 接入 vue-tsc，迁移 Ledger 落盘
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）
- [`ca080bf`](https://github.com/walnut-admin/walnut-admin/commit/ca080bf06d76f5045711d84a3f20fd82f914d054) by @Zhaocl1997 **tooling** review 收口——规则选项对齐/排序所有权窄版/ignore 语义/check 入口
- [`afd86cb`](https://github.com/walnut-admin/walnut-admin/commit/afd86cbf7b272309cd8b22c6da28aec07ad77a59) by @Zhaocl1997 **tooling** release 流水线补 admin smoke/lint:dist 与 oxlint/format 门禁
- [`a5b2a5e`](https://github.com/walnut-admin/walnut-admin/commit/a5b2a5ee17113e3eeb51ae225d5a70d4d1d25aa3) by @Zhaocl1997 **pnpm** vitest 5.1.2 升级，contract test/build dist 竞态修复，test:debug 修复
- [`e829bd5`](https://github.com/walnut-admin/walnut-admin/commit/e829bd5d8190b65750cfe48ca3b158b9016f5163) by @Zhaocl1997 **e2e** playwright 1.59.0 → 1.65.1
- [`9a51303`](https://github.com/walnut-admin/walnut-admin/commit/9a51303c01e9fb1f747f2a6117ba0aeefa3e7be3) by @Zhaocl1997 **tooling** C11——openapi job 接契约 lint 与 main 基线 breaking diff
- [`e2c4584`](https://github.com/walnut-admin/walnut-admin/commit/e2c45846d41a22703a1d9991280edaab3e9f10b2) by @Zhaocl1997 **tooling** e2e server-consts parity 接进 openapi job 与 turbo 缓存边界
- [`b00aa6b`](https://github.com/walnut-admin/walnut-admin/commit/b00aa6b6b4979bccc2297f1fb15b244bf67fa174) by @Zhaocl1997 **tooling** release 增加 Windows 桌面安装器 job
- [`858c915`](https://github.com/walnut-admin/walnut-admin/commit/858c915ffd891774f8095bc70aecaf89b7da1d07) by @Zhaocl1997 **desktop** publish 切 GitHub Releases，electron-updater 转运行时依赖
- [`58bf72d`](https://github.com/walnut-admin/walnut-admin/commit/58bf72dcdce97ba44910c8bca7095eceafa973c9) by @Zhaocl1997 **tooling** release 增加 Android debug APK 资产
- [`77c4265`](https://github.com/walnut-admin/walnut-admin/commit/77c4265326e4bc7a4f7417611e34447301185f83) by @Zhaocl1997 **tooling** 修复 release 工作流的 shellcheck 违规（SC2193/SC2012）

## 0.1.24

### 修复

- [`b8ed150`](https://github.com/walnut-admin/walnut-admin/commit/b8ed1507f97b340545b6c314642f68a9a91bf488) **admin** 启动步骤按失败后果分三档并加运行时错误覆盖层，失败不再白屏
- [`65e18c8`](https://github.com/walnut-admin/walnut-admin/commit/65e18c8a61f8531ef8251e698595bffe9f4d8459) **tooling** 产物冒烟支持模拟后端故障，负对照断言错误屏

## 0.1.23

### 修复

- [`b19f8f6`](https://github.com/walnut-admin/walnut-admin/commit/b19f8f6d530d82cdb637ff9c4f82c8a553baa89c) **deploy** docker inspect 的 RestartCount 是顶层字段，模板写错导致整晚假红

## 0.1.22

### 修复

- [`ab8d127`](https://github.com/walnut-admin/walnut-admin/commit/ab8d1275ba78d209ad08757b60f2f2f005bd6bbc) **deploy** 容器判据保留 docker 的 stderr，不再把失败伪装成 missing

## 0.1.21

### 修复

- [`9e7a30c`](https://github.com/walnut-admin/walnut-admin/commit/9e7a30c684bf0caba18d3adb1c738e24abb52111) **deploy** post-verify 探测值先归一化再比较，超时消息逐项说实话

## 0.1.20

### 修复

- [`556d28f`](https://github.com/walnut-admin/walnut-admin/commit/556d28f3868a913e8c26abb08b70c0a236956723) **deploy** post-verify 允许重建窗口内重试，不再一次查不到就判死

## 0.1.19

### 修复

- [`ca091b5`](https://github.com/walnut-admin/walnut-admin/commit/ca091b51ad4fb20d893c7c2df3d6cb67aa8e1e6d) **deploy** 容器现状 dump 滤掉 ssh 提示行，并补回判定行

## 0.1.18

### 修复

- [`e466d5f`](https://github.com/walnut-admin/walnut-admin/commit/e466d5ff88c288ae0ded61ff8cc633ec0426cf64) **deploy** 取回判定时一并dump容器现状（区分整栈未起与名字不一致）

## 0.1.17

### 修复

- [`f8bb843`](https://github.com/walnut-admin/walnut-admin/commit/f8bb8439d51a92039f9057fe8e40fc37a3c3ab50) **deploy** runner 侧取回 post-verify 判定并转成注解

## 0.1.16

### 修复

- [`a874ad0`](https://github.com/walnut-admin/walnut-admin/commit/a874ad074cc0035f521cedff2c05d33683bfd5f6) **deploy** 源站可达性诊断降级为告警，发版判据交回 post-verify

## 0.1.15

### 修复

- [`0b7c586`](https://github.com/walnut-admin/walnut-admin/commit/0b7c58611fe9d6c229274bb5f076ed4965e9ccc1) **deploy** nginx 同步后探测入口是否应答，不通过即从备份回滚

## 0.1.14

### 修复

- [`5da1d68`](https://github.com/walnut-admin/walnut-admin/commit/5da1d68f2fbcf9d0ce2ba59c4c089ceb164a62dc) **deploy** 诊断步用 ::error:: 输出数值（runner 侧才进注解）

## 0.1.13

### 修复

- [`49e8fb3`](https://github.com/walnut-admin/walnut-admin/commit/49e8fb3d2908542f3b476704e759609dfc45d06e) **deploy** runner 侧探测源站四项判定，失败原因自动进注解

## 0.1.12

### 修复

- [`dbdaf13`](https://github.com/walnut-admin/walnut-admin/commit/dbdaf13f66aa6b9aff998f90a87e8722b362c680) **deploy** 同步入口 nginx 配置到服务器（带备份 + nginx -t + 自动回滚）

## 0.1.11

### 修复

- [`8ac109f`](https://github.com/walnut-admin/walnut-admin/commit/8ac109ff8253efe1d393ab9d3f5e9dc005bf027b) **deploy** post-verify 的就绪判定改用容器健康状态（日志窗口会滚动）

## 0.1.10

### 修复

- [`d561a1f`](https://github.com/walnut-admin/walnut-admin/commit/d561a1fe0cddc419cc36c653e7d6d05b27def7ed) **deploy** post-verify 的失败原因转成 annotation（否则只能靠翻日志）

## 0.1.9

### 修复

- [`2e25cbb`](https://github.com/walnut-admin/walnut-admin/commit/2e25cbb61f5cecefa064b7a134c0271219582fe4) **deploy** post-verify 不再把空库首启的已捕获噪声当致命错误

## 0.1.8

### 修复

- [`99b6bb8`](https://github.com/walnut-admin/walnut-admin/commit/99b6bb8b97f271e4a5671850fc7100f71bf5f164) by @Zhaocl1997 **deploy** digest 核对取错对象（image inspect 不认容器名）+ 取不到就不判

## 0.1.7

### 修复

- [`75030f0`](https://github.com/walnut-admin/walnut-admin/commit/75030f0e29fe2c1dbe81bd822b3f401c9658aa4f) **release** ci / build 类型改为 patch（会随发版交付，放宽前发不出去）

### 基建（CI / 构建 / 部署）

- [`c11b5ee`](https://github.com/walnut-admin/walnut-admin/commit/c11b5ee5df6e8ee178adc8cba08bd97b9a118006) by @Zhaocl1997 **release** 镜像作业超时 45 分钟抬到 90（bake 波动大，慢也能跑完）
- [`5ee3a50`](https://github.com/walnut-admin/walnut-admin/commit/5ee3a5048ddc8d1033c15d8d12b2934225bc0678) by @Zhaocl1997 **tooling** 新增 workflow shell 语法门禁（逐块 bash -n）+ 五处接线
- [`1c0599a`](https://github.com/walnut-admin/walnut-admin/commit/1c0599ae21adafa1e7860c64ec3ca5ff9f31f7ff) by @Zhaocl1997 **release** 把 bake 整体耗时写进 run summary（P2 的数据来源）
- [`6be9d81`](https://github.com/walnut-admin/walnut-admin/commit/6be9d81d21b4bfaec20c217af935e4debda07131) by @Zhaocl1997 **tooling** CI 的 admin 构建改为 --force（缓存掩盖过一次发版事故）
- [`e029231`](https://github.com/walnut-admin/walnut-admin/commit/e029231918eb44905b4434830270c7779b2f97e0) by @Zhaocl1997 **release** 发版产出 digests.json 并随 Release 发布（digest 固定的前半）
- [`dfa3b82`](https://github.com/walnut-admin/walnut-admin/commit/dfa3b826c9fe2d6ac1dedb526a5fdc5a2a92e304) by @Zhaocl1997 **deploy** 按 Release 记录的 digest 核对线上镜像（tag 被重打也躲不过）

## 0.1.6

### 修复

- [`6531261`](https://github.com/walnut-admin/walnut-admin/commit/65312610b28973619d43713de495cdf706b3f067) by @Zhaocl1997 **deploy** 注入步骤改用带引号 heredoc（去掉三层嵌套引号）+ 阶段标记

## 0.1.5

### 新功能

- [`4495a1b`](https://github.com/walnut-admin/walnut-admin/commit/4495a1bd17f2aefc4a034e7f18a3966b2814287c) **admin** 组件声明纳入 git 跟踪并删掉 stub 生成器（换机器开箱可用）

## 0.1.4

### 修复

- [`c13082a`](https://github.com/walnut-admin/walnut-admin/commit/c13082a632dcd65580417931e746ffc982353ae5) by @Zhaocl1997 **deploy** 参考数据注入改为每次部署都跑（tag 自动发版够不到那个开关）
- [`9a198c1`](https://github.com/walnut-admin/walnut-admin/commit/9a198c1291e363c976d504b6d47e354e64a9db42) by @Zhaocl1997 **deploy** nginx 镜像自带 nginx.conf —— Alpine 那份把 vhost 包含在 http 之外，容器起不来

## 0.1.3

### 修复

- [`96572f5`](https://github.com/walnut-admin/walnut-admin/commit/96572f5cff802e11f35aab1c66aaa2750d7a99e7) by @Zhaocl1997 **deploy** 先把容器起起来、注入参考数据，再等健康（空库首次部署必挂的顺序错误）

### 性能

- [`f22de5c`](https://github.com/walnut-admin/walnut-admin/commit/f22de5c94a9748fb73d0d6c4a8521807daf843fd) by @Zhaocl1997 **release** bake 的 cache-to 去掉 mode=max（冷缓存下最慢的一段）

## 0.1.2

### 修复

- [`e15ac8c`](https://github.com/walnut-admin/walnut-admin/commit/e15ac8c9ff45e3c1b212ecf7eacbf36870d48902) **release** bake 改用 Path context（`source: .`）—— v0.1.0 / v0.1.1 连挂两次的真因

## 0.1.1

### 修复

- [`b53611e`](https://github.com/walnut-admin/walnut-admin/commit/b53611e07bc81833f013d08b07479a9b202f521b) **release** bake 的 dockerfile 改成相对 context 根的路径（v0.1.0 首次发版构建失败）
- [`6d4598b`](https://github.com/walnut-admin/walnut-admin/commit/6d4598b7d9c7f3a02b3a11b486ed3c28fe7bca45) **release** 只改基建的提交不再被当成噪声丢弃 —— 归到 `infra` 桶并按 type 参与发版
- [`d26566b`](https://github.com/walnut-admin/walnut-admin/commit/d26566bd5bc831c2ce4baafdef969f4d5ec8dc9b) **release** 载体包改成真实包名 `@walnut/scripts`（上一版自造的 `infra` 被 pnpm 拒了）

## 0.1.0

### 新功能

- [`b63ec42`](https://github.com/walnut-admin/walnut-admin/commit/b63ec42ad270db58522cf0d1385a432fb94b4175) by @Zhaocl1997 three-repo monorepo merge — Phase 1 complete
- [`5c8fbd8`](https://github.com/walnut-admin/walnut-admin/commit/5c8fbd8eb9f49c7265103d2e5eab2b3ca7046c76) by @Zhaocl1997 **contract** create @walnut/contract, consolidate shared types/constants across frontend and backend
- [`b4db0d2`](https://github.com/walnut-admin/walnut-admin/commit/b4db0d2b34015e55e6dda6a04b88ebdc66a718f9) by @Zhaocl1997 dotenvx encrypted env management + staging->stage unification
- [`11d39f2`](https://github.com/walnut-admin/walnut-admin/commit/11d39f26eff12e32427eea90a85781d397f77841) by @Zhaocl1997 add ai-code-check skill for automated code quality checks
- [`b5438d9`](https://github.com/walnut-admin/walnut-admin/commit/b5438d9d2a39398b0d42cd6c269d3779984916d6) by @Zhaocl1997 add dependency-management skill for pnpm catalog workflow
- [`7727064`](https://github.com/walnut-admin/walnut-admin/commit/77270640f109befd20852a969331635afcbbacf7) by @Zhaocl1997 adopt changesets + git-cliff release pipeline
- [`f00f980`](https://github.com/walnut-admin/walnut-admin/commit/f00f98089af3800384f85cac38802a16842bc20e) by @Zhaocl1997 add turbo boundaries with tag-based architecture enforcement
- [`baf5207`](https://github.com/walnut-admin/walnut-admin/commit/baf52075dc83dd36d146cf16df76998f98509ab6) by @Zhaocl1997 selective barrel exports for all packages, add ADR 0013
- [`04130cf`](https://github.com/walnut-admin/walnut-admin/commit/04130cf295d6bb7acfbade28b4becb5097859f48) by @Zhaocl1997 Step 2.1 — add socket/cookie/token/AES-GCM constants to contract, de-duplicate across FE/BE
- [`dec4619`](https://github.com/walnut-admin/walnut-admin/commit/dec4619e0da22d78f469fc97651fb390bbb4e92d) by @Zhaocl1997 Step 3.4 — add createWalnutStore() factory + Cookie to @walnut/client, admin Cookie re-exports
- [`0261bf1`](https://github.com/walnut-admin/walnut-admin/commit/0261bf184ae59314972b9c805fd37c64856eaed4) by @Zhaocl1997 **contract** 补全路由常量，迁移 admin 硬编码 API 路径
- [`b873b4f`](https://github.com/walnut-admin/walnut-admin/commit/b873b4fc995ce39bfe020bb62c8c8526ffd0f07d) by @Zhaocl1997 **ui** 新增 @walnut/ui 包，迁入 Switch/DynamicTags/TimePicker（POC）
- [`725a0fc`](https://github.com/walnut-admin/walnut-admin/commit/725a0fc1a40ae502d7359c2b7dea125268189a02) by @Zhaocl1997 **tooling** 抽取 @walnut/commitlint-config 与 @walnut/release 包
- [`18c699d`](https://github.com/walnut-admin/walnut-admin/commit/18c699ddfdaa8699dd0d1cdf2e9aa9ea51175ee4) by @Zhaocl1997 **docker** add multi-stage Dockerfile for @walnut/admin with brotli static server
- [`9f75c0e`](https://github.com/walnut-admin/walnut-admin/commit/9f75c0ef8af13968b472f3590e8d4ccf75d03e0d) by @Zhaocl1997 **docker** nginx image with brotli modules (alpine official packages)
- [`599622d`](https://github.com/walnut-admin/walnut-admin/commit/599622d0954cc6051c2bf79c38bbaba624211475) by @Zhaocl1997 **deploy** add docker-compose orchestration with nginx entry (brotli, internal network)
- [`2d820d3`](https://github.com/walnut-admin/walnut-admin/commit/2d820d3c2137926fbf197c25f4615ea38c70104f) by @Zhaocl1997 **deploy** fill real domains (www/api.walnutadmin.com), ignore deploy/env
- [`2c3c604`](https://github.com/walnut-admin/walnut-admin/commit/2c3c6042f89d3d04be2739bc5b5acd665daa2fdb) by @Zhaocl1997 **deploy** 部署后验证（post-verify）——轮询容器日志 + 端到端校验
- [`9100a41`](https://github.com/walnut-admin/walnut-admin/commit/9100a4138cb99f87509895807f34fc87708445e4) by @Zhaocl1997 **tooling** 新增「文档引用」门禁 —— 活文档里的包名与仓库路径必须真实存在
- [`64512cc`](https://github.com/walnut-admin/walnut-admin/commit/64512cc754ca6d3af00f71b782615ebeca9a9f0e) by @Zhaocl1997 **tooling** 文档门禁扩到 markdown 链接 + R11 收尾（又抓出 17 类真失效）
- [`ca07d53`](https://github.com/walnut-admin/walnut-admin/commit/ca07d532bb10416e41e200eed4a5922c36831134) by @Zhaocl1997 **tooling** 新增共享测试预设 @walnut/vitest-config（第 6 个 tooling 包，P3-14）
- [`27b092f`](https://github.com/walnut-admin/walnut-admin/commit/27b092faa080ab1dd2df143fb311ca4fd3ade0af) by @Zhaocl1997 **tooling** 文档代码块门禁落地（F2③）—— 先量后做，把「必须编译」收窄成「必须能解析」
- [`ffb03cb`](https://github.com/walnut-admin/walnut-admin/commit/ffb03cb69f62e31cfdbd856d9e4c0faea488bdd4) by @Zhaocl1997 **tooling** 字数门禁 + 文档架构（F7/F8）+ prepush 长串改成门禁表与并行执行器
- [`3edfa7c`](https://github.com/walnut-admin/walnut-admin/commit/3edfa7c7f42b31ab9ff6164b300d98f15d8dca8d) by @Zhaocl1997 **tooling** turbo 缓存边界门禁 + 三处边界修正
- [`a157e08`](https://github.com/walnut-admin/walnut-admin/commit/a157e08ad960b4b419b1851dcc9f76256fb17b39) by @Zhaocl1997 **tooling** 根级 lint 变成可缓存的 turbo 根任务
- [`da2c36d`](https://github.com/walnut-admin/walnut-admin/commit/da2c36d4d80026ccf148c217d6cf673760242b83) by @Zhaocl1997 **tooling** turbo 升到 2.11.2，拿到本地缓存回收与并发上限
- [`23d63c4`](https://github.com/walnut-admin/walnut-admin/commit/23d63c45a35f30da6fe2971d3fda58051e3169a2) by @Zhaocl1997 **tooling** 接 eslint-plugin-turbo，未声明的环境变量不再被静默剥离
- [`8dfde30`](https://github.com/walnut-admin/walnut-admin/commit/8dfde3056634df76017450d7b9a05057d6134805) by @Zhaocl1997 **tooling** 门禁接线反向断言 + catalog 锁步门禁（A1/A2/A3/A4/B1/B2）
- [`cfb7b57`](https://github.com/walnut-admin/walnut-admin/commit/cfb7b575391b0414d541fd3e6d4ce01cbbe34b02) by @Zhaocl1997 **tooling** 新增入口 nginx 安全响应头门禁（lint:nginx-headers）
- [`6cf07f6`](https://github.com/walnut-admin/walnut-admin/commit/6cf07f60014aa4df7568a38386ed4f20dc11a3a6) by @Zhaocl1997 **tooling** 产物去密体检（lint:dist）
- [`b88227d`](https://github.com/walnut-admin/walnut-admin/commit/b88227d0d035da8d71764f15874e08f4a5d90c50) by @Zhaocl1997 **eslint-config** 两条脚本入口规则（文件头 / 退出码三态）+ 本包第一套测试
- [`b823a01`](https://github.com/walnut-admin/walnut-admin/commit/b823a0116e2adfa552267ce434c0c3a160d56e29) by @Zhaocl1997 **tooling** 源码密钥形态门禁（lint:secrets）—— 被一次真实的 push 拒绝逼出来的
- [`ab240c8`](https://github.com/walnut-admin/walnut-admin/commit/ab240c869695d2b39c6d44417434fed748589f0f) by @Zhaocl1997 **tooling** exports-shape 门禁（lint:exports）+ 对比页状态补齐
- [`cac3590`](https://github.com/walnut-admin/walnut-admin/commit/cac359017cb8424bdfe29c809f170cbaf832abfe) by @Zhaocl1997 **tooling** 新门禁 lint:pre-hooks —— 跑 vite / vue-tsc 的脚本必须先接生成（那次 CI 事故的守卫）
- [`a01d451`](https://github.com/walnut-admin/walnut-admin/commit/a01d45150fdda280b3ce926b82efb112b9153916) by @Zhaocl1997 **tooling** 新增 `lint:dts` —— 手写 .d.ts 关掉 skipLibCheck 查一遍
- [`f0f2636`](https://github.com/walnut-admin/walnut-admin/commit/f0f2636d86b7c7d1783bba4ab241bcbb316348de) by @Zhaocl1997 **tooling** 新增本地规则「注释里不许有 emoji」+ 全仓清理存量
- [`71c8b7c`](https://github.com/walnut-admin/walnut-admin/commit/71c8b7c5e3f07445daba8045bbf858a9e9ce0b7f) by @Zhaocl1997 **tooling** 新增 `pnpm db:seed` —— 初始化数据播种（幂等；app_key 现生成）
- [`8db6801`](https://github.com/walnut-admin/walnut-admin/commit/8db680112af00935ebaf09c43b82c259d1294237) by @Zhaocl1997 **tooling** 新增 `pnpm db:export` + `--with-areas`（seed 数据从此"可再生成"）
- [`970d669`](https://github.com/walnut-admin/walnut-admin/commit/970d669d20fa89a87aa8eaa99865da294220a4b2) by @Zhaocl1997 **tooling** 新增 `pnpm lint:seed` —— 初始化数据的形态门禁（含 12 条反例用例）
- [`7426bfc`](https://github.com/walnut-admin/walnut-admin/commit/7426bfcf4d0068c4fb97feda2e446418231c3192) by @Zhaocl1997 **tooling** 新增 `pnpm lint:emoji` —— 注释里不许有 emoji（跨所有被跟踪文本文件）+ 常驻文档去 emoji
- [`001cc83`](https://github.com/walnut-admin/walnut-admin/commit/001cc831715fb52860b793543571d8026add42b9) by @Zhaocl1997 **tooling** 新增 `pnpm smoke:dist` 产物冒烟（真实浏览器断言已挂载）+ 进 CI
- [`c724f89`](https://github.com/walnut-admin/walnut-admin/commit/c724f89c25e13d9279f81274ae266c58e63c5f45) by @Zhaocl1997 **tooling** `db:seed --admin` —— 在本机建口令凭证，并当场验证登录握手（seed 链路收口）
- [`96c2143`](https://github.com/walnut-admin/walnut-admin/commit/96c214336c22fb4f1c51b5fa5f2f4272f7ab7e2d) by @Zhaocl1997 **tooling** `pnpm seed:pack` + 随 Release 发布初始化数据资产
- [`b287256`](https://github.com/walnut-admin/walnut-admin/commit/b287256a3df31b1c247fbf02d0807e4695383684) by @Zhaocl1997 **deploy** 首次部署注入参考数据（默认关闭的开关；只插不改）+ 部署侧文档

### 修复

- [`b6cd90c`](https://github.com/walnut-admin/walnut-admin/commit/b6cd90c1a8bea4128e85ea8672c4300d36efa5e2) by @Zhaocl1997 root tsconfig no longer extends ESM base — removes CJS/ESM architecture confusion
- [`f4936e8`](https://github.com/walnut-admin/walnut-admin/commit/f4936e8c21aa2250a663d76a8d786a1aae3190af) by @Zhaocl1997 default 'pnpm dev' to admin-only, remove vestigial tsconfig paths
- [`576964d`](https://github.com/walnut-admin/walnut-admin/commit/576964d1002b07c33237adda15e1b1251964f851) by @Zhaocl1997 **eslint** move @antfu/eslint-config to catalog, declare in all consumers
- [`4a21e4f`](https://github.com/walnut-admin/walnut-admin/commit/4a21e4f52775e4530ac2b007c2c4592aff2dcaa7) by @Zhaocl1997 limit lint:root scope to root files, remove deprecated hoisting
- [`5fab583`](https://github.com/walnut-admin/walnut-admin/commit/5fab583a8800fe4f0eb72f739d4af7390af99cf0) by @Zhaocl1997 align barrel exports + eslint-config deps with restructured packages
- [`7026428`](https://github.com/walnut-admin/walnut-admin/commit/7026428e534ddf55503b9520e7573737e58a0bb0) by @Zhaocl1997 add VITE_* env tracking to turbo.json, document toolchain divergence as ADR 0012
- [`269b88a`](https://github.com/walnut-admin/walnut-admin/commit/269b88a86f8db660f1da315e8e601e5a5a755ff5) by @Zhaocl1997 resolve remaining type errors after contract consolidation
- [`99e6170`](https://github.com/walnut-admin/walnut-admin/commit/99e6170d7d6c96676456a87b479bea1b3570aacb) by @Zhaocl1997 resolve remaining lint/boundary issues, update ADR docs
- [`30b5f14`](https://github.com/walnut-admin/walnut-admin/commit/30b5f14ad93a3a40f8fed046deb90a91e8210abc) by @Zhaocl1997 replace deep node_modules/zod import with @standard-schema/spec
- [`e6b8d03`](https://github.com/walnut-admin/walnut-admin/commit/e6b8d03542f679a15b9a6e151a93de7cad134673) by @Zhaocl1997 **build** 修复 admin 构建阻塞（lru-cache override、optimizeDeps）
- [`7922dcd`](https://github.com/walnut-admin/walnut-admin/commit/7922dcd84aefbaa8341868689bb78716b808cf55) by @Zhaocl1997 **admin** 修复 ~build 失效 import 与既有类型错误
- [`395a5a9`](https://github.com/walnut-admin/walnut-admin/commit/395a5a992ebabab4ed19024d531e5fa37b39125b) by @Zhaocl1997 **deploy** proxy /api to versioned backend route, enable brotli, align env mount & healthcheck
- [`134f057`](https://github.com/walnut-admin/walnut-admin/commit/134f0577fe9f4779b7f9ed1679b40aceb771f8ce) by @Zhaocl1997 **admin** enable brotli precompression, fix server prod paths, update env docs
- [`978e19d`](https://github.com/walnut-admin/walnut-admin/commit/978e19dcc31711eda6497a6c070a1a2ea8065a5d) by @Zhaocl1997 **deploy** switch TCR namespace to tron1997
- [`4dd67a3`](https://github.com/walnut-admin/walnut-admin/commit/4dd67a3af8ababb78df9252e6bcc22c024f3044d) by @Zhaocl1997 **docker** build nginx image from alpine repo (same-source nginx + brotli module)
- [`d0ac65b`](https://github.com/walnut-admin/walnut-admin/commit/d0ac65b0a0702d67ea71955930bffbdd52aedb5f) by @Zhaocl1997 **server** 清理 jest 残留依赖并修复 vitest 测试链路
- [`7ddd908`](https://github.com/walnut-admin/walnut-admin/commit/7ddd908c85d932a48597b4ce9ce4daa64320ad81) by @Zhaocl1997 **docker** skip manual brotli load_module when package auto-loads
- [`2a3d734`](https://github.com/walnut-admin/walnut-admin/commit/2a3d734e709e443ef7eac1e950692ced426bab08) by @Zhaocl1997 **docker** 前端镜像构建允许 env-local 进入构建上下文
- [`c27cc39`](https://github.com/walnut-admin/walnut-admin/commit/c27cc39f86d2473a6313513bc6ddfa8be8372443) by @Zhaocl1997 **deploy** 域名统一为 walnut-admin.com，证书改 .pem 命名并忽略 certs 私钥
- [`b6ac29a`](https://github.com/walnut-admin/walnut-admin/commit/b6ac29ae4abc0e0339725814efefed0c61a59fb2) by @Zhaocl1997 **server** setup-env 纳入基础 .env 加密，修复 CI 构建缺变量
- [`56a5f5b`](https://github.com/walnut-admin/walnut-admin/commit/56a5f5bed58fc4a7b92dc92bf9fe9b9f6e0fa8ae) by @Zhaocl1997 **admin** 修正 naive-ui Scrollbar 深路径导入大小写，修复 Linux CI 构建
- [`e2a3dfc`](https://github.com/walnut-admin/walnut-admin/commit/e2a3dfc0274c10b039745c93c2253b9de3d5a04f) by @Zhaocl1997 **deploy** 部署脚本补 set -e、服务器端 TCR 登录与健康检查
- [`5214952`](https://github.com/walnut-admin/walnut-admin/commit/5214952eb8e614aad233d4028fd431bd5fc5c186) by @Zhaocl1997 **turbo** add missing preview task definition
- [`19031bd`](https://github.com/walnut-admin/walnut-admin/commit/19031bd15b9a1287a193340ba189ca71662d1ac3) by @Zhaocl1997 **deploy** 修 actionlint shellcheck 报的 SC2086（$REGISTRY 未加引号）
- [`3e9d34b`](https://github.com/walnut-admin/walnut-admin/commit/3e9d34b61487e9cb6e05e003b6052251d066acca) by @Zhaocl1997 **release** 归属表里的幽灵包 `@walnut/tooling` + 补上该模块缺失的测试守卫
- [`6fdd679`](https://github.com/walnut-admin/walnut-admin/commit/6fdd6795811a2874777de4d6652e86fb72fdc864) by @Zhaocl1997 **server** staging 构建落到独立的 dist-stage（P3-22）
- [`730e759`](https://github.com/walnut-admin/walnut-admin/commit/730e759c2d3be90dd6fa010dd45287d4c4681dca) by @Zhaocl1997 **tooling** 把 NODE_ENV 移出缓存哈希（可见但不参与）
- [`00ff6c4`](https://github.com/walnut-admin/walnut-admin/commit/00ff6c470228c67fdf37fb4a11b681fbc36df32f) by @Zhaocl1997 **deploy** 入口 nginx 补齐安全响应头，post-verify 逐域名核实
- [`001fbfb`](https://github.com/walnut-admin/walnut-admin/commit/001fbfb2a570ff4919b55f3da0d80b2cae0d0a8c) by @Zhaocl1997 **admin** 恢复被误清空的 types/components.d.ts（上一提交 git add -A 带进去的）
- [`7271d3b`](https://github.com/walnut-admin/walnut-admin/commit/7271d3b1451332bdf4dda0a47729de80a439f119) by @Zhaocl1997 **pnpm** publicHoistPattern 补 3 个上游漏声明的运行时依赖（后端启动挂在引导阶段）
- [`2174147`](https://github.com/walnut-admin/walnut-admin/commit/2174147c2887e1b6954874d7c480cc49fb4a0182) by @Zhaocl1997 **admin** dev 下 GA_ID / GOOGLE_CLIENT_ID 允许不配（插件对「键不存在」是硬报错）
- [`98423b5`](https://github.com/walnut-admin/walnut-admin/commit/98423b55a8fc9678c25fbdba85c299431b23a355) by @Zhaocl1997 **admin** 两个 unplugin 的 dts 移出跟踪面（生成物不该被 git 追踪）
- [`e51d341`](https://github.com/walnut-admin/walnut-admin/commit/e51d341a832060170ab79faabb07ff2a1e4c7862) by @Zhaocl1997 **admin** 生成物改成每个 vite / vue-tsc 入口前都生成（CI 的 Build admin 因此挂过一次）
- [`51e6f4a`](https://github.com/walnut-admin/walnut-admin/commit/51e6f4ae197395a2e1e2fd983c904bd0f86e8d3a) by @Zhaocl1997 **admin** 没配 VITE_GOOGLE_CLIENT_ID 时跳过 Google 插件注册
- [`1e5b2e6`](https://github.com/walnut-admin/walnut-admin/commit/1e5b2e6c1692224e0db2cb1b02b4d49f702a131a) by @Zhaocl1997 **tooling** pre-commit 的 lint-staged 大提交必挂（补 --max-arg-length）
- [`62b5e94`](https://github.com/walnut-admin/walnut-admin/commit/62b5e94ed09063bfb4078bf3c9093c96053db441) by @Zhaocl1997 **admin** checker 的 eslint watchPath 指向不存在的目录（dev 里 lint 是假绿）
- [`d4089e3`](https://github.com/walnut-admin/walnut-admin/commit/d4089e3254de4b0379cd8446a467ae641cc74932) by @Zhaocl1997 **tooling** lint 的 --concurrency=auto 换成固定 4（12 worker 偶发 0xC0000005）
- [`c22d925`](https://github.com/walnut-admin/walnut-admin/commit/c22d925b3222d35f7f9f5e3976e77b80db8827d8) by @Zhaocl1997 **admin** 修掉 16 处被 skipLibCheck 藏住的手写 .d.ts 问题
- [`d32982b`](https://github.com/walnut-admin/walnut-admin/commit/d32982b967f77b404740659b049c478a084115fd) by @Zhaocl1997 **admin** 移除 window.echarts 隐式全局（拆掉 UMD/ESM 双身份那道墙）
- [`ac21804`](https://github.com/walnut-admin/walnut-admin/commit/ac2180463639372bf38a3a155a2c7fda766bfb73) by @Zhaocl1997 **admin** 启动序列容错 —— 关键步给错误屏、可降级步给提示（V4）
- [`a841b9d`](https://github.com/walnut-admin/walnut-admin/commit/a841b9d019222ff1db80a873f80307742fde80ed) by @Zhaocl1997 **admin** 生产构建产物跑不起来 —— `resolve.conditions` 抹掉了 Vite 默认条件（V13）
- [`ce60ac0`](https://github.com/walnut-admin/walnut-admin/commit/ce60ac0097864560cd84010999a06f6c27ea60ce) by @Zhaocl1997 **tooling** 规则误伤版权符号 —— 豁免 © ® ™ 并恢复被改掉的 JSDoc

### 性能

- [`022c60c`](https://github.com/walnut-admin/walnut-admin/commit/022c60c51b6fdefe6f6ccc8bad3e30815048a770) by @Zhaocl1997 **turbo** adopt $TURBO_DEFAULT$ microsyntax for all task inputs
- [`6ad21c7`](https://github.com/walnut-admin/walnut-admin/commit/6ad21c7a865396dbefdc4591a70ec9eb38976afa) by @Zhaocl1997 **deploy** docker 构建接入 buildx gha 缓存，依赖安装层跨运行命中

### 重构

- [`7f58970`](https://github.com/walnut-admin/walnut-admin/commit/7f589701e8a32cb2df5db7471058ce83dc6caf21) by @Zhaocl1997 remove empty stub packages and orphan tsconfig, add turbo test task
- [`140e94e`](https://github.com/walnut-admin/walnut-admin/commit/140e94e12ee097bd91bd04f8a8baff339de56397) by @Zhaocl1997 **tsconfig** root tsconfig.json extends base, eliminate duplication
- [`ba837ab`](https://github.com/walnut-admin/walnut-admin/commit/ba837abd05b6877ca37fbfc35fb97abc495da102) by @Zhaocl1997 **shared** convert ambient .d.ts globals to explicit modules
- [`5b60b02`](https://github.com/walnut-admin/walnut-admin/commit/5b60b0257095260a47ed78abf5139eaca9c3c188) by @Zhaocl1997 **skills** 整合 skill 到 .claude/skills/，中文化并精简为约束型
- [`bfa000d`](https://github.com/walnut-admin/walnut-admin/commit/bfa000d6185048cabf01a5f83295b6b4291db15f) by @Zhaocl1997 **packages** restructure monorepo packages — honest naming, clean separation
- [`94ee4c7`](https://github.com/walnut-admin/walnut-admin/commit/94ee4c7050147e9046ed00f1c2e548080fb9674d) by @Zhaocl1997 **server** extract shared tsconfig.lib.base.json, remove tsconfig.schema.json
- [`c1f2c8a`](https://github.com/walnut-admin/walnut-admin/commit/c1f2c8adef9cecc129fc9020dd82010efbd433f2) by @Zhaocl1997 **lint** extract shared @walnut/eslint-config package, add curated barrel exports
- [`dd7a25c`](https://github.com/walnut-admin/walnut-admin/commit/dd7a25c8fd1cf112269ea1490112b3d86178b126) by @Zhaocl1997 direct contract consumption — remove server wrapper layers and admin indirect imports
- [`2f8cb86`](https://github.com/walnut-admin/walnut-admin/commit/2f8cb86e9a946ae92b5d7fd08f556091b581f9f2) by @Zhaocl1997 **release** 接入 changelog-github per-package CHANGELOG，移除 git-cliff 并统一 repository
- [`1dc9e10`](https://github.com/walnut-admin/walnut-admin/commit/1dc9e100e6331e709a99d99c9aac3a13295950c8) by @Zhaocl1997 **server** remove env template dirs, keep env-encrypted (comments as template) + env-local
- [`67e74e8`](https://github.com/walnut-admin/walnut-admin/commit/67e74e8989b69e4c3737c31d851ee21d5c94b168) by @Zhaocl1997 **admin** 368 个文件补显式 import（移除 unplugin-auto-import 第 1 步）
- [`a52d559`](https://github.com/walnut-admin/walnut-admin/commit/a52d559f02a70310edaf4bcb575c3e66d478033a) by @Zhaocl1997 **admin** 摘掉 unplugin-auto-import 插件与生成物清理

### 回滚

- [`b102d7a`](https://github.com/walnut-admin/walnut-admin/commit/b102d7adc7f95f79ec2c612f84cbe8de345ef207) by @Zhaocl1997 remove ci.yml — maintainer doesn't want CI in current single-dev workflow
