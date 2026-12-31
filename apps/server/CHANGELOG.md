# @walnut/server

## 0.4.5

### 修复

- [`900ba28`](https://github.com/walnut-admin/walnut-admin/commit/900ba28d28dedf3c77b76ce506a07e27d197d7e8) by @Zhaocl1997 **server** 新增 #38 legacy realm 前向收敛迁移并登记已评审 DML 例外
- [`e9a4e6f`](https://github.com/walnut-admin/walnut-admin/commit/e9a4e6f34c535af1ea399adef20f2c1ed930df3f) by @Zhaocl1997 **server** 将 legacy realm 迁移集成测试接入 test:security 清单

## 0.4.3

### 新功能

- [`e86a506`](https://github.com/walnut-admin/walnut-admin/commit/e86a506cea2a9d76e8756551ca1b4178273adc0b) by @Zhaocl1997 **server** 迁移链重写为最终结构并归一种子数据
- [`0d6a5d0`](https://github.com/walnut-admin/walnut-admin/commit/0d6a5d00f07432f2994de1d06bb868fc65cf9fed) by @Zhaocl1997 **server** 准入、授权与会话内核统一
- [`cda5e9e`](https://github.com/walnut-admin/walnut-admin/commit/cda5e9ecb40948a7430baf245d417d9814b04129) by @Zhaocl1997 **server** API 模块、准入清单与 openapi 产物同步统一模型

### 修复

- [`258342d`](https://github.com/walnut-admin/walnut-admin/commit/258342dc1d3dbd0315ff15698f947553f5e26d3c) by @Zhaocl1997 **server** 设备接口移除角色门后重导 openapi.json
- [`455973d`](https://github.com/walnut-admin/walnut-admin/commit/455973dc2da2530db2229c7bb0bc51d16eaf7d6c) by @Zhaocl1997 **server** 设备接口移除角色门后重导准入清单
- [`9a88a97`](https://github.com/walnut-admin/walnut-admin/commit/9a88a979f06839132ff6c2b17761d3cf3ad2d56f) by @Zhaocl1997 **server** 认证审计空 userId 归一为 null，修复 OPAQUE 失败路径 50000
- [`96a48df`](https://github.com/walnut-admin/walnut-admin/commit/96a48dfc474410be68aaf465b896f3aa1ca7c741) by @Zhaocl1997 **server** 适配 Oxlint 类型感知与采纳规则并同步准入清单

### 性能

- [`81d32a2`](https://github.com/walnut-admin/walnut-admin/commit/81d32a273d07e4f13ecc92e8e684968553136a55) by @Zhaocl1997 **server** 按可用并行度自适应限制 Vitest worker 上限
- [`bbeab45`](https://github.com/walnut-admin/walnut-admin/commit/bbeab45917be465086cc3c03ca4f3be7229eb304) by @Zhaocl1997 **server** 新增本地 roundNumber 替代 mathjs round

## 0.4.2

### 修复

- [`9151c24`](https://github.com/walnut-admin/walnut-admin/commit/9151c24c0963a8a521d2cdb1a89d110b695b5f1a) by @Zhaocl1997 **tooling** sync param decorator order to ParamUuid

## 0.4.1

### 新功能

- [`389afcc`](https://github.com/walnut-admin/walnut-admin/commit/389afccef25183f51b01c9f154137654203eafe7) by @Zhaocl1997 **server** unify TOTP self-service, open shared capabilities and repair journey auth

### 修复

- [`a799a0e`](https://github.com/walnut-admin/walnut-admin/commit/a799a0e8e25651042334fbc724477980237546ea) by @Zhaocl1997 **e2e** include sign/crypto SDK dists in nightly stage bundle
- [`66bba44`](https://github.com/walnut-admin/walnut-admin/commit/66bba440525eac9a53efeff98d1cfb16e3d05a71) by @Zhaocl1997 **contract** align policy-center mutation wire schema and add parity drift gate
- [`86bdea1`](https://github.com/walnut-admin/walnut-admin/commit/86bdea1a2a73708fef4ae55a6198ae5e47b1ce07) by @Zhaocl1997 **server** satisfy lint rules in shared-access tests and ali policy

## 0.4.0

### 新功能

- [`cc80f63`](https://github.com/walnut-admin/walnut-admin/commit/cc80f6363f99d560a00cd196d5d788ae813891a8) by @Zhaocl1997 **scripts** add db:auth-readiness production gate
- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`5e674da`](https://github.com/walnut-admin/walnut-admin/commit/5e674da7f36ccd9a4d4ffb1ef2d6e8b98da5c7e1) by @Zhaocl1997 **server** response signing v3, SignGuard split and MFA login fix
- [`f73cfe6`](https://github.com/walnut-admin/walnut-admin/commit/f73cfe678d500f2f4288027e3ba10db3726714d6) by @Zhaocl1997 **server** remove signing legacy, integrate device SDK and add docs norms
- [`6e9e1c1`](https://github.com/walnut-admin/walnut-admin/commit/6e9e1c1fe9849bc0ca11d5f3c87e1e7b2d623c7b) by @Zhaocl1997 **admin** integrate error presentation and device-block UX across three surfaces
- [`452f51b`](https://github.com/walnut-admin/walnut-admin/commit/452f51b5aa2e37cd82ac1d366dd08289379e4d90) by @Zhaocl1997 **security** make request and response signing v3-only
- [`2dbec92`](https://github.com/walnut-admin/walnut-admin/commit/2dbec927d381658a82bd5c32b06446e8a9c180ca) by @Zhaocl1997 **security** complete v3-only migration, evidence and docs

### 修复

- [`0373d9d`](https://github.com/walnut-admin/walnut-admin/commit/0373d9d6532b960e531c1282dc3d8db48537d5ad) by @Zhaocl1997 **miniapp** sync v3 review fixes and Round12 validation formatting
- [`28bcbe2`](https://github.com/walnut-admin/walnut-admin/commit/28bcbe2ea1c5b07a90eaf49b0e9c72d84b374f84) by @Zhaocl1997 **contract** refresh i18n type coverage for v3 error codes
- [`2403c1a`](https://github.com/walnut-admin/walnut-admin/commit/2403c1ad0e2b8fdb041d4e9e4b1037e1bd108c76) by @Zhaocl1997 **server** avoid object spread in map for oxlint
- [`da839b8`](https://github.com/walnut-admin/walnut-admin/commit/da839b8552a033d7211efd2433153f64971eeec7) by @Zhaocl1997 **contract** regenerate OpenAPI for MFA-free session-key status
- [`bdfbb98`](https://github.com/walnut-admin/walnut-admin/commit/bdfbb98089430f4f61243a4ac2d2dea2fbc96e45) by @Zhaocl1997 **server** allow native refresh origin for revoked token reasons
- [`c1ca941`](https://github.com/walnut-admin/walnut-admin/commit/c1ca941586937ed055ea62672c9ed463bc68edfb) by @Zhaocl1997 **admin** seed roles count header and localize lock page copy
- [`57c853c`](https://github.com/walnut-admin/walnut-admin/commit/57c853cb6204ccedbbeadbd0a8e7ffdc1824ff70) by @Zhaocl1997 **admin** preserve session-end reason and heal first aes-key 40012
- [`ee441ca`](https://github.com/walnut-admin/walnut-admin/commit/ee441cac1e7e74650ff4c9b7fae4e492b83232cb) by @Zhaocl1997 **session-key** reconcile before 40125 heal across clients
- [`3a31cde`](https://github.com/walnut-admin/walnut-admin/commit/3a31cded258a02e93d79de0e5a12307686303d18) by @Zhaocl1997 **identity** avoid lost update in concurrent role switches
- [`fc50f5b`](https://github.com/walnut-admin/walnut-admin/commit/fc50f5bf896d19f9e8a8ff514158522fae79a723) by @Zhaocl1997 **server** adapt i18n types and dependency configs for Renovate bump
- [`fef4462`](https://github.com/walnut-admin/walnut-admin/commit/fef446268b4aff59ef38c4fb9f252c171c92fd39) by @Zhaocl1997 **scripts** satisfy new oxlint correctness rules

## 0.3.2

### 修复

- [`92b8f42`](https://github.com/walnut-admin/walnut-admin/commit/92b8f42357a5eef21bafb048330871311229d510) by @Zhaocl1997 harden round10 e2e, bootstrap diagnostics and post-verify

## 0.3.1

### 新功能

- [`5fe6c12`](https://github.com/walnut-admin/walnut-admin/commit/5fe6c1240261370a8b7c760b6f6b2b1aa90edef6) by @Zhaocl1997 **server** close round8 signing residuals and sunset sign v1

### 修复

- [`3082af9`](https://github.com/walnut-admin/walnut-admin/commit/3082af9ccaab6506e4b318f93b0732c269aa86ff) by @Zhaocl1997 **server** scope reauth proof to no-step-up accounts and refine sign metrics

## 0.3.0

### 新功能

- [`4385b7e`](https://github.com/walnut-admin/walnut-admin/commit/4385b7e703f850dec1882f23812122eb0a6c098c) **server** reconcile seed permissions and auth signup defaults
- [`53fbd8c`](https://github.com/walnut-admin/walnut-admin/commit/53fbd8c54e3b2a99dab0e4548cfd540bf1f6d865) **server** store throttler counters in shared Redis
- [`3a3af38`](https://github.com/walnut-admin/walnut-admin/commit/3a3af38e3103584b3d490f7425c36e2cdf3b85ab) **server** manage WebAuthn credentials with session-scoped MFA proof
- [`f465f00`](https://github.com/walnut-admin/walnut-admin/commit/f465f005b5ed455e82cd761ba34b8acf5c6abd17) **admin** add WebAuthn credential and session device management
- [`55c6505`](https://github.com/walnut-admin/walnut-admin/commit/55c65056ee991bbd2a0b53ce84b705806e18b529) **server** add MFA verification outcome metrics
- [`732a62c`](https://github.com/walnut-admin/walnut-admin/commit/732a62cf94650255a12e443d30b9ea53e674ed57) **server** add auth policy resolver and app-only self registration
- [`5f83ad9`](https://github.com/walnut-admin/walnut-admin/commit/5f83ad97ff4bdb997b2f89adc4d57310b99d6d5c) **server** add client policy channels and unified auth capabilities
- [`6c75064`](https://github.com/walnut-admin/walnut-admin/commit/6c75064b35323e0a3fe2a07aa9ba17ae64ad1226) **server** enable multi-client web clients and login entry policy
- [`70cebb8`](https://github.com/walnut-admin/walnut-admin/commit/70cebb816ef70afbcf0038def8fee896d4c288c1) **server** support neutral QR tickets with same-account confirmation
- [`f869c41`](https://github.com/walnut-admin/walnut-admin/commit/f869c41ed93db10e0e361378e2a71aff264e4ba9) **admin** drive login by capabilities and add app self-service
- [`c6dc774`](https://github.com/walnut-admin/walnut-admin/commit/c6dc774fe65e8f764f5b1bdf07b157eee562a185) **server** require standard CAP for desktop and mobile app
- [`fe9e4d6`](https://github.com/walnut-admin/walnut-admin/commit/fe9e4d6399df12c545a8e15cf7a788c64b950d6c) **server** unify OPAQUE login and hard cut legacy app passwords
- [`37e7076`](https://github.com/walnut-admin/walnut-admin/commit/37e707645caf7853820ce1624ecaa363252e9070) **admin** use unified OPAQUE and add self-service password flows
- [`edc79ab`](https://github.com/walnut-admin/walnut-admin/commit/edc79ab7f9be9027fb1bf67eb249705531ea8b1f) **server** enable miniapp wasm CAP and unified opaque auth
- [`07f9f23`](https://github.com/walnut-admin/walnut-admin/commit/07f9f23856d840871c54a65aac73c4ee4c1852fc) **server** add policy center v1 backend and revision storage
- [`9cfebc3`](https://github.com/walnut-admin/walnut-admin/commit/9cfebc3298eab277aa7ede8fce41fc01412f6ae8) **server** migrate app setting policies into policy center
- [`5b2a75b`](https://github.com/walnut-admin/walnut-admin/commit/5b2a75ba44c220d4c8026b5cb815dda20b64fc7a) **server** add policy center runtime semantics and consumers
- [`c3aca83`](https://github.com/walnut-admin/walnut-admin/commit/c3aca83ccdc7201e006ccb513bb1b2e38ebf3930) **server** add multi-instance shared state and observability
- [`3ab5440`](https://github.com/walnut-admin/walnut-admin/commit/3ab54406f1beb93d5f1639d5d52f0c326ab159b2) **server** enable account identity linking, mfa, and profile
- [`18c1eac`](https://github.com/walnut-admin/walnut-admin/commit/18c1eaca2825efcdf31f5e4b5ebc012211ffa830) **server** add TOTP replay protection and backup-code regeneration
- [`9fc6419`](https://github.com/walnut-admin/walnut-admin/commit/9fc6419e3b8837cf8ba1c32f6f42198e2542b4e3) **server** add TOTP bind replay protection and concurrent bind uniqueness
- [`fea45ad`](https://github.com/walnut-admin/walnut-admin/commit/fea45ad7377d6af3f7dddca3b5fa5503d029ff58) **deploy** harden monitoring alerts, worker heartbeat, and nginx SSE routing
- [`fccd148`](https://github.com/walnut-admin/walnut-admin/commit/fccd148507be5276680f913802c4002c9f756041) **tooling** add Demo-Prod data plane and deterministic demo dataset
- [`69f497f`](https://github.com/walnut-admin/walnut-admin/commit/69f497fe292d439a0893168b036a69e2ce8765f0) **sign-sdk** add multi-end request signing SDK and pilot integrations
- [`4dda3c3`](https://github.com/walnut-admin/walnut-admin/commit/4dda3c3135ccac8ef98077940a9e02776dd1cfb7) **sign-sdk** merge multi-end request signing SDK pilot
- [`a36bbaa`](https://github.com/walnut-admin/walnut-admin/commit/a36bbaa2d76ba0d641514db01a941b7be282a7ca) **sign-sdk** fold native key id into X-Sign v1 envelope
- [`1e09360`](https://github.com/walnut-admin/walnut-admin/commit/1e0936069a2302fb1395d7427a1adca9c3da8191) **contract** default same-client login to replace old session
- [`356ed89`](https://github.com/walnut-admin/walnut-admin/commit/356ed89a6df5a55e6c5c820d823475a657e9da9f) **server** unify per-session sessionExportKey across login methods and clients
- [`2709b30`](https://github.com/walnut-admin/walnut-admin/commit/2709b306c28ed4c3c90b155872ba6bfcd29ef621) **server** share access-gated endpoints across admin and app
- [`674037e`](https://github.com/walnut-admin/walnut-admin/commit/674037e53dd43f5ee579ad2a756333ba77d4fe26) **server** switch native signing to browser-only PoP channel
- [`82e39a0`](https://github.com/walnut-admin/walnut-admin/commit/82e39a018b2ab4746ec24a3ee16131bee97198c0) **sign-sdk** add sign v2 protocol across four ends and guard
- [`435ba90`](https://github.com/walnut-admin/walnut-admin/commit/435ba90d40a98e4b885684602d75c4fab9ed68d0) **server** require old-key proof for sign rotation and add secure reset (R2-B)
- [`9e3b0ee`](https://github.com/walnut-admin/walnut-admin/commit/9e3b0eeeb0d5b4ff3c921ff3e1158fc445fb97de) **server** high-value response signing (X-Response-Sign) with fail-closed client verify
- [`1f06018`](https://github.com/walnut-admin/walnut-admin/commit/1f06018bbbb3ac33634454bf6a580f1d69faf147) **sign-sdk** add sign v2 protocol across four ends and guard
- [`8a04d70`](https://github.com/walnut-admin/walnut-admin/commit/8a04d70cf94779c32c73911f78888aae7e09fedd) **server** one-time sensitive step-up tickets replace device grant

### 修复

- [`ba522eb`](https://github.com/walnut-admin/walnut-admin/commit/ba522ebbe6ba5a9e8cdf6812f441d874d08ad806) **server** harden admission policy reads and production observe guard
- [`d1d4a18`](https://github.com/walnut-admin/walnut-admin/commit/d1d4a1830598384c8a878ec5c9627048a570e96e) **server** enforce trusted-carrier OTP signup and abuse limits
- [`0dd8d5b`](https://github.com/walnut-admin/walnut-admin/commit/0dd8d5b00abbb584e3a83fd246d13c0e34891d69) **server** enforce login identity status and password reset normalization
- [`c61c1da`](https://github.com/walnut-admin/walnut-admin/commit/c61c1da46e49225b20501ef4e9ace4dcfe16084c) **server** harden WeChat identity checks and session revocation
- [`8436059`](https://github.com/walnut-admin/walnut-admin/commit/8436059cb78a4f8837ceaa545250159660cc2428) **server** restrict self-service profile fields and sync artifacts
- [`be48487`](https://github.com/walnut-admin/walnut-admin/commit/be48487097449011d89d7c8d4a7a78b0b85f3229) **server** make OAuth and Google login transactional with identity checks
- [`bc61e20`](https://github.com/walnut-admin/walnut-admin/commit/bc61e202e23b6d48c08fd3c5ce73375c85e1302f) **server** enforce effective roles, role writes and menu cache invalidation
- [`0160c8c`](https://github.com/walnut-admin/walnut-admin/commit/0160c8c19e1fd4d00f2100060681f94fca0d1b9e) **server** harden client policy admin and runtime checks
- [`61f718b`](https://github.com/walnut-admin/walnut-admin/commit/61f718be422289eb76298c9e32548d1f9f389a1f) **server** bind refresh to auth sessions and serialize revocations
- [`adac9d6`](https://github.com/walnut-admin/walnut-admin/commit/adac9d64ac4162feaee7e7fa6a5b6917b6615750) **server** compensate partial token issuance failures
- [`a905414`](https://github.com/walnut-admin/walnut-admin/commit/a90541415c67305b59b15569134c7f207ffed883) **server** align risk identifiers and scrub failed-login keys
- [`d22b615`](https://github.com/walnut-admin/walnut-admin/commit/d22b6158b7d547a2704eb1a4541314a7cb104a62) **server** avoid phantom monitor rows on pre-device heartbeats
- [`5bb3cba`](https://github.com/walnut-admin/walnut-admin/commit/5bb3cba547ef8b46bdeb0b174028468eef991b1c) **server** gate CAP and lock device ids by trusted channel
- [`1957ed2`](https://github.com/walnut-admin/walnut-admin/commit/1957ed2c888013f7a9dde8910c5218afa9f15465) **server** use exact prefix for auth capabilities controller
- [`119b223`](https://github.com/walnut-admin/walnut-admin/commit/119b223e5a22ecf2357dc884838f4257319ee89c) **server** harden session maintenance and policy residuals
- [`9d225a2`](https://github.com/walnut-admin/walnut-admin/commit/9d225a2e9e5f9233be9772321aa05fc7828ee445) **server** fail-closed policy cache, projection, and functional guards
- [`b4bdbc5`](https://github.com/walnut-admin/walnut-admin/commit/b4bdbc5baa9e7e39e8408140e5ceb341b800c542) **server** harden identity OTP, keep-one login methods, and signout native proof
- [`1467863`](https://github.com/walnut-admin/walnut-admin/commit/1467863e26c4007d74d049d6e0f49aea68c9a1e1) **server** harden Redis, event bus, CAP, opaque, role memo, and after-commit hooks
- [`65f8929`](https://github.com/walnut-admin/walnut-admin/commit/65f8929828f89fc4eb74872ac7324d8a9f094c41) **server** harden IP blacklist concurrency and session maintenance convergence
- [`a07cc84`](https://github.com/walnut-admin/walnut-admin/commit/a07cc84c0c16613f72e5dbdbc3264aa838c1735c) **server** accept Socket.IO auth payload in handshake middleware
- [`15b9b4a`](https://github.com/walnut-admin/walnut-admin/commit/15b9b4ab0bb46b1df8c497f4c5fe94cfdb13b21c) **server** harden auth fail-closed paths and production admission
- [`1c66e2a`](https://github.com/walnut-admin/walnut-admin/commit/1c66e2aa15fc2f850cde5fb04708c53f62c51777) **server** fail closed auth policy, MFA and OTP capability decisions
- [`e317ded`](https://github.com/walnut-admin/walnut-admin/commit/e317ded20a059a68d6ac9355f00429e8af83ad73) **server** bind QR login trust checks to device and account
- [`4ce687a`](https://github.com/walnut-admin/walnut-admin/commit/4ce687acb8c1fb6a28ba502c8dc5a3d574d26731) **contract** expose native sign headers in the CORS allowlist
- [`c845086`](https://github.com/walnut-admin/walnut-admin/commit/c845086349cbff139f68d7c46516564f3c24880c) **server** auto-extend and safely release risk locks
- [`8c07469`](https://github.com/walnut-admin/walnut-admin/commit/8c07469f043f7d957afc584608cdc57455908737) **server** format auth sources and refresh admission manifest
- [`db63f9b`](https://github.com/walnut-admin/walnut-admin/commit/db63f9b4314a4cce4287b9ce37fcf58df70057b1) **pnpm** roll back nestjs-i18n to 10.6.0 after startup DI break
- [`e5477cd`](https://github.com/walnut-admin/walnut-admin/commit/e5477cdc4e6b8ea951177029e50daed1b10b0d53) **server** stop monitor heartbeat conflicts and close audit gaps
- [`a7a59a4`](https://github.com/walnut-admin/walnut-admin/commit/a7a59a48359ee3b56d92d6e165d97f2b4cb59391) **server** redact sign cache secrets from debug logs
- [`1b48d4f`](https://github.com/walnut-admin/walnut-admin/commit/1b48d4f07151f7e4d58fd910e53ecab1cfd7573b) **server** drop monitor visitor unique index
- [`5dba86a`](https://github.com/walnut-admin/walnut-admin/commit/5dba86a7d4730c810fd6303c6ccc20d663a4c8d3) **auth** audit desktop device login intent lifecycle
- [`8de04de`](https://github.com/walnut-admin/walnut-admin/commit/8de04de2d4cd8830b0f8d7a1c8ba5cc2ac784d2e) **sign-sdk** align wire body/query signing across clients
- [`eb2259d`](https://github.com/walnut-admin/walnut-admin/commit/eb2259daaab1d4b2039917b6cd9e519049cc50b3) **sdk** reconcile round5 audit fixes with bundle verification
- [`2d0f8b1`](https://github.com/walnut-admin/walnut-admin/commit/2d0f8b169e8ce3c524c8cc7b84941d1d0f79d590) **server** restrict RSA handshake endpoints to web and desktop clients
- [`34c4890`](https://github.com/walnut-admin/walnut-admin/commit/34c4890a8a7e404dc3754dc4e010d85f406479ee) **server** enforce strict request envelopes for lock password fields
- [`2400137`](https://github.com/walnut-admin/walnut-admin/commit/2400137df2dc555c4cb055b5ceff164673cebf69) **server** require proof of possession for signing key registration
- [`8e887ca`](https://github.com/walnut-admin/walnut-admin/commit/8e887ca5faa8fdf0fa3d9ccd3ea3221d5a6e112f) **server** allow MFA-pending sessions to complete sign handshake
- [`4d2eee9`](https://github.com/walnut-admin/walnut-admin/commit/4d2eee999a84175303f3a022f83303dc0f2b5fc8) **server** rehydrate session key hash for response signing
- [`a33e8d5`](https://github.com/walnut-admin/walnut-admin/commit/a33e8d5384605ddf3e75c66fc0598507dc073e3d) **server** align response-sign with sign-v2 session hash and add real API E2E
- [`081655e`](https://github.com/walnut-admin/walnut-admin/commit/081655eee844c9ec4a246e7175bc440dec051d0d) **server** align round7 sign, response and retirement architecture gates
- [`0abcb12`](https://github.com/walnut-admin/walnut-admin/commit/0abcb125338103a482740b385f22c9a42f77762a) **server** align sensitive ticket merge with reset paths and unit tests
- [`33a6fcd`](https://github.com/walnut-admin/walnut-admin/commit/33a6fcd456923a8b07e91d8ec8f3f031cfa6b7fe) **server** final round7 lint, format and contract approvals
- [`a573de3`](https://github.com/walnut-admin/walnut-admin/commit/a573de312d4dadad5a0e069c848201c2d5d5eb64) **server** harden required v2 paths and reset step-up policies

### 重构

- [`0ec7cf1`](https://github.com/walnut-admin/walnut-admin/commit/0ec7cf1787856532b58ef29bdeffbefc189a80f0) **server** consume contract visitor permission suffix predicate
- [`e8e8d3a`](https://github.com/walnut-admin/walnut-admin/commit/e8e8d3a3edacd8d64d51d4b6921b5441d4da0676) **contract** remove deprecated app-password login channel
- [`70af2f9`](https://github.com/walnut-admin/walnut-admin/commit/70af2f961f1578bb4c48af920f1b68382c81ae00) **contract** remove dead self-service permission points
- [`cbde8be`](https://github.com/walnut-admin/walnut-admin/commit/cbde8be7eca4094566c06df8613ec405ca937914) **server** add env registry and drop duplicate policy env
- [`858c86c`](https://github.com/walnut-admin/walnut-admin/commit/858c86c569938bf9317888e0c031e7af1ef63ae9) **server** enforce strict opaque-v1 password identity
- [`6fb4f19`](https://github.com/walnut-admin/walnut-admin/commit/6fb4f19f05223a37990790c6245d6c52323a5f48) **server** add shared transaction after-commit helper
- [`857a8ee`](https://github.com/walnut-admin/walnut-admin/commit/857a8ee429eb4821d48d5c54d10501a234cb2ba1) **server** unify OAuth provider orchestration
- [`3cf9547`](https://github.com/walnut-admin/walnut-admin/commit/3cf9547fff0bf898a8f4eee8a350d475601d0316) **server** unify effective role loader and request memoization
- [`82c4c38`](https://github.com/walnut-admin/walnut-admin/commit/82c4c38f6d98fe7fc10e1fbf097e09d691b69d65) **auth** name per-session key sessionDataKey
- [`c9bbdb3`](https://github.com/walnut-admin/walnut-admin/commit/c9bbdb390f2d4237c9c797f9b0693e95180023a2) **auth** remove OPAQUE exportKey special path; unify sessionDataKey
- [`48e50c4`](https://github.com/walnut-admin/walnut-admin/commit/48e50c474e462984d244282e3aa51b603da7d76d) **server** source exportKey client-side and stop server-issued sessionDataKey
- [`ee8ceb6`](https://github.com/walnut-admin/walnut-admin/commit/ee8ceb6280c4144a8d6662323cc0788ea11c4c05) **server** retire native signKey service and legacy interceptors

## 0.2.8

### 修复

- [`7e8b213`](https://github.com/walnut-admin/walnut-admin/commit/7e8b21332796560aa3a2ef288d91d2979a4ab5d3) by @Zhaocl1997 **deploy** set AUTH_ADMISSION_MODE=observe in production env
- [`b2ce623`](https://github.com/walnut-admin/walnut-admin/commit/b2ce623bbe5f4c795509c523e3e796baa34e3fb8) by @Zhaocl1997 **deploy** include api migrations in backend image and serialize recreate

## 0.2.7

### 新功能

- [`e62f6fe`](https://github.com/walnut-admin/walnut-admin/commit/e62f6fe97d86c98d0059266fae9791fbe9ab6640) by @Zhaocl1997 **miniapp** L1 联调打通（appid、DevTools UA 豁免、WeChat 白名单、e2e 超时适配）
- [`2c7c649`](https://github.com/walnut-admin/walnut-admin/commit/2c7c649c79cca470e3f2deaf9a8004d1f9f80447) by @Zhaocl1997 **contract** AT 增加 av，新增 40120 AUTHZ_VERSION_STALE
- [`4481fcd`](https://github.com/walnut-admin/walnut-admin/commit/4481fcd36c9390769a4a680fadbb4a43bc6aeea5) by @Zhaocl1997 **server** P0 安全止血（MFA 证明链/authzVersion/覆盖门禁/RT 一致性/OTP）
- [`d38cb5e`](https://github.com/walnut-admin/walnut-admin/commit/d38cb5e49c05aa6f1149d75bdb809ef79f1fe226) by @Zhaocl1997 **server** P1 多端认证内核（clientType/policy/RT 通道/会话管理）
- [`cfdad16`](https://github.com/walnut-admin/walnut-admin/commit/cfdad16225f614d30ae72b3417a86f8e02077a80) by @Zhaocl1997 **server** P2 授权抽象与 P1-7 安全档位
- [`69fc6c8`](https://github.com/walnut-admin/walnut-admin/commit/69fc6c8922a8bd2772b360699369ca636c045991) by @Zhaocl1997 **server** 认证内核收口（P1-9 再认证/P1-10 Google/MFA 入口/WS 撤销）
- [`a19d37a`](https://github.com/walnut-admin/walnut-admin/commit/a19d37a6e9bca42b4c42d28f9d936a8620ead8f7) by @Zhaocl1997 **server** visitor 只读语义 + MFA/visitor effective 口径
- [`5672cfa`](https://github.com/walnut-admin/walnut-admin/commit/5672cfa84895e03dbb6bd13777d044d0455b094d) by @Zhaocl1997 **contract** 多端契约、错误码与缓存键收口
- [`8eec30a`](https://github.com/walnut-admin/walnut-admin/commit/8eec30adf1eb28bb50431bbb9b4c6a820464eb65) by @Zhaocl1997 **server** admin-mobile 数据面与 auth schema 基线
- [`67ed725`](https://github.com/walnut-admin/walnut-admin/commit/67ed7257fcd698b2742405e19d22dac27334b4e6) by @Zhaocl1997 **server** Q0 login intent 状态机
- [`f20905f`](https://github.com/walnut-admin/walnut-admin/commit/f20905f26e09e3356c5b3ab448605452573b1432) by @Zhaocl1997 **server** Auth 内核 K0-K3
- [`4a983a3`](https://github.com/walnut-admin/walnut-admin/commit/4a983a31bbb8a87cb49a92170f2e3aa3c0528bbb) by @Zhaocl1997 **server** K3.5 元数据回填与覆盖门禁
- [`63f9361`](https://github.com/walnut-admin/walnut-admin/commit/63f936145d976a7ecbc33222a2378dda290f9c0f) by @Zhaocl1997 **server** K4 EnforceAll 与准入收口
- [`d18089b`](https://github.com/walnut-admin/walnut-admin/commit/d18089b13fb9758dd6d26f54b6c34cf520c928fd) by @Zhaocl1997 **contract** 40137 与 app capabilities
- [`8236e74`](https://github.com/walnut-admin/walnut-admin/commit/8236e74d60f09e4129ecbb5147bd49693f0ee38d) by @Zhaocl1997 **server** B2 account OTP
- [`b1bae73`](https://github.com/walnut-admin/walnut-admin/commit/b1bae7348ae3a94e25914ae0f2bdb57b93937338) by @Zhaocl1997 **server** 设备密钥原语与 auth_device_key
- [`5abe05f`](https://github.com/walnut-admin/walnut-admin/commit/5abe05f76a333b7f895e16e4494e1ca565c38f4f) by @Zhaocl1997 **server** Q1 QR 登录端点
- [`5fdb3f5`](https://github.com/walnut-admin/walnut-admin/commit/5fdb3f59c53a456053cd6e483f56e7cd2af0516e) by @Zhaocl1997 **server** M0b admin-mobile 登录入口
- [`4d6b08a`](https://github.com/walnut-admin/walnut-admin/commit/4d6b08a748a27a00bb148c670a508c30a29b8405) by @Zhaocl1997 **admin** 扫码登录 UI 与确认页
- [`5d0ec67`](https://github.com/walnut-admin/walnut-admin/commit/5d0ec67121dabc641b7171d12ad5eb595bb25065) by @Zhaocl1997 **server** B4 app 密码与 reauth OTP
- [`b595763`](https://github.com/walnut-admin/walnut-admin/commit/b5957634e53f1835f740f26a91a0edabd29527d2) by @Zhaocl1997 **server** D0 device intent 端点
- [`f87644c`](https://github.com/walnut-admin/walnut-admin/commit/f87644c06cca9ad4c095403dbdc8cf040b9eeb46) by @Zhaocl1997 **server** D1 设备密钥端点
- [`51e515d`](https://github.com/walnut-admin/walnut-admin/commit/51e515dcf2c7f4dcad4e27d9ab667e03fdd43001) by @Zhaocl1997 **server** mobile-app 原生签名通道
- [`73e6c96`](https://github.com/walnut-admin/walnut-admin/commit/73e6c96fe9860fd7e2a7f25003c36495cab535b2) by @Zhaocl1997 **server** Q3 QR 审计限流与 40109
- [`7d52b85`](https://github.com/walnut-admin/walnut-admin/commit/7d52b85306b9ac6bda0ad59e21241112b4672963) by @Zhaocl1997 **admin** 桌面深链一键登录
- [`995b061`](https://github.com/walnut-admin/walnut-admin/commit/995b061c4126a59e917c7adba458bc2e3c30600c) by @Zhaocl1997 **server** K5 全局授权与 default-deny
- [`0fa748f`](https://github.com/walnut-admin/walnut-admin/commit/0fa748fccf4890d29a09505e89c5a552549cfe03) by @Zhaocl1997 **server** R3-B2 清理任务与指标
- [`042d4a4`](https://github.com/walnut-admin/walnut-admin/commit/042d4a47b3f47809d8b332c06e087c7b31fb6388) by @Zhaocl1997 **server** R3-B1 跨实例事件总线
- [`a2ccb88`](https://github.com/walnut-admin/walnut-admin/commit/a2ccb88920d2d04aaa68fae68ba32840897e9f0d) by @Zhaocl1997 **tooling** auth:manifest 与源码 digest
- [`bfe41b6`](https://github.com/walnut-admin/walnut-admin/commit/bfe41b62657856c804db3a798486a0785164a69d) by @Zhaocl1997 **server** 准入清单 digest 启动闸
- [`b774ed6`](https://github.com/walnut-admin/walnut-admin/commit/b774ed6d697adb9e5321bcfcc148bb55ee565e0d) by @Zhaocl1997 **server** contract 纳入准入 digest
- [`a649f86`](https://github.com/walnut-admin/walnut-admin/commit/a649f865462a121ebe3090558fd77e3700bf6a15) by @Zhaocl1997 **server** K7a 账号权威收口
- [`932d403`](https://github.com/walnut-admin/walnut-admin/commit/932d4033675f3f767aae14d50643e166317082d1) by @Zhaocl1997 **server** K7b 策略按客户端与安全默认值
- [`08e2f81`](https://github.com/walnut-admin/walnut-admin/commit/08e2f81b8893629dc8dd398f331981965ce2d88f) by @Zhaocl1997 **server** K7c admin native 与移除 admin-mobile

### 修复

- [`4e6e6ea`](https://github.com/walnut-admin/walnut-admin/commit/4e6e6ead8cdc21a08f4be91b5fdfb5a79127c78c) by @Zhaocl1997 **server** OAuth 结果页静态化并移除 hbs 视图引擎（GHSA-7f5c 欠账清零）
- [`a485b22`](https://github.com/walnut-admin/walnut-admin/commit/a485b22693a3f198dc19f7b70f5032dfa3a78119) by @Zhaocl1997 **server** 第二轮复审修复（TOTP status/登录 av/RT 跨端/policy 地板/WS）
- [`caccffb`](https://github.com/walnut-admin/walnut-admin/commit/caccffbe57601e89f9f5f869dde460d79757cb82) by @Zhaocl1997 **server** 恢复 cache 默认前缀字面量，e2e 防漂移断言继续生效
- [`b03cee9`](https://github.com/walnut-admin/walnut-admin/commit/b03cee92c46f1c80ce3c9200fbc6bb21d48a4911) by @Zhaocl1997 **server** 升级窗口 Redis 租约候选排除 DB15
- [`5a826f8`](https://github.com/walnut-admin/walnut-admin/commit/5a826f8f4267c2b92962717130fc84fd37ad4c01) by @Zhaocl1997 **server** 第三轮核验（RT 跨端/绝对过期/OTP 前移/policy 地板）
- [`cf181c0`](https://github.com/walnut-admin/walnut-admin/commit/cf181c0ff5dd37931b8f76fc3dfadfac3dc4c694) by @Zhaocl1997 **server** 数据库去重迁移（策略维度/无用索引/CHECK/RT claims）
- [`8312d50`](https://github.com/walnut-admin/walnut-admin/commit/8312d505020866f2a58f71570ed472fc8e6052d2) by @Zhaocl1997 **server** 复审修复（worker DI/AUTHZ-01 SWITCH/CAP 自报/口令 userId/Google/RT-01）
- [`1ad8510`](https://github.com/walnut-admin/walnut-admin/commit/1ad85108c6654f75132bff663b455a664d5131e8) by @Zhaocl1997 **server** 授予侧通配符支持冒号格式；浏览器 refreshToken 省略
- [`bce0a87`](https://github.com/walnut-admin/walnut-admin/commit/bce0a878e7c210f1fbb5ce556f8a9f31956cdc7c) by @Zhaocl1997 **server** AUTHZ-02 配置变更改清快照，不强制重登
- [`c790382`](https://github.com/walnut-admin/walnut-admin/commit/c790382cc35b24ece8cbeb060ee85d0b2b2607a1) by @Zhaocl1997 **server** 授权快照补算 effectiveRoleMode 并更新 visitor 矩阵断言
- [`aa9f8c6`](https://github.com/walnut-admin/walnut-admin/commit/aa9f8c6704c024049b320b8518daa345a6967609) by @Zhaocl1997 **server** 默认配置止血（defaultRole/OTP 注册/visitor 设备）
- [`9f82e6a`](https://github.com/walnut-admin/walnut-admin/commit/9f82e6aabc8a4167022318114d6eb9b92cf08c70) by @Zhaocl1997 **server** 高角色目标保护与权限缓存 after-commit 失效
- [`b530b45`](https://github.com/walnut-admin/walnut-admin/commit/b530b45ce6ba6b20d3c4e5872792b70739020658) by @Zhaocl1997 **server** 真实端 clientType/OAuth/device header/CSRF
- [`fdd5e82`](https://github.com/walnut-admin/walnut-admin/commit/fdd5e829d06b0032ca5fbc77283160ef8d09afce) by @Zhaocl1997 **server** 授权/数据权限/日志与 MFA 安全加固
- [`8632b6c`](https://github.com/walnut-admin/walnut-admin/commit/8632b6c95ee68ad714ae2f67640ad2669410f041) by @Zhaocl1997 **server** 非法 clientType 统一 40099
- [`b30fb53`](https://github.com/walnut-admin/walnut-admin/commit/b30fb53428235e8d26baff875871c6c8221eb537) by @Zhaocl1997 **server** D0 DeviceModule 装配
- [`e422a1b`](https://github.com/walnut-admin/walnut-admin/commit/e422a1be8a8fc922fc45ec0765405cbc9ec7b351) by @Zhaocl1997 **server** 补 app-password reauth 操作枚举
- [`8bb8682`](https://github.com/walnut-admin/walnut-admin/commit/8bb86829d5c04b82622389cd5ddb4ac27a2d6225) by @Zhaocl1997 **server** R3-B1 OAuth SSE 非持有者不消费
- [`f0483a1`](https://github.com/walnut-admin/walnut-admin/commit/f0483a173d0b81228d00025027ea61307271d909) by @Zhaocl1997 **server** 收紧设备摘要与 MFA 失败口径
- [`7a31463`](https://github.com/walnut-admin/walnut-admin/commit/7a31463fef834d2c0ea5e5560a5ecf2e36598efc) by @Zhaocl1997 **server** T2 集成回归与跨账号凭据边界
- [`7eaa0a1`](https://github.com/walnut-admin/walnut-admin/commit/7eaa0a154b4f82aaad108f5f369aa24e6368c291) by @Zhaocl1997 **server** admin-mobile 错误上报可达与 MFA 测试补强
- [`3ed374c`](https://github.com/walnut-admin/walnut-admin/commit/3ed374cdbbe3fc5e6502e49b45e5f92c0947dc2c) by @Zhaocl1997 **server** 收紧清单豁免与 digest 解析
- [`95c28e0`](https://github.com/walnut-admin/walnut-admin/commit/95c28e0f8646c2610d22d618bad1efa90df1e995) by @Zhaocl1997 **desktop** 移除 summary 账号暴露
- [`39b16a7`](https://github.com/walnut-admin/walnut-admin/commit/39b16a764838bcbde03410472ff737f681a5680f) by @Zhaocl1997 **server** K7a 载体白名单校验
- [`7837971`](https://github.com/walnut-admin/walnut-admin/commit/78379719e2a20f3458ec484fbb5fa6db67c7e929) by @Zhaocl1997 **server** K7c 入口多端策略
- [`54d0e86`](https://github.com/walnut-admin/walnut-admin/commit/54d0e86a366e719bc08db891a89f91e35d0548bf) by @Zhaocl1997 **server** admin native 首因子可签发 signKey
- [`45cf4ad`](https://github.com/walnut-admin/walnut-admin/commit/45cf4adee52d1b57da25902415e6e693e7a02dcc) by @Zhaocl1997 **server** 多端 CAP 预认证回退
- [`58af35f`](https://github.com/walnut-admin/walnut-admin/commit/58af35f9d3e3d2d703fb29cf884b4e06d5c396ce) by @Zhaocl1997 **server** 拒绝不可满足的 native 端策略
- [`271ad2e`](https://github.com/walnut-admin/walnut-admin/commit/271ad2e8198e015f61abd5cf63a770d9517d7ca8) by @Zhaocl1997 **server** 拒绝非法 clientType 的旧 AT
- [`3efc8c8`](https://github.com/walnut-admin/walnut-admin/commit/3efc8c822ee35bf49a23878d775e329423a47346) by @Zhaocl1997 **contract** 响应码枚举声明为可扩展
- [`99dc8b2`](https://github.com/walnut-admin/walnut-admin/commit/99dc8b249d4699fcd25294c00f670521d6d9c177) by @Zhaocl1997 **server** 脱敏设备确认 verifier
- [`db6eab3`](https://github.com/walnut-admin/walnut-admin/commit/db6eab37337c5ec8dbccdf2afafb68b05b7149ba) by @Zhaocl1997 **server** 迁移 prom-client 至 @prometheus-io/client（官方续作，清 deprecated）
- [`cb5703d`](https://github.com/walnut-admin/walnut-admin/commit/cb5703d2cdfd99a3968b63477c2688f6ef93efee) by @Zhaocl1997 **docker** split backend image layers and bound registry pushes

### 重构

- [`e3d8164`](https://github.com/walnut-admin/walnut-admin/commit/e3d8164f33dc6337dc7c6a9e21e63b719bb760a2) by @Zhaocl1997 **server** 类型加固 roleMode/clientType
- [`a53ba7a`](https://github.com/walnut-admin/walnut-admin/commit/a53ba7a46913072197f0613ebab8d881f395a552) by @Zhaocl1997 **server** K6 删除旧开关与第二套判定

## 0.2.6

### 修复

- [`5cd75f9`](https://github.com/walnut-admin/walnut-admin/commit/5cd75f9e778e01802331c2cb4bef8c742987d493) **server** 生产构建补 apps/cli 迁移入口

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.1

### 修复

- [`6aa6cb8`](https://github.com/walnut-admin/walnut-admin/commit/6aa6cb814db24d32e986faa37b9931fd9f0ef6f3) by @Zhaocl1997 **server** openapi schema 门禁锚定仓库根

## 0.2.0

### 新功能

- [`99810f6`](https://github.com/walnut-admin/walnut-admin/commit/99810f69f03bc1303272a13ee63b59ce145bfd7c) by @Zhaocl1997 **server** TypeORM PG 连接模块与 Mongo 并存，dev compose 增补 postgres
- [`fc0d51c`](https://github.com/walnut-admin/walnut-admin/commit/fc0d51c19c340641b4750afd8f3705f496abedcf) by @Zhaocl1997 **server** Phase 3 B0 公共骨架——26 实体/初始迁移/双引擎事务/PG 基类仓库
- [`d6f9a2c`](https://github.com/walnut-admin/walnut-admin/commit/d6f9a2c4d73c9b47f389921c3088e684391972d5) by @Zhaocl1997 **server** B1 迁移 demo/error 到 TypeORM（叶子试点批，确立三层模板）
- [`a08f309`](https://github.com/walnut-admin/walnut-admin/commit/a08f309f1c97cbf67ed2ed4a2e29069181c2a771) by @Zhaocl1997 **server** B2+B3 迁移 lang/locale 与 dict 到 TypeORM（i18n 聚合 SQL 重写）
- [`8743a1a`](https://github.com/walnut-admin/walnut-admin/commit/8743a1a2b91bccaf2e9c5eb941d786174eb0ddd1) by @Zhaocl1997 **server** B4 迁移 setting/key/area 到 TypeORM（区划树递归 CTE + CYCLE）
- [`62b5da8`](https://github.com/walnut-admin/walnut-admin/commit/62b5da89dd181885cc5e2c12887b163ca5797810) by @Zhaocl1997 **server** B5 迁移 menu/role 到 TypeORM（meta 拍平组装 + junction + defaultRole 订正脚本）
- [`896b857`](https://github.com/walnut-admin/walnut-admin/commit/896b857f59e1e0bd89713733291b23ce85fe0312) by @Zhaocl1997 **server** B6 迁移 device/user_device/monitor_user 到 TypeORM（设备三角同批解环）
- [`f14f3c9`](https://github.com/walnut-admin/walnut-admin/commit/f14f3c95a080e4a3ce0ed0a15323e5eb44d8bf73) by @Zhaocl1997 **server** B7a 迁移 user/identity/oauth 到 TypeORM（账户团第一段）
- [`caec64d`](https://github.com/walnut-admin/walnut-admin/commit/caec64d695a3353cec2b95ec2ffedf3d501750d4) by @Zhaocl1997 **server** B7b 迁移 lock/mfa/preference/refresh 到 TypeORM（账户团第二段）
- [`f8ee07e`](https://github.com/walnut-admin/walnut-admin/commit/f8ee07e0a8ee7e407835e83a3b0295351821d4d8) by @Zhaocl1997 **server** B7c auth 全链收口与 security 迁移（SCC-A 九表全部 PG，登录全链 int-spec）
- [`3152c2b`](https://github.com/walnut-admin/walnut-admin/commit/3152c2b6510d0b18a35868985ac056b7d783eff4) by @Zhaocl1997 **server** B8 迁移审计日志旁路到 TypeORM（fire-and-forget 语义保留）
- [`7497999`](https://github.com/walnut-admin/walnut-admin/commit/749799933a428f59772e25bc4bc3253713b0f35c) by @Zhaocl1997 **server** B9 回收站 PG 化收官——恢复注册表装配，Mongo 数据访问全量下线
- [`2c27e63`](https://github.com/walnut-admin/walnut-admin/commit/2c27e6321115e3055921c4ac6cb186d36f026348) by @Zhaocl1997 **tooling** Phase 4 数据闭环——ETL/seed:pg/export:pg/对账三重校验
- [`a4c0105`](https://github.com/walnut-admin/walnut-admin/commit/a4c0105caddfc5b026b3f0e4069e0e71f3f54dbc) by @Zhaocl1997 **server** Phase 5a 摘除 MongoDB——单引擎事务/依赖/env/compose 全量清理
- [`b42fcbe`](https://github.com/walnut-admin/walnut-admin/commit/b42fcbe478eecdca2b310d2880e66ae16800d4b8) by @Zhaocl1997 **server** RT 轮换改 revoke-and-insert，根治重放窗口（P0-1 终态）
- [`4b4b47f`](https://github.com/walnut-admin/walnut-admin/commit/4b4b47fd40a667aa8586dcb2427043b0b4fc07d3) by @Zhaocl1997 **server** OpenAPI codegen 第一期——swagger 导出 + api-types 生成包 + menu 全链
- [`f638e43`](https://github.com/walnut-admin/walnut-admin/commit/f638e43ef307ccc1900390d15f44100aaeb943c8) by @Zhaocl1997 **admin** OpenAPI codegen 二期——全模块替换 IModels，手工镜像退役
- [`8f5ce31`](https://github.com/walnut-admin/walnut-admin/commit/8f5ce31afc45a71ada8303feec38adda498fa5bf) by @Zhaocl1997 **server** OpenAPI codegen 收尾——swagger 全文档化，IResponseData 退役
- [`349e0b9`](https://github.com/walnut-admin/walnut-admin/commit/349e0b91933aa9fd7241434309dcc47c41a16f83) by @Zhaocl1997 **server** 组织基础三表——sys_dept/sys_post/sys_employee 模块与迁移
- [`c9b7694`](https://github.com/walnut-admin/walnut-admin/commit/c9b76942b97ac2406c5cde56d4ca9047c7477921) by @Zhaocl1997 **server** 数据权限一期——应用层 scope 注入 + 实体注册表 fail-closed + 角色档位
- [`afc8cde`](https://github.com/walnut-admin/walnut-admin/commit/afc8cdeb92b5170e2c4397ffa81dac87a69a31ed) by @Zhaocl1997 **server** 数据权限二期批 1——部门维度迁移与六档解析器
- [`f90bcd5`](https://github.com/walnut-admin/walnut-admin/commit/f90bcd51a35f2390a13ce5c34ff3ad895008ca18) by @Zhaocl1997 **server** 数据权限二期批 2——demo 部门归属 + 六档角色表单 + M1-M10 测试矩阵
- [`11df28d`](https://github.com/walnut-admin/walnut-admin/commit/11df28d5360eb606f07c4982577365278dc22196) by @Zhaocl1997 **server** RLS fail-closed 化——缺省 anonymous、断点显式 system 通道、WITH CHECK 补部门腿
- [`9071cda`](https://github.com/walnut-admin/walnut-admin/commit/9071cda5c94118edaa31aacda1fefa71be576c95) by @Zhaocl1997 **server** 数据权限批 4——deptColumn update 防护 + AUTH:DATA_SCOPE epoch 失效
- [`73e0d9c`](https://github.com/walnut-admin/walnut-admin/commit/73e0d9cdee4ee5d865e4d1b442de84bd4beead6d) by @Zhaocl1997 **server** 六档常量消费契约 + ESLint 实体清单对账守卫
- [`376e057`](https://github.com/walnut-admin/walnut-admin/commit/376e05746557aeb7815249658ba445ff01a40d46) by @Zhaocl1997 **server** 数据权限批 6——walnut_app 引导密码生产防呆 + 连接占用 spike 实测
- [`0a6a50f`](https://github.com/walnut-admin/walnut-admin/commit/0a6a50f3fabc3b5f06befccec9097d65f1a47728) by @Zhaocl1997 **server** 数据权限批 7——deptIds 上限 200 + role:update 授权面审计快照
- [`3b0b1ab`](https://github.com/walnut-admin/walnut-admin/commit/3b0b1abe35b77c93d741bd71613272c092e46464) by @Zhaocl1997 **server** libs 解耦批 0——lib 注册一致性门禁 + context 注册纠偏 + libs 边界 lint
- [`640560f`](https://github.com/walnut-admin/walnut-admin/commit/640560ffa11ed4ad305f2173c40e65cb58821cbe) by @Zhaocl1997 **server** libs 解耦批 1——九个无耦合基建抽入 libs + exceptions 反向依赖解环
- [`013e7cf`](https://github.com/walnut-admin/walnut-admin/commit/013e7cfc639761fcec1c8d5668bbd1f49bb6bf94) by @Zhaocl1997 **server** libs 解耦批 2——cache + throttle 抽入 libs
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
- [`d654102`](https://github.com/walnut-admin/walnut-admin/commit/d65410238aee758f8562f3919888b1f3db9754b6) by @Zhaocl1997 **contract** U1——契约上收批（六模块 + entries 门禁 + 双端接线）
- [`55d89ac`](https://github.com/walnut-admin/walnut-admin/commit/55d89ac4881e4f962e9a64435b81b08fa1129afd) by @Zhaocl1997 **contract** U2——路由目录批（parity 门禁 + 前缀全常量化 + admin 清零）
- [`5b05134`](https://github.com/walnut-admin/walnut-admin/commit/5b051346a1b0cd3d5eeba8469be1ee0b42e7bd9c) by @Zhaocl1997 **utils** U3——server 消费 @walnut/utils，签名原文与路径序列化真上收
- [`433227f`](https://github.com/walnut-admin/walnut-admin/commit/433227f054688a1857ce0b0e7346b1aae88fb9dd) by @Zhaocl1997 **server** socket 握手三重校验与 admin UI fail-closed
- [`f71a158`](https://github.com/walnut-admin/walnut-admin/commit/f71a158c1c14f11fc8cd57ae5b9e6e4798a713b5) by @Zhaocl1997 **server** OAuth SSE 设备绑定频道与 state 收口
- [`0ebad8d`](https://github.com/walnut-admin/walnut-admin/commit/0ebad8db6f7edb032a603ae3e4471453e4f886c4) by @Zhaocl1997 **server** swagger 全站 security 声明与响应契约修复
- [`cf128cb`](https://github.com/walnut-admin/walnut-admin/commit/cf128cb85df38ec063e14773f4280bb87d3bfab3) by @Zhaocl1997 **server** 安全加固（文档门禁/trust proxy/STS/4xx/CORS/密钥/JWT/OPAQUE/monitor）
- [`fdf7392`](https://github.com/walnut-admin/walnut-admin/commit/fdf7392f08e59f06efe8e3bf8b53ab57c9806492) by @Zhaocl1997 **deploy** worker 接入生产编排与 CI 冒烟
- [`c7dcdaf`](https://github.com/walnut-admin/walnut-admin/commit/c7dcdaf1843e39598e1a94129646186787f3a076) by @Zhaocl1997 **contract** list 入参换显式 filters wire，排序补主键兜底
- [`07dacfd`](https://github.com/walnut-admin/walnut-admin/commit/07dacfd6e4fd4f0fe5ea90c195f2e9df4ddc7612) by @Zhaocl1997 **contract** filters wire 的联动收尾（缓存列/装饰器/locale/deleted/前端表格）
- [`75a308f`](https://github.com/walnut-admin/walnut-admin/commit/75a308f65d0d2861b919921abbd64f9f52491777) by @Zhaocl1997 **tooling** seed 真源重建为 PG 行形态，退役 938 行映射层（D5）
- [`570b744`](https://github.com/walnut-admin/walnut-admin/commit/570b7448f92a3e39ac1641b8c070f857855bab57) by @Zhaocl1997 **server** 风控按端点分级 fail-close、撤掉多余 IpFree、心跳行键改服务端 deviceId
- [`7407792`](https://github.com/walnut-admin/walnut-admin/commit/74077920f879660bada67d0ed71978919fcdab71) by @Zhaocl1997 **server** 设备 id 的服务端签发与形态校验（B5 第 1 步，纯新增）
- [`9a7f860`](https://github.com/walnut-admin/walnut-admin/commit/9a7f860d263da376680c84bdf81fd316446b95ae) by @Zhaocl1997 **server** 设备身份改服务端签发，指纹不再派生 id（B5 第 2 步）
- [`e90cb37`](https://github.com/walnut-admin/walnut-admin/commit/e90cb37f27d2716719f5e4c53d5a17feb60ae09d) by @Zhaocl1997 **server** B5 收尾——设备 id 形态约束、心跳归属修正、90 天留存、deviceName 摘除
- [`ba10ee2`](https://github.com/walnut-admin/walnut-admin/commit/ba10ee2db650d0c8f3c3fd588253774df0052ec2) by @Zhaocl1997 **server** gen:doc 修复为可用的 compodoc 命令
- [`581cec7`](https://github.com/walnut-admin/walnut-admin/commit/581cec7b425598f9c06ec5f0be302bf701d73776) by @Zhaocl1997 **server** 用户详情响应暴露 roles
- [`ed659e7`](https://github.com/walnut-admin/walnut-admin/commit/ed659e70977216a463709f68b22a3ac0d1221de5) by @Zhaocl1997 **admin** 40119 二次验证接线 VerifyAuth——拦截、验证与自动重试
- [`befd06f`](https://github.com/walnut-admin/walnut-admin/commit/befd06f5aa65a6529ac999ca2f0eb8d5982efda0) by @Zhaocl1997 **server** DecryptRequest 修正并接通请求加密信封
- [`a7ba96f`](https://github.com/walnut-admin/walnut-admin/commit/a7ba96f4213afca07d6fa0fa61091ef76ab41038) by @Zhaocl1997 **server** 锁屏密码计次退避与登录口令兜底 verify 端点
- [`b5b9aed`](https://github.com/walnut-admin/walnut-admin/commit/b5b9aedbda0dc089e32d48fb01b0e15e77c29576) by @Zhaocl1997 **admin** 锁屏密码前端三段——设置表单、解锁三态与登录口令兜底
- [`d5a01ae`](https://github.com/walnut-admin/walnut-admin/commit/d5a01ae1359bb2261c82976e5fe87566f67a6326) by @Zhaocl1997 **server** 登录解密失败可诊断——分类日志与开发环境提示
- [`239f73b`](https://github.com/walnut-admin/walnut-admin/commit/239f73bfa62b61a6bccd138c68a72dd2b1fb0c9a) by @Zhaocl1997 **tooling** db:credential-check 口令凭证探针命令
- [`6f689c6`](https://github.com/walnut-admin/walnut-admin/commit/6f689c6433e675575dc2ef854dbde8f589bcf558) by @Zhaocl1997 **server** P0 产物断言——别名改写与 lib 产物完整性进构建校验
- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）
- [`a58072c`](https://github.com/walnut-admin/walnut-admin/commit/a58072c5e3ecdd546a5f2e509142f9635d64910c) by @Zhaocl1997 **server** ESM P0 预备——contract/utils 双格式 dist、170 处 import type、lodash 子路径
- [`a335cc4`](https://github.com/walnut-admin/walnut-admin/commit/a335cc45d8cee47d02d5744e9f93b97a2beda54b) by @Zhaocl1997 **server** ESM P1 原子翻转——type: module + SWC ESM 发射（98 文件）
- [`0bdb6ce`](https://github.com/walnut-admin/walnut-admin/commit/0bdb6ce757fd8bad32547bc55e13b2c399ec89b2) by @Zhaocl1997 **server** ESM P2——dev/watch 链路实测通过 + P1 遗留清理（OPAQUE ready 竞态收口等）
- [`7532e4a`](https://github.com/walnut-admin/walnut-admin/commit/7532e4aab5b29beb142e867dc3e2a422d530d9cc) by @Zhaocl1997 **server** ESM P3——deploy staging 断言产品化 + WSL 真实部署实测 + ESM 迁移/seed 验证
- [`b0b9bd6`](https://github.com/walnut-admin/walnut-admin/commit/b0b9bd664bfe86e68ac6fea0e4469db8ded506b8) by @Zhaocl1997 **server** 契约收口 C2——响应面 DTO 拆分与 logger/cache 补稳定 id
- [`d27904e`](https://github.com/walnut-admin/walnut-admin/commit/d27904e554131c491c121a0a865aae0c80b55ac2) by @Zhaocl1997 **server** field 装饰器约束同步进 OpenAPI + DTO 消费 C6 常量
- [`69338a0`](https://github.com/walnut-admin/walnut-admin/commit/69338a066524d421990bf4804cfe862e7ab01ca8) by @Zhaocl1997 **server** ErrorMap 补 40402 + i18n 生成物 parity 门禁
- [`57868bf`](https://github.com/walnut-admin/walnut-admin/commit/57868bfdcd0debef79eaba3f9a79392f5a0d6fb0) by @Zhaocl1997 **server** 敏感操作 TOTP 校验实现与 40119 下发 mfa（C10-1）
- [`1832351`](https://github.com/walnut-admin/walnut-admin/commit/18323514d91f011d8dd8850f4fe27e44b624d4e1) by @Zhaocl1997 **server** Lang CRUD 收口 contract Locale 值集 + sys_lang CHECK（C10-2）
- [`6dd54e3`](https://github.com/walnut-admin/walnut-admin/commit/6dd54e351dfaf77b36be4046cd2d7ebe793e689c) by @Zhaocl1997 **eslint-config** 禁止 workspace 包深路径说明符
- [`9f3cb61`](https://github.com/walnut-admin/walnut-admin/commit/9f3cb612cd8e909c7192ceec6ccbac4d1e8d7e2b) by @Zhaocl1997 **server** UA 白名单放行第一方桌面客户端（@walnut/desktop/*）

### 修复

- [`006d640`](https://github.com/walnut-admin/walnut-admin/commit/006d64047f3402356594fd1d437b50791100a32f) by @Zhaocl1997 **server** 回收站恢复写库改数组签名入事务，双路径还原形态对齐
- [`71e139a`](https://github.com/walnut-admin/walnut-admin/commit/71e139a122bfe3f7f0a619de96fcb103d65f581b) by @Zhaocl1997 **docker** mongo 副本集成员容器内监听映射端口并广播宿主端口
- [`3496937`](https://github.com/walnut-admin/walnut-admin/commit/34969371ef614dbe94cd8b1fd5b9baadc11db2d6) by @Zhaocl1997 **server** refresh 轮换读腿加悲观写锁，拦住同 jti 并发重放
- [`13a593e`](https://github.com/walnut-admin/walnut-admin/commit/13a593ee724fd0c81590ba3cbcc469aeea9ea2da) by @Zhaocl1997 **server** 修复六项校验瑕疵——logger 路径穿越/23514 映射/裸奔参数管道/枚举三方守卫/state 悬挂
- [`3d0ea4a`](https://github.com/walnut-admin/walnut-admin/commit/3d0ea4a2366235dba3f67ae527cbdb6f392bdc35) by @Zhaocl1997 **server** DESIGN-ISSUES 批 1——P0 安全三修与 P1 行为缺陷十修
- [`a506924`](https://github.com/walnut-admin/walnut-admin/commit/a506924e88431ba350e23664f96b738775061681) by @Zhaocl1997 **server** DESIGN-ISSUES 批 2——P2 语义八条与 P3 契约三修四登记
- [`f7b5d26`](https://github.com/walnut-admin/walnut-admin/commit/f7b5d2683d81bd79d0ad62f7fafa1028b146a4aa) by @Zhaocl1997 **server** 复审修复批 A+B——P0-6 私钥暴露与 P1 三条产品口径
- [`8769004`](https://github.com/walnut-admin/walnut-admin/commit/87690047bd0f8b3b6defe2ac3e90977f7c00fd0d) by @Zhaocl1997 **server** DESIGN-ISSUES 批 C+D——会话安全三条与数据一致性四条（含 F1 根修）
- [`1afc7f4`](https://github.com/walnut-admin/walnut-admin/commit/1afc7f4864574b86b2eed473f4925b4e6733d67e) by @Zhaocl1997 **server** 第一梯队五修——备用码通道/菜单树 visitor 拒绝/改密清三键/nonce 原子化/nginx XFF
- [`274efcc`](https://github.com/walnut-admin/walnut-admin/commit/274efcc4471e6f8b7ae755f33f180534df65f77f) by @Zhaocl1997 **server** 文档债收批——swagger 七条补齐/行为小修六条/前端契约落字/单实例口径登记
- [`8deb953`](https://github.com/walnut-admin/walnut-admin/commit/8deb953505c5f34b04963a748ec0c96092ebb471) by @Zhaocl1997 **server** P2 功能域九条全修——缓存对称/switchRole/oauth 恢复/级联恢复/MFA 判据/敏感面/锁屏通道/回填时序/monitor 残留
- [`544f08d`](https://github.com/walnut-admin/walnut-admin/commit/544f08d8f4ea820fa9b6e0a53bb23de6517bf609) by @Zhaocl1997 **server** V2 运行验证批——修复构建资产落错目录缺陷 + 全链路运行验证
- [`e693fe9`](https://github.com/walnut-admin/walnut-admin/commit/e693fe9b4b90878f6a01e5f88fb29fd5273cde94) by @Zhaocl1997 **server** V5+V5b——终审遗留集中修复 + 三切面终审收口
- [`97ef9c8`](https://github.com/walnut-admin/walnut-admin/commit/97ef9c821156e8113c30b0a97cd1be5b9ba7d444) by @Zhaocl1997 **server** user identity list 线协议修复与密文出参剔除
- [`8ebed0f`](https://github.com/walnut-admin/walnut-admin/commit/8ebed0f253795d32b20688a15351057e653134d4) by @Zhaocl1997 **server** fire-and-forget 收编与凭据日志脱敏
- [`ee53f64`](https://github.com/walnut-admin/walnut-admin/commit/ee53f6472e8eb3a60450fd0e433b097a011f5fa1) by @Zhaocl1997 **server** 健壮性批次（i18n/functional/dept/RT 索引/cache/验证码）
- [`23106e1`](https://github.com/walnut-admin/walnut-admin/commit/23106e1c95052dc0ce24e17dce91c50d1beb4354) by @Zhaocl1997 **server** list 入参按列类型分派算子并打开 sort/page 校验
- [`243847a`](https://github.com/walnut-admin/walnut-admin/commit/243847a171630fd7dc636b1a55acefe90e061834) by @Zhaocl1997 **server** 补 RSA 公钥缓存 await 并让加密前判空抛 40012
- [`ae0220b`](https://github.com/walnut-admin/walnut-admin/commit/ae0220b8c8e82a4afba9e10db3a3f4baad9de86e) by @Zhaocl1997 **server** 握手登记改用不抛错的探测版，修掉公钥鸡生蛋死锁
- [`97012f3`](https://github.com/walnut-admin/walnut-admin/commit/97012f3bc22bcc4ff5041fb473868857c3f48f83) by @Zhaocl1997 **server** 设备追踪 P0——cookie 滑动续期、封禁踢下线、指纹不下发、stale 标记
- [`31bdb8b`](https://github.com/walnut-admin/walnut-admin/commit/31bdb8bb5b9a2c7179b2f7e23b403f203b713af3) by @Zhaocl1997 **server** CAP 配置三单位归一、缓存窗口对齐 token 寿命、Lock 判空修正
- [`8b8405a`](https://github.com/walnut-admin/walnut-admin/commit/8b8405acf92800ac1e8a59667db21d46b65be179) by @Zhaocl1997 **server** 批次 5 的联动收尾（@Global 撤销 / locale groupKey / 集成夹具）
- [`fc2e08a`](https://github.com/walnut-admin/walnut-admin/commit/fc2e08afba95ddf56cd4a1d1ecd240ca6828782c) by @Zhaocl1997 **server** 摘掉 cap.js 抢注的信号钩子，让 PG/Redis/Bull 真正排空后再退出
- [`431938a`](https://github.com/walnut-admin/walnut-admin/commit/431938ab7ab161dc4ae29deb492175a65c0a98d6) by @Zhaocl1997 **server** signout 凭 RT 可登出；门禁补 test 段与 exports 通配语义；guard 顺序写进 AGENTS
- [`d70d8d0`](https://github.com/walnut-admin/walnut-admin/commit/d70d8d045723a63ad2ac21ad839ac7ff32f1dd55) by @Zhaocl1997 **contract** priority 在 OpenAPI 里诚实化、字典布尔值筛选可用、knip 判据与文档收口
- [`534667e`](https://github.com/walnut-admin/walnut-admin/commit/534667e12c9cd2920c6bee8f52ad4cf878340853) by @Zhaocl1997 **server** D 组结构债——撤错用的 @Global、删死模块、把判据扩到 shared 模块
- [`4f6888a`](https://github.com/walnut-admin/walnut-admin/commit/4f6888aa7d9424b0a88d725584e7926ef4698e21) by @Zhaocl1997 **server** 设备身份注释从「HMAC 指纹派生」改成 B5 之后的现状
- [`c7f7e11`](https://github.com/walnut-admin/walnut-admin/commit/c7f7e11ff97346048dfee963964bd62dbe1b2fdd) by @Zhaocl1997 **server** 事务拦截器在 setup 失败时先 rollback 再还连接池
- [`582f32e`](https://github.com/walnut-admin/walnut-admin/commit/582f32e979cfefd2df2d27e7d3b7b196db778a18) by @Zhaocl1997 **server** SIGN_TICKET 坏签名不再崩成 50000，改为视同缺失走重签自愈
- [`37d162d`](https://github.com/walnut-admin/walnut-admin/commit/37d162dbcecff11f219f8cc816c5fe4963d9241f) by @Zhaocl1997 **server** 90 天留存 purge 后失效设备缓存，否则被删设备仍被缓存放行
- [`c5b8ecc`](https://github.com/walnut-admin/walnut-admin/commit/c5b8ecc590c151f4c5335fd6aeb726f2acc58898) by @Zhaocl1997 **server** 列表分页壳/list 行子集/nickName nullable 的 swagger 标注与生成物同步
- [`f774b85`](https://github.com/walnut-admin/walnut-admin/commit/f774b8567c98e7162006b7559f2fbcc76f4d5e0b) by @Zhaocl1997 **server** role/device/locale 等 list 端点的行 schema 与必填性存量收尾
- [`5aa2d37`](https://github.com/walnut-admin/walnut-admin/commit/5aa2d377d416151d8291f7beea140cd7a2fbeb3b) by @Zhaocl1997 **server** menu update 真 partial 语义与 filterTree 递归过滤
- [`f6c4678`](https://github.com/walnut-admin/walnut-admin/commit/f6c4678f72056227c1772894bd6572fe766877b4) by @Zhaocl1997 **server** password 身份落库改走 AES 加密与盐化哈希
- [`6f25ed4`](https://github.com/walnut-admin/walnut-admin/commit/6f25ed45ab6d6dbd95d36827dec40c0de2d984c1) by @Zhaocl1997 **server** TOTP unbind 同步账号 mfa_setup
- [`79d1ffe`](https://github.com/walnut-admin/walnut-admin/commit/79d1ffec5d5380e788846450c8c61a30680c2667) by @Zhaocl1997 **server** update DTO 推广 preserveAbsent 真 PATCH 语义
- [`33a4948`](https://github.com/walnut-admin/walnut-admin/commit/33a494824b394ad60ec8e389990849e21e61def3) by @Zhaocl1997 **server** finishChangePassword 改 upsert——无口令用户可设初始密码
- [`77e5ac4`](https://github.com/walnut-admin/walnut-admin/commit/77e5ac43e5669f8017117710a7d63fcfa4e5896a) by @Zhaocl1997 **server** 锁屏缓存 fail-open 与空哈希锁死修复
- [`1b64978`](https://github.com/walnut-admin/walnut-admin/commit/1b64978bd5e352a5824eadcb1be28fd543d2b459) by @Zhaocl1997 **server** 腾讯云配置面清理收尾，hbs 模板还原（oxfmt 边界）
- [`31c0dac`](https://github.com/walnut-admin/walnut-admin/commit/31c0dacdcd1d6339f8c3a258ed97577d415b32c0) by @Zhaocl1997 **admin** 部门树 40105 根因修复，废弃菜单删除——两条 e2e fixme 清零
- [`992041e`](https://github.com/walnut-admin/walnut-admin/commit/992041ebdc5e53b6173873a335f6fe5135f86ef5) by @Zhaocl1997 **server** 消除类实例展开丢方法隐患 20 处（no-misused-spread 清零）
- [`07484de`](https://github.com/walnut-admin/walnut-admin/commit/07484dea6a9c675204d9524f89257c20b9799a73) by @Zhaocl1997 **server** 清零其余 13 条 type-aware 诊断（oxlint --type-aware 归零）
- [`2b5993a`](https://github.com/walnut-admin/walnut-admin/commit/2b5993a4bb8e2d22fe4fa4fa8f069aa95ced3e4a) by @Zhaocl1997 **server** operate-log 漂移纠正迁移、软删清锁缓存、env 类型 drift spec、SMS 死键清场
- [`97c1d92`](https://github.com/walnut-admin/walnut-admin/commit/97c1d92543985e3d0de1299347cbb426cea4135a) by @Zhaocl1997 **server** 摘除 OAuth 双 strategy 的 @ts-nocheck，真实类型化清零 137 any
- [`964b333`](https://github.com/walnut-admin/walnut-admin/commit/964b3332d3e67b5a61daec0fb35da3e36903b9d6) by @Zhaocl1997 **deploy** C10 运维三项落地——Redis maxmemory、CAP 持久卷、Admin UI 口径
- [`aa4f5c1`](https://github.com/walnut-admin/walnut-admin/commit/aa4f5c1be4d10b5d63e6ae19b398607093bf66a6) by @Zhaocl1997 **server** 契约收口 C0——BasicMode scope、错误码缺口与死物清理
- [`de35485`](https://github.com/walnut-admin/walnut-admin/commit/de3548512f67f901b019328930333657cebca80c) by @Zhaocl1997 **server** 契约收口 C0 修复——移除 system:user:deleteMany 死权限 seed 行
- [`3332d11`](https://github.com/walnut-admin/walnut-admin/commit/3332d11f1a135891cfaf1c315329b5af6b830bf8) by @Zhaocl1997 **server** locale 响应 schema 按 wire 事实拆分（review P2-1）
- [`9b661c5`](https://github.com/walnut-admin/walnut-admin/commit/9b661c5f122982809673ae6437a2026cc6df7771) by @Zhaocl1997 **server** seed 删除死权限行（C3）
- [`9d6e67b`](https://github.com/walnut-admin/walnut-admin/commit/9d6e67b59813cd45ee5905d1eadda557191e802e) by @Zhaocl1997 **server** 字典 seed 对齐 contract 枚举——4 张漂移字典 + 缺失 label 翻译（C7）
- [`ba63356`](https://github.com/walnut-admin/walnut-admin/commit/ba633560a81d435e0950f87007befec83331d8ee) by @Zhaocl1997 **server** 缓存单删防呆——保护集抽单一常量，受保护类型拒绝删除（C7 review P2）
- [`cfcfd33`](https://github.com/walnut-admin/walnut-admin/commit/cfcfd33a518cd3dd1fbf833f577dace5e7b7257c) by @Zhaocl1997 **server** 敏感验证 mfa credential 条件长度校验（C10-1 P3-4）
- [`ab8f345`](https://github.com/walnut-admin/walnut-admin/commit/ab8f345f8e5b3fe7db0cae5d2377401e1cee9f71) by @Zhaocl1997 **server** MFA 失败留痕与 TOTP 启用判据加 secret 非空（C10-1 P3-2/P3-3）
- [`2fe957a`](https://github.com/walnut-admin/walnut-admin/commit/2fe957a1707beaba191fe642652ac7c82164f200) by @Zhaocl1997 **server** 性别入参兼容字典字符串值（宽进严收）

### 性能

- [`9d09c27`](https://github.com/walnut-admin/walnut-admin/commit/9d09c27908b77812bbd4a63b11cd7a2091d59ff9) by @Zhaocl1997 **server** L2+L3 优化包——列表 sort 白名单收紧索引支撑列，appSettings 读取 memo 化
- [`30f9dd3`](https://github.com/walnut-admin/walnut-admin/commit/30f9dd35caab7a82de828706967cc408d9093d0f) by @Zhaocl1997 **server** 定时任务链路 N+1 与两两匹配治理（MFA 收敛 + 设备活性）
- [`4b0eb49`](https://github.com/walnut-admin/walnut-admin/commit/4b0eb4999e1ca9b183501ec47b56a5a345649fa7) by @Zhaocl1997 **server** getCurrentUserDeviceList 2N 查询改两条批量 IN（9→3 条语句）

### 重构

- [`e3c8e4b`](https://github.com/walnut-admin/walnut-admin/commit/e3c8e4bf771fb77fc5aad4ffe7aba277f6b4c42e) by @Zhaocl1997 **server** DTO 层清理三连——删死文件、_id 幽灵退役、常量搬家
- [`356f872`](https://github.com/walnut-admin/walnut-admin/commit/356f872b61c8c415b1ea2531d10f9e96f8cd1fd4) by @Zhaocl1997 **server** schema 层并入 dto——24 个基座类改 DTOBase，schema 目录消失
- [`b19f508`](https://github.com/walnut-admin/walnut-admin/commit/b19f50860404530681d35f9e53cd52d84e69fd77) by @Zhaocl1997 **server** menu meta 三源归一 + Create/Update 口径统一 + DTO 漂移守卫
- [`bb50281`](https://github.com/walnut-admin/walnut-admin/commit/bb502811f24798aa7a96a1a178184949868f7b45) by @Zhaocl1997 **server** L1 de-Mongo 命名清理——populated 键/WalnutDB 族/modelName 值/durationMs
- [`af97bbb`](https://github.com/walnut-admin/walnut-admin/commit/af97bbbb4eb0d5fd1a5bfff5739816fe10d572dc) by @Zhaocl1997 **server** 技术层拆 tech-base/tech-assemble 与 token 迁回 ip
- [`856ea14`](https://github.com/walnut-admin/walnut-admin/commit/856ea1416016100b2cbc6714e921d1a12401e125) by @Zhaocl1997 **server** 数据面下沉 Repository 与 health 探针服务
- [`5205772`](https://github.com/walnut-admin/walnut-admin/commit/5205772ce0839a5b88bc93936e41263a42cacdaa) by @Zhaocl1997 **server** DTO 硬规矩清理（问号字段与裸 class-validator）
- [`3e16a11`](https://github.com/walnut-admin/walnut-admin/commit/3e16a11cfb9c753e8713faf598add28eddcda8ba) by @Zhaocl1997 **server** 锁端口化、域缓存显式化、Repository 收敛为两模式
- [`d9f4233`](https://github.com/walnut-admin/walnut-admin/commit/d9f4233e7c5d52ef29222a18f86d150200561168) by @Zhaocl1997 **server** 切断 guards barrel 到 cap.service 的边，worker 换 AppCoreModule 入口
- [`e623f80`](https://github.com/walnut-admin/walnut-admin/commit/e623f8063afaf26e8fdd0326adfe74376a284344) by @Zhaocl1997 **server** 删掉指纹派生的两个死函数，换成机械断言
- [`41be94a`](https://github.com/walnut-admin/walnut-admin/commit/41be94ab4f046e2a9fed7a858e848f842a9f5a91) by @Zhaocl1997 **server** 删掉死库 libs/delay，注册面与文档计数一起清
- [`add9481`](https://github.com/walnut-admin/walnut-admin/commit/add9481be337a16849aab03b61ab33cb224061c8) by @Zhaocl1997 **server** libs/context 并入 libs/als，注册面守卫补到能机械拦
- [`9238dcc`](https://github.com/walnut-admin/walnut-admin/commit/9238dcc885b2cb06ab7aca675cbafe2aa8c95ca6) by @Zhaocl1997 **server** 测试目录重整——接口按模块、集成按领域、单测收进 __tests__/
- [`1d48448`](https://github.com/walnut-admin/walnut-admin/commit/1d4844870765a60b3208a7416b5c8bda22993383) by @Zhaocl1997 **server** 事务配对角逐收敛到 withQueryRunnerTransaction
- [`8f409b1`](https://github.com/walnut-admin/walnut-admin/commit/8f409b133edf48584fae29845b63eab747b6344a) by @Zhaocl1997 **server** 删死方法 verifyHash，并给 libs/crypto 补上第一份单测
- [`d3cd2b5`](https://github.com/walnut-admin/walnut-admin/commit/d3cd2b5c17c59ed550d83dfa1246106578b3a582) by @Zhaocl1997 **server** 退役 DEVICE_ID_ENCRYPTION_KEY（0 消费者，部署契约同步缩到 4 个）
- [`6327b6c`](https://github.com/walnut-admin/walnut-admin/commit/6327b6c69233780166c23d560915e7fb886b6cc3) by @Zhaocl1997 **server** 启用 noImplicitOverride/noImplicitReturns 等 4 严格旗并清零 37 处
- [`5c0c7af`](https://github.com/walnut-admin/walnut-admin/commit/5c0c7af3be909582adb757c5f25508749cd0fe3a) by @Zhaocl1997 **server** 启用 noUnusedLocals/noUnusedParameters 并清零 39 处
- [`8f2ec60`](https://github.com/walnut-admin/walnut-admin/commit/8f2ec60be1a2eba8726483c86ca664071f099b16) by @Zhaocl1997 **server** oxlint server 段启用 7 条规则并清零命中（no-deprecated 暂缓）
- [`75f0703`](https://github.com/walnut-admin/walnut-admin/commit/75f0703e73f309ed79faa2b4513ff92f22aacd89) by @Zhaocl1997 **tooling** 全仓启用 noUncheckedIndexedAccess 并清零（三刀约 990 处）
- [`e4b4350`](https://github.com/walnut-admin/walnut-admin/commit/e4b435010e258318c2814ebc9abf955326486f3c) by @Zhaocl1997 **server** P1–P4 tsconfig 瘦身——单真源 + CLI 原生注入，配置 -73%
- [`7556bb2`](https://github.com/walnut-admin/walnut-admin/commit/7556bb29f0e3f2a08585fbb3ed0baf3bcc1d07bf) by @Zhaocl1997 **server** 契约收口 C1——删除 google 死 DTO（AuthGoogleDTO）
- [`7026a58`](https://github.com/walnut-admin/walnut-admin/commit/7026a584db0e08977619ccc27f0987e299ba5302) by @Zhaocl1997 **server** 权限码改引用 contract 并清理死常量（C3）
- [`f5b461d`](https://github.com/walnut-admin/walnut-admin/commit/f5b461d942f0f345d81c25a4b3556c512d533c41) by @Zhaocl1997 **server** wire 枚举真源改 re-export 壳 + 魔法串清理（C5）
- [`4f19822`](https://github.com/walnut-admin/walnut-admin/commit/4f19822c9b3766ced7281fa314bb128eb1adacce) by @Zhaocl1997 **server** 残留魔法串常量化 + 方法子集显式化 + import 归位（C5 review P3）
- [`0ed3d55`](https://github.com/walnut-admin/walnut-admin/commit/0ed3d552164942c8577c8f25d574773108315501) by @Zhaocl1997 **server** SharedUserAgentDTO implements contract 纯类型（X1）
- [`11fca54`](https://github.com/walnut-admin/walnut-admin/commit/11fca5450f71620f9713e66df0be151264f97ada) by @Zhaocl1997 **server** 消费 contract 的信封类型与 uuid/id 分隔符判据

### 基建（CI / 构建 / 部署）

- [`396320b`](https://github.com/walnut-admin/walnut-admin/commit/396320b42e12214f7e5bf9b8652e7c9f8f64c97d) by @Zhaocl1997 **tooling** oxfmt 正式接入，ESLint 拆除 stylistic，format:check 进门禁三表
- [`6086088`](https://github.com/walnut-admin/walnut-admin/commit/60860886f37d45c7997e076de794973eaa162319) by @Zhaocl1997 **pnpm** tsrs 影子接线（types:check:tsrs report-only），server tsBuildInfo 分离
- [`6e0e68d`](https://github.com/walnut-admin/walnut-admin/commit/6e0e68db007611fdc41a46f6be2687d884bc2857) by @Zhaocl1997 **pnpm** tsrs 整批转正——types:check 主脚本切换，影子面退役
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）
- [`a5b2a5e`](https://github.com/walnut-admin/walnut-admin/commit/a5b2a5ee17113e3eeb51ae225d5a70d4d1d25aa3) by @Zhaocl1997 **pnpm** vitest 5.1.2 升级，contract test/build dist 竞态修复，test:debug 修复
- [`bcbf504`](https://github.com/walnut-admin/walnut-admin/commit/bcbf504fbf4c68b35ee12b34836d6f528cbb4a56) by @Zhaocl1997 **server** 启用 isolatedModules（SWC 逐文件形态的对齐约束）

## 0.1.0

### 新功能

- [`b63ec42`](https://github.com/walnut-admin/walnut-admin/commit/b63ec42ad270db58522cf0d1385a432fb94b4175) by @Zhaocl1997 three-repo monorepo merge — Phase 1 complete
- [`5c8fbd8`](https://github.com/walnut-admin/walnut-admin/commit/5c8fbd8eb9f49c7265103d2e5eab2b3ca7046c76) by @Zhaocl1997 **contract** create @walnut/contract, consolidate shared types/constants across frontend and backend
- [`b4db0d2`](https://github.com/walnut-admin/walnut-admin/commit/b4db0d2b34015e55e6dda6a04b88ebdc66a718f9) by @Zhaocl1997 dotenvx encrypted env management + staging->stage unification
- [`f00f980`](https://github.com/walnut-admin/walnut-admin/commit/f00f98089af3800384f85cac38802a16842bc20e) by @Zhaocl1997 add turbo boundaries with tag-based architecture enforcement
- [`baf5207`](https://github.com/walnut-admin/walnut-admin/commit/baf52075dc83dd36d146cf16df76998f98509ab6) by @Zhaocl1997 selective barrel exports for all packages, add ADR 0013
- [`10e2a7a`](https://github.com/walnut-admin/walnut-admin/commit/10e2a7ad82cb181b13c26cdca3b095f7efcd0f91) by @Zhaocl1997 migrate token types to contract, add API route constants (Batch 2)
- [`04130cf`](https://github.com/walnut-admin/walnut-admin/commit/04130cf295d6bb7acfbade28b4becb5097859f48) by @Zhaocl1997 Step 2.1 — add socket/cookie/token/AES-GCM constants to contract, de-duplicate across FE/BE
- [`8f29a8b`](https://github.com/walnut-admin/walnut-admin/commit/8f29a8bac705aa86e7d840c5ad467d524e2e9cf9) by @Zhaocl1997 Phase 2 steps 2.3+2.5 — pagination type doc, server consts to contract re-exports
- [`a0e2575`](https://github.com/walnut-admin/walnut-admin/commit/a0e2575c76c9b83f14bfaa3434b0d8403235e1c9) by @Zhaocl1997 **docker** add multi-stage Dockerfile for @walnut/server
- [`599622d`](https://github.com/walnut-admin/walnut-admin/commit/599622d0954cc6051c2bf79c38bbaba624211475) by @Zhaocl1997 **deploy** add docker-compose orchestration with nginx entry (brotli, internal network)
- [`64512cc`](https://github.com/walnut-admin/walnut-admin/commit/64512cc754ca6d3af00f71b782615ebeca9a9f0e) by @Zhaocl1997 **tooling** 文档门禁扩到 markdown 链接 + R11 收尾（又抓出 17 类真失效）
- [`ca07d53`](https://github.com/walnut-admin/walnut-admin/commit/ca07d532bb10416e41e200eed4a5922c36831134) by @Zhaocl1997 **tooling** 新增共享测试预设 @walnut/vitest-config（第 6 个 tooling 包，P3-14）
- [`f70d9e5`](https://github.com/walnut-admin/walnut-admin/commit/f70d9e5ac6f29113e5acd8b70c5d21322f74fca7) by @Zhaocl1997 **tooling** 别名门禁扩到 apps/server/libs 下的文档（P2-22）
- [`f0f2636`](https://github.com/walnut-admin/walnut-admin/commit/f0f2636d86b7c7d1783bba4ab241bcbb316348de) by @Zhaocl1997 **tooling** 新增本地规则「注释里不许有 emoji」+ 全仓清理存量
- [`4215de0`](https://github.com/walnut-admin/walnut-admin/commit/4215de07ee119fbdc9716b7bff761e1ff1035c96) by @Zhaocl1997 **server** 初始化数据（seed）进仓，并留下「哪些刻意不进」的判据
- [`71c8b7c`](https://github.com/walnut-admin/walnut-admin/commit/71c8b7c5e3f07445daba8045bbf858a9e9ce0b7f) by @Zhaocl1997 **tooling** 新增 `pnpm db:seed` —— 初始化数据播种（幂等；app_key 现生成）
- [`8db6801`](https://github.com/walnut-admin/walnut-admin/commit/8db680112af00935ebaf09c43b82c259d1294237) by @Zhaocl1997 **tooling** 新增 `pnpm db:export` + `--with-areas`（seed 数据从此"可再生成"）
- [`7426bfc`](https://github.com/walnut-admin/walnut-admin/commit/7426bfcf4d0068c4fb97feda2e446418231c3192) by @Zhaocl1997 **tooling** 新增 `pnpm lint:emoji` —— 注释里不许有 emoji（跨所有被跟踪文本文件）+ 常驻文档去 emoji

### 修复

- [`576964d`](https://github.com/walnut-admin/walnut-admin/commit/576964d1002b07c33237adda15e1b1251964f851) by @Zhaocl1997 **eslint** move @antfu/eslint-config to catalog, declare in all consumers
- [`7026428`](https://github.com/walnut-admin/walnut-admin/commit/7026428e534ddf55503b9520e7573737e58a0bb0) by @Zhaocl1997 add VITE_* env tracking to turbo.json, document toolchain divergence as ADR 0012
- [`269b88a`](https://github.com/walnut-admin/walnut-admin/commit/269b88a86f8db660f1da315e8e601e5a5a755ff5) by @Zhaocl1997 resolve remaining type errors after contract consolidation
- [`99e6170`](https://github.com/walnut-admin/walnut-admin/commit/99e6170d7d6c96676456a87b479bea1b3570aacb) by @Zhaocl1997 resolve remaining lint/boundary issues, update ADR docs
- [`bcbc357`](https://github.com/walnut-admin/walnut-admin/commit/bcbc357fbf9c376a62e15d2250c71956226c05e1) by @Zhaocl1997 **server** lint fix
- [`7e4b858`](https://github.com/walnut-admin/walnut-admin/commit/7e4b85889cfa33d7183ad0a28eb8d67ca336227f) by @Zhaocl1997 **server** align prod build with monorepo layout (swcrc minify, app name, Docker CMD)
- [`134f057`](https://github.com/walnut-admin/walnut-admin/commit/134f0577fe9f4779b7f9ed1679b40aceb771f8ce) by @Zhaocl1997 **admin** enable brotli precompression, fix server prod paths, update env docs
- [`fd875a2`](https://github.com/walnut-admin/walnut-admin/commit/fd875a281275ec69ca9c79de48f80358e9f43b87) by @Zhaocl1997 **docker** pnpm deploy with --legacy flag (no inject-workspace-packages)
- [`2b8fbda`](https://github.com/walnut-admin/walnut-admin/commit/2b8fbdaa69c6f4dae5d5a65ca9f03d725084f4de) by @Zhaocl1997 **server** 补全 production/stage 缺失的 USER_ID 加密密钥
- [`d0ac65b`](https://github.com/walnut-admin/walnut-admin/commit/d0ac65b0a0702d67ea71955930bffbdd52aedb5f) by @Zhaocl1997 **server** 清理 jest 残留依赖并修复 vitest 测试链路
- [`b6ac29a`](https://github.com/walnut-admin/walnut-admin/commit/b6ac29ae4abc0e0339725814efefed0c61a59fb2) by @Zhaocl1997 **server** setup-env 纳入基础 .env 加密，修复 CI 构建缺变量
- [`6fdd679`](https://github.com/walnut-admin/walnut-admin/commit/6fdd6795811a2874777de4d6652e86fb72fdc864) by @Zhaocl1997 **server** staging 构建落到独立的 dist-stage（P3-22）
- [`d4089e3`](https://github.com/walnut-admin/walnut-admin/commit/d4089e3254de4b0379cd8446a467ae641cc74932) by @Zhaocl1997 **tooling** lint 的 --concurrency=auto 换成固定 4（12 worker 偶发 0xC0000005）

### 性能

- [`6ad21c7`](https://github.com/walnut-admin/walnut-admin/commit/6ad21c7a865396dbefdc4591a70ec9eb38976afa) by @Zhaocl1997 **deploy** docker 构建接入 buildx gha 缓存，依赖安装层跨运行命中

### 重构

- [`609722b`](https://github.com/walnut-admin/walnut-admin/commit/609722b0c5e1c8ca51d8dd9f7e999c911b193ac9) by @Zhaocl1997 **server** rename @walnut/* lib aliases to @walnut-server/*
- [`5b60b02`](https://github.com/walnut-admin/walnut-admin/commit/5b60b0257095260a47ed78abf5139eaca9c3c188) by @Zhaocl1997 **skills** 整合 skill 到 .claude/skills/，中文化并精简为约束型
- [`bfa000d`](https://github.com/walnut-admin/walnut-admin/commit/bfa000d6185048cabf01a5f83295b6b4291db15f) by @Zhaocl1997 **packages** restructure monorepo packages — honest naming, clean separation
- [`94ee4c7`](https://github.com/walnut-admin/walnut-admin/commit/94ee4c7050147e9046ed00f1c2e548080fb9674d) by @Zhaocl1997 **server** extract shared tsconfig.lib.base.json, remove tsconfig.schema.json
- [`c1f2c8a`](https://github.com/walnut-admin/walnut-admin/commit/c1f2c8adef9cecc129fc9020dd82010efbd433f2) by @Zhaocl1997 **lint** extract shared @walnut/eslint-config package, add curated barrel exports
- [`862bb0f`](https://github.com/walnut-admin/walnut-admin/commit/862bb0f24b472dac92c2ba42955f3e70ae8c60d1) by @Zhaocl1997 remove cross-package tsconfig paths, clean unnecessary devDependencies
- [`dd7a25c`](https://github.com/walnut-admin/walnut-admin/commit/dd7a25c8fd1cf112269ea1490112b3d86178b126) by @Zhaocl1997 direct contract consumption — remove server wrapper layers and admin indirect imports
- [`2f8cb86`](https://github.com/walnut-admin/walnut-admin/commit/2f8cb86e9a946ae92b5d7fd08f556091b581f9f2) by @Zhaocl1997 **release** 接入 changelog-github per-package CHANGELOG，移除 git-cliff 并统一 repository
- [`1dc9e10`](https://github.com/walnut-admin/walnut-admin/commit/1dc9e100e6331e709a99d99c9aac3a13295950c8) by @Zhaocl1997 **server** remove env template dirs, keep env-encrypted (comments as template) + env-local
- [`80cc7f0`](https://github.com/walnut-admin/walnut-admin/commit/80cc7f00140d2ac3e002699b0e1b24dc411109f6) by @Zhaocl1997 **server** 事务拦截器改用 @InjectConnection 注入
