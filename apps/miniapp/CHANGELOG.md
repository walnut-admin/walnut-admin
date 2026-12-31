# @walnut/miniapp

## 0.4.5

### 修复

- [`2083e75`](https://github.com/walnut-admin/walnut-admin/commit/2083e7576d21e917707e985d89a1e12535d25215) by @Zhaocl1997 **miniapp** 同步设备 RSA 随机池与 keygen 预留至 512 KiB

## 0.4.3

### 新功能

- [`dfa7bc8`](https://github.com/walnut-admin/walnut-admin/commit/dfa7bc8c11d7c7223c974e309fa2b2c1ecd4d692) by @Zhaocl1997 **miniapp** 登录通道与扫码确认对齐服务端能力口径

## 0.4.1

### 新功能

- [`389afcc`](https://github.com/walnut-admin/walnut-admin/commit/389afccef25183f51b01c9f154137654203eafe7) by @Zhaocl1997 **server** unify TOTP self-service, open shared capabilities and repair journey auth

## 0.4.0

### 新功能

- [`36fa10e`](https://github.com/walnut-admin/walnut-admin/commit/36fa10e8c8663d5284001fddbb5e55e3e27f9d62) by @Zhaocl1997 **miniapp** add R2-B sign-key recovery flow and reset gate
- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`5e674da`](https://github.com/walnut-admin/walnut-admin/commit/5e674da7f36ccd9a4d4ffb1ef2d6e8b98da5c7e1) by @Zhaocl1997 **server** response signing v3, SignGuard split and MFA login fix
- [`9d0257d`](https://github.com/walnut-admin/walnut-admin/commit/9d0257db1e5cc158af2649fdb69c9662c16ba983) by @Zhaocl1997 **sdk** split sign-sdk, move primitives to crypto-sdk, add device identity SDK core
- [`f73cfe6`](https://github.com/walnut-admin/walnut-admin/commit/f73cfe678d500f2f4288027e3ba10db3726714d6) by @Zhaocl1997 **server** remove signing legacy, integrate device SDK and add docs norms
- [`6e9e1c1`](https://github.com/walnut-admin/walnut-admin/commit/6e9e1c1fe9849bc0ca11d5f3c87e1e7b2d623c7b) by @Zhaocl1997 **admin** integrate error presentation and device-block UX across three surfaces
- [`e610f26`](https://github.com/walnut-admin/walnut-admin/commit/e610f26191d37895a9a4d61504dcc52b30ed413b) by @Zhaocl1997 **docs** add error-code evidence archive and flow guides
- [`452f51b`](https://github.com/walnut-admin/walnut-admin/commit/452f51b5aa2e37cd82ac1d366dd08289379e4d90) by @Zhaocl1997 **security** make request and response signing v3-only

### 修复

- [`0373d9d`](https://github.com/walnut-admin/walnut-admin/commit/0373d9d6532b960e531c1282dc3d8db48537d5ad) by @Zhaocl1997 **miniapp** sync v3 review fixes and Round12 validation formatting
- [`b671c43`](https://github.com/walnut-admin/walnut-admin/commit/b671c43bc33975a8e2f65f694c49e19db7dfaf92) by @Zhaocl1997 **miniapp** disable identifier mangling for DevTools enhanced compile
- [`bdfbb98`](https://github.com/walnut-admin/walnut-admin/commit/bdfbb98089430f4f61243a4ac2d2dea2fbc96e45) by @Zhaocl1997 **server** allow native refresh origin for revoked token reasons
- [`c1ca941`](https://github.com/walnut-admin/walnut-admin/commit/c1ca941586937ed055ea62672c9ed463bc68edfb) by @Zhaocl1997 **admin** seed roles count header and localize lock page copy
- [`ee441ca`](https://github.com/walnut-admin/walnut-admin/commit/ee441cac1e7e74650ff4c9b7fae4e492b83232cb) by @Zhaocl1997 **session-key** reconcile before 40125 heal across clients

## 0.3.0

### 新功能

- [`6e6bd39`](https://github.com/walnut-admin/walnut-admin/commit/6e6bd39a8a8849377da9d4872392aef369c5de34) **miniapp** load real permissions and guard hidden pages
- [`4770ca3`](https://github.com/walnut-admin/walnut-admin/commit/4770ca3240fa9cd163a995f0b7ff9871cf2a2b24) **miniapp** encrypt persisted auth credentials with AES-GCM vault
- [`994a2fd`](https://github.com/walnut-admin/walnut-admin/commit/994a2fd1577e32f56178e722048dfc752665fe9c) **miniapp** gate QR confirmation by unified auth capabilities
- [`cef6ef7`](https://github.com/walnut-admin/walnut-admin/commit/cef6ef77158996d87c352d5b64f7eafe64470c0d) **miniapp** drop app-password login and stay OTP-only
- [`e5b07e7`](https://github.com/walnut-admin/walnut-admin/commit/e5b07e7accc03ab5d77125ea81e1d38ecc3be127) **miniapp** implement WXWebAssembly CAP and OPAQUE auth
- [`b93dbf0`](https://github.com/walnut-admin/walnut-admin/commit/b93dbf0a4f59697aca4647dba8d296d977493a3c) **miniapp** add device trust, legal pages, profile age, and keepalive hardening
- [`69f497f`](https://github.com/walnut-admin/walnut-admin/commit/69f497fe292d439a0893168b036a69e2ce8765f0) **sign-sdk** add multi-end request signing SDK and pilot integrations
- [`4dda3c3`](https://github.com/walnut-admin/walnut-admin/commit/4dda3c3135ccac8ef98077940a9e02776dd1cfb7) **sign-sdk** merge multi-end request signing SDK pilot
- [`a36bbaa`](https://github.com/walnut-admin/walnut-admin/commit/a36bbaa2d76ba0d641514db01a941b7be282a7ca) **sign-sdk** fold native key id into X-Sign v1 envelope
- [`b0c0986`](https://github.com/walnut-admin/walnut-admin/commit/b0c09861674d10a5138a1e1e4109494004f66054) **miniapp** 接入 @walnut/request 业务请求层
- [`b4bb4ed`](https://github.com/walnut-admin/walnut-admin/commit/b4bb4edcf9f0034fd3a86846d4cdc33384262761) **auth-sdk** wire miniapp and mobile session ports
- [`1d90e75`](https://github.com/walnut-admin/walnut-admin/commit/1d90e755941e6c10e7589cb142d07615c2a08176) **storage-sdk** adapt miniapp v2 migration and mobile Keystore AAD
- [`f276dbf`](https://github.com/walnut-admin/walnut-admin/commit/f276dbf4b06d523cf1379266ddc1a3646c4104c0) **request** add four-end error-code decision matrix
- [`7115f9e`](https://github.com/walnut-admin/walnut-admin/commit/7115f9e47dc37f5662efc8fff76058d678d90889) **miniapp** auto-recover keyring backup, wire KID rotation and memory zeroization
- [`356ed89`](https://github.com/walnut-admin/walnut-admin/commit/356ed89a6df5a55e6c5c820d823475a657e9da9f) **server** unify per-session sessionExportKey across login methods and clients
- [`544fd98`](https://github.com/walnut-admin/walnut-admin/commit/544fd9858042e70b3b80be67211943e90a9232f7) **miniapp** native RSA PoP handshake and browser-only signing
- [`82e39a0`](https://github.com/walnut-admin/walnut-admin/commit/82e39a018b2ab4746ec24a3ee16131bee97198c0) **sign-sdk** add sign v2 protocol across four ends and guard
- [`435ba90`](https://github.com/walnut-admin/walnut-admin/commit/435ba90d40a98e4b885684602d75c4fab9ed68d0) **server** require old-key proof for sign rotation and add secure reset (R2-B)
- [`9e3b0ee`](https://github.com/walnut-admin/walnut-admin/commit/9e3b0eeeb0d5b4ff3c921ff3e1158fc445fb97de) **server** high-value response signing (X-Response-Sign) with fail-closed client verify
- [`1f06018`](https://github.com/walnut-admin/walnut-admin/commit/1f06018bbbb3ac33634454bf6a580f1d69faf147) **sign-sdk** add sign v2 protocol across four ends and guard
- [`8a04d70`](https://github.com/walnut-admin/walnut-admin/commit/8a04d70cf94779c32c73911f78888aae7e09fedd) **server** one-time sensitive step-up tickets replace device grant

### 修复

- [`ee8f70b`](https://github.com/walnut-admin/walnut-admin/commit/ee8f70bfb2219db5342269a132c285b2e47994be) **miniapp** preserve session on 40122 sign channel failure
- [`d422e9b`](https://github.com/walnut-admin/walnut-admin/commit/d422e9bea29eff578f42720917b21e1348e08260) **miniapp** fix Wot event handling, profile guards, and auth flows
- [`4ce687a`](https://github.com/walnut-admin/walnut-admin/commit/4ce687acb8c1fb6a28ba502c8dc5a3d574d26731) **contract** expose native sign headers in the CORS allowlist
- [`28f339f`](https://github.com/walnut-admin/walnut-admin/commit/28f339fdbfeb5e6dcd80031770cab8d384a714cb) **miniapp** revoke session on logout before local clear
- [`bfd5b2b`](https://github.com/walnut-admin/walnut-admin/commit/bfd5b2b033448a9eefc519158f53a3b90fb4ef9f) **miniapp** create vault keyring on DevTools not-found error
- [`8de04de`](https://github.com/walnut-admin/walnut-admin/commit/8de04de2d4cd8830b0f8d7a1c8ba5cc2ac784d2e) **sign-sdk** align wire body/query signing across clients
- [`e0fb1d2`](https://github.com/walnut-admin/walnut-admin/commit/e0fb1d2496e7ca8da21c7c1951bcc4c9c03d9064) **miniapp** fail closed on empty keyring and write atomically
- [`f5320f4`](https://github.com/walnut-admin/walnut-admin/commit/f5320f438016902e7df17614c98a837e0f913ae6) **miniapp** route native 40118/40119 and align 40100 override
- [`7b34afc`](https://github.com/walnut-admin/walnut-admin/commit/7b34afcc9a550490b58c6df504b40564a7f248a0) **miniapp** require rotated refresh token for mfa
- [`24cca67`](https://github.com/walnut-admin/walnut-admin/commit/24cca678180c03753c2bfa98a05ddd7bd90e3749) **miniapp** keep sign-free locale unsigned; align runtime session seeds
- [`a33e8d5`](https://github.com/walnut-admin/walnut-admin/commit/a33e8d5384605ddf3e75c66fc0598507dc073e3d) **server** align response-sign with sign-v2 session hash and add real API E2E
- [`33a6fcd`](https://github.com/walnut-admin/walnut-admin/commit/33a6fcd456923a8b07e91d8ec8f3f031cfa6b7fe) **server** final round7 lint, format and contract approvals
- [`a573de3`](https://github.com/walnut-admin/walnut-admin/commit/a573de312d4dadad5a0e069c848201c2d5d5eb64) **server** harden required v2 paths and reset step-up policies
- [`ad77497`](https://github.com/walnut-admin/walnut-admin/commit/ad7749750131f79852eab0ac23ac19b13b04d36b) **mobile-app** use valid silent endpoint policy for reset

### 重构

- [`5d16f00`](https://github.com/walnut-admin/walnut-admin/commit/5d16f00f624c8d17b5b0116d1654d15a6840cee6) **auth-sdk** move refresh retry and failure policy to request
- [`82c4c38`](https://github.com/walnut-admin/walnut-admin/commit/82c4c38f6d98fe7fc10e1fbf097e09d691b69d65) **auth** name per-session key sessionDataKey
- [`c9bbdb3`](https://github.com/walnut-admin/walnut-admin/commit/c9bbdb390f2d4237c9c797f9b0693e95180023a2) **auth** remove OPAQUE exportKey special path; unify sessionDataKey
- [`48e50c4`](https://github.com/walnut-admin/walnut-admin/commit/48e50c474e462984d244282e3aa51b603da7d76d) **server** source exportKey client-side and stop server-issued sessionDataKey
- [`ee8ceb6`](https://github.com/walnut-admin/walnut-admin/commit/ee8ceb6280c4144a8d6662323cc0788ea11c4c05) **server** retire native signKey service and legacy interceptors

## 0.2.7

### 新功能

- [`85f91f3`](https://github.com/walnut-admin/walnut-admin/commit/85f91f34a2859e3771be1774dcf9575a0328a04d) by @Zhaocl1997 **miniapp** 声明 weapp-vite/wevu/Wot UI/Tailwind 依赖（Taro 暂留）
- [`cd94ec4`](https://github.com/walnut-admin/walnut-admin/commit/cd94ec47d4174a508b0cad4aff05fb035aa35619) by @Zhaocl1997 **miniapp** weapp-vite 构建配置与类型/Lint/Knip 骨架
- [`2646be5`](https://github.com/walnut-admin/walnut-admin/commit/2646be52ef3defb81674ddb863d7599d25350bb6) by @Zhaocl1997 **miniapp** wevu 应用壳与 tabBar 三页，移除 Taro 壳与旧页面
- [`cb85bac`](https://github.com/walnut-admin/walnut-admin/commit/cb85bac6130da0ff557fe5d2cdb5c0022a39c9ee) by @Zhaocl1997 **miniapp** 接入构建期 env 与 appPrelude webRuntime
- [`e239d23`](https://github.com/walnut-admin/walnut-admin/commit/e239d233bdf462e9a1fdefe6a6ca35002b61839d) by @Zhaocl1997 **miniapp** axios 请求层与首页真实接口接入（纯逻辑接缝 + 传输适配）
- [`e4bda41`](https://github.com/walnut-admin/walnut-admin/commit/e4bda41baf4b005ff214023a53b9a3382125a804) by @Zhaocl1997 **miniapp** 接入 Wot UI 组件库与 Tailwind 4（rem2rpx）
- [`e1b5390`](https://github.com/walnut-admin/walnut-admin/commit/e1b539080fba3d38553ef73075b757e03e67c2de) by @Zhaocl1997 **miniapp** tabBar 三页成型（首页请求卡片/组件演示/契约与构建信息）
- [`e62f6fe`](https://github.com/walnut-admin/walnut-admin/commit/e62f6fe97d86c98d0059266fae9791fbe9ab6640) by @Zhaocl1997 **miniapp** L1 联调打通（appid、DevTools UA 豁免、WeChat 白名单、e2e 超时适配）
- [`0a14008`](https://github.com/walnut-admin/walnut-admin/commit/0a14008ce422f2af25ad13f913864b17233d6c0b) by @Zhaocl1997 **miniapp** 登录/守卫/i18n/主题与导航接缝落地
- [`504fc3d`](https://github.com/walnut-admin/walnut-admin/commit/504fc3d13d8252e77adb048614fc11573c1ea4dc) by @Zhaocl1997 **miniapp** 页面动画/骨架屏/keep-alive 与动态菜单投影接入
- [`95e19e0`](https://github.com/walnut-admin/walnut-admin/commit/95e19e0e858fc4404431876d4d581273dee2e8a9) by @Zhaocl1997 **miniapp** 微信 openid 登录与 40109 自愈
- [`91bf73e`](https://github.com/walnut-admin/walnut-admin/commit/91bf73e53763572ddb1688c4028c708417a421cb) by @Zhaocl1997 **miniapp** OTP 登录页与 capabilities
- [`5d0ec67`](https://github.com/walnut-admin/walnut-admin/commit/5d0ec67121dabc641b7171d12ad5eb595bb25065) by @Zhaocl1997 **server** B4 app 密码与 reauth OTP
- [`4ac05f1`](https://github.com/walnut-admin/walnut-admin/commit/4ac05f13124da547281b7a0b489118bb368bcbe6) by @Zhaocl1997 **miniapp** MFA 与扫码确认 UI

### 修复

- [`ac3d817`](https://github.com/walnut-admin/walnut-admin/commit/ac3d817d149cbfcfb685eb642473d541ca73e83c) by @Zhaocl1997 **miniapp** 替换 miniprogram-automator 为 @weapp-vite 实现，移除 jimp 远古链
- [`807426d`](https://github.com/walnut-admin/walnut-admin/commit/807426d845dc056fbd1aaf872efa9f3c650d06f3) by @Zhaocl1997 **miniapp** 复审修复 keep-alive 跨账号泄漏与投影/校验缺口
- [`e1f3741`](https://github.com/walnut-admin/walnut-admin/commit/e1f37414d559ae78dc878144d53a44ccf9527538) by @Zhaocl1997 **miniapp** 移除管理端登录误导提示
- [`abb0883`](https://github.com/walnut-admin/walnut-admin/commit/abb0883170a4394207e4e22a3731fdd8e385c254) by @Zhaocl1997 **miniapp** 引导未绑定 MFA 的管理员

### 重构

- [`6280b0a`](https://github.com/walnut-admin/walnut-admin/commit/6280b0a9e8054050beba2bdf8c5ddca7f44a2173) by @Zhaocl1997 **miniapp** 请求层复用 @walnut/http（axios 实例 + 信封拦截器）

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`cefe54f`](https://github.com/walnut-admin/walnut-admin/commit/cefe54f34425a5dc6c399a1bf232ddb4905f6e1f) by @Zhaocl1997 **miniapp** 建微信小程序骨架（Taro Vue3，共享层 compile.include 打通）
