# @walnut/mobile-app

## 0.4.3

### 新功能

- [`3bea372`](https://github.com/walnut-admin/walnut-admin/commit/3bea37242479ef0493a1a821deeeefe6ec5418df) by @Zhaocl1997 **mobile-app** 请求准入统一并新增共享能力消费

## 0.4.1

### 新功能

- [`389afcc`](https://github.com/walnut-admin/walnut-admin/commit/389afccef25183f51b01c9f154137654203eafe7) by @Zhaocl1997 **server** unify TOTP self-service, open shared capabilities and repair journey auth

## 0.4.0

### 新功能

- [`43e8038`](https://github.com/walnut-admin/walnut-admin/commit/43e80380b00272037c4e97bbbee2f05394e5cc26) by @Zhaocl1997 **mobile-app** add R2-B sign-key recovery flow and reset gate
- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`5e674da`](https://github.com/walnut-admin/walnut-admin/commit/5e674da7f36ccd9a4d4ffb1ef2d6e8b98da5c7e1) by @Zhaocl1997 **server** response signing v3, SignGuard split and MFA login fix
- [`9d0257d`](https://github.com/walnut-admin/walnut-admin/commit/9d0257db1e5cc158af2649fdb69c9662c16ba983) by @Zhaocl1997 **sdk** split sign-sdk, move primitives to crypto-sdk, add device identity SDK core
- [`f73cfe6`](https://github.com/walnut-admin/walnut-admin/commit/f73cfe678d500f2f4288027e3ba10db3726714d6) by @Zhaocl1997 **server** remove signing legacy, integrate device SDK and add docs norms
- [`6e9e1c1`](https://github.com/walnut-admin/walnut-admin/commit/6e9e1c1fe9849bc0ca11d5f3c87e1e7b2d623c7b) by @Zhaocl1997 **admin** integrate error presentation and device-block UX across three surfaces
- [`e610f26`](https://github.com/walnut-admin/walnut-admin/commit/e610f26191d37895a9a4d61504dcc52b30ed413b) by @Zhaocl1997 **docs** add error-code evidence archive and flow guides
- [`452f51b`](https://github.com/walnut-admin/walnut-admin/commit/452f51b5aa2e37cd82ac1d366dd08289379e4d90) by @Zhaocl1997 **security** make request and response signing v3-only

### 修复

- [`c1ca941`](https://github.com/walnut-admin/walnut-admin/commit/c1ca941586937ed055ea62672c9ed463bc68edfb) by @Zhaocl1997 **admin** seed roles count header and localize lock page copy
- [`ee441ca`](https://github.com/walnut-admin/walnut-admin/commit/ee441cac1e7e74650ff4c9b7fae4e492b83232cb) by @Zhaocl1997 **session-key** reconcile before 40125 heal across clients

### 重构

- [`fcae7cf`](https://github.com/walnut-admin/walnut-admin/commit/fcae7cfc65d196141cb7e5a339ab68f8136b71d6) by @Zhaocl1997 **utils** drop v1 raw builder and move terminal auth copy

## 0.3.0

### 新功能

- [`d3f1b81`](https://github.com/walnut-admin/walnut-admin/commit/d3f1b81e4d9e643e4e246948387f9ea93cf5f709) **mobile-app** allow account QR ticket confirmation
- [`c6dc774`](https://github.com/walnut-admin/walnut-admin/commit/c6dc774fe65e8f764f5b1bdf07b157eee562a185) **server** require standard CAP for desktop and mobile app
- [`0509ebb`](https://github.com/walnut-admin/walnut-admin/commit/0509ebb9c43ffd2f4a1695e3755c1360535df4c6) **mobile-app** add unified OPAQUE password login
- [`9ec2d40`](https://github.com/walnut-admin/walnut-admin/commit/9ec2d40512aa9e8d1beeef72158554c47db64089) **mobile-app** support account MFA and profile age
- [`5638868`](https://github.com/walnut-admin/walnut-admin/commit/56388689b49daea3618608042685af755c91b3d1) **mobile-app** add profile UI and harden MFA transport and storage
- [`69f497f`](https://github.com/walnut-admin/walnut-admin/commit/69f497fe292d439a0893168b036a69e2ce8765f0) **sign-sdk** add multi-end request signing SDK and pilot integrations
- [`4dda3c3`](https://github.com/walnut-admin/walnut-admin/commit/4dda3c3135ccac8ef98077940a9e02776dd1cfb7) **sign-sdk** merge multi-end request signing SDK pilot
- [`a36bbaa`](https://github.com/walnut-admin/walnut-admin/commit/a36bbaa2d76ba0d641514db01a941b7be282a7ca) **sign-sdk** fold native key id into X-Sign v1 envelope
- [`2b2c365`](https://github.com/walnut-admin/walnut-admin/commit/2b2c3652cddd1058d0e474609a55f9a4f975ca5c) **mobile-app** use shared request layer via fetch adapter
- [`b4bb4ed`](https://github.com/walnut-admin/walnut-admin/commit/b4bb4edcf9f0034fd3a86846d4cdc33384262761) **auth-sdk** wire miniapp and mobile session ports
- [`a030fd4`](https://github.com/walnut-admin/walnut-admin/commit/a030fd4dcbc0d3cea6aa71a230ed9dbe20628e6f) **mobile-app** add local fingerprint app lock
- [`1d90e75`](https://github.com/walnut-admin/walnut-admin/commit/1d90e755941e6c10e7589cb142d07615c2a08176) **storage-sdk** adapt miniapp v2 migration and mobile Keystore AAD
- [`f276dbf`](https://github.com/walnut-admin/walnut-admin/commit/f276dbf4b06d523cf1379266ddc1a3646c4104c0) **request** add four-end error-code decision matrix
- [`356ed89`](https://github.com/walnut-admin/walnut-admin/commit/356ed89a6df5a55e6c5c820d823475a657e9da9f) **server** unify per-session sessionExportKey across login methods and clients
- [`52d2c34`](https://github.com/walnut-admin/walnut-admin/commit/52d2c34fa5775c31540fa1f5cdc615d18f9dd5e0) **mobile-app** add device RSA PoP handshake and browser-style signing
- [`82e39a0`](https://github.com/walnut-admin/walnut-admin/commit/82e39a018b2ab4746ec24a3ee16131bee97198c0) **sign-sdk** add sign v2 protocol across four ends and guard
- [`435ba90`](https://github.com/walnut-admin/walnut-admin/commit/435ba90d40a98e4b885684602d75c4fab9ed68d0) **server** require old-key proof for sign rotation and add secure reset (R2-B)
- [`9e3b0ee`](https://github.com/walnut-admin/walnut-admin/commit/9e3b0eeeb0d5b4ff3c921ff3e1158fc445fb97de) **server** high-value response signing (X-Response-Sign) with fail-closed client verify
- [`1f06018`](https://github.com/walnut-admin/walnut-admin/commit/1f06018bbbb3ac33634454bf6a580f1d69faf147) **sign-sdk** add sign v2 protocol across four ends and guard
- [`8a04d70`](https://github.com/walnut-admin/walnut-admin/commit/8a04d70cf94779c32c73911f78888aae7e09fedd) **server** one-time sensitive step-up tickets replace device grant

### 修复

- [`4ce687a`](https://github.com/walnut-admin/walnut-admin/commit/4ce687acb8c1fb6a28ba502c8dc5a3d574d26731) **contract** expose native sign headers in the CORS allowlist
- [`5f89972`](https://github.com/walnut-admin/walnut-admin/commit/5f899729df865350e4dfc123cc465ba68e1e92f1) **mobile-app** harden MFA login, session restore and signout flows
- [`8de04de`](https://github.com/walnut-admin/walnut-admin/commit/8de04de2d4cd8830b0f8d7a1c8ba5cc2ac784d2e) **sign-sdk** align wire body/query signing across clients
- [`b0e5f9d`](https://github.com/walnut-admin/walnut-admin/commit/b0e5f9df4a4217aa589081ef15cabc6f06660014) **mobile-app** stop wiping secure store on AAD failure
- [`d214cf3`](https://github.com/walnut-admin/walnut-admin/commit/d214cf3b5da99a119170ca4572f2ae54f4d68854) **mobile-app** route native 40118/40119 via lock and step-up views
- [`631a276`](https://github.com/walnut-admin/walnut-admin/commit/631a276719d91730ef385b9e4bd796ca8ce020c0) **mobile-app** route failure cleanup through auth-sdk
- [`32c94f6`](https://github.com/walnut-admin/walnut-admin/commit/32c94f6540c9e391747586226ffa8f4d1dc1e9c9) **mobile-app** drop stale sign credentials variable
- [`a33e8d5`](https://github.com/walnut-admin/walnut-admin/commit/a33e8d5384605ddf3e75c66fc0598507dc073e3d) **server** align response-sign with sign-v2 session hash and add real API E2E
- [`a573de3`](https://github.com/walnut-admin/walnut-admin/commit/a573de312d4dadad5a0e069c848201c2d5d5eb64) **server** harden required v2 paths and reset step-up policies
- [`ad77497`](https://github.com/walnut-admin/walnut-admin/commit/ad7749750131f79852eab0ac23ac19b13b04d36b) **mobile-app** use valid silent endpoint policy for reset

### 重构

- [`e8e8d3a`](https://github.com/walnut-admin/walnut-admin/commit/e8e8d3a3edacd8d64d51d4b6921b5441d4da0676) **contract** remove deprecated app-password login channel
- [`5d16f00`](https://github.com/walnut-admin/walnut-admin/commit/5d16f00f624c8d17b5b0116d1654d15a6840cee6) **auth-sdk** move refresh retry and failure policy to request
- [`82c4c38`](https://github.com/walnut-admin/walnut-admin/commit/82c4c38f6d98fe7fc10e1fbf097e09d691b69d65) **auth** name per-session key sessionDataKey
- [`c9bbdb3`](https://github.com/walnut-admin/walnut-admin/commit/c9bbdb390f2d4237c9c797f9b0693e95180023a2) **auth** remove OPAQUE exportKey special path; unify sessionDataKey
- [`48e50c4`](https://github.com/walnut-admin/walnut-admin/commit/48e50c474e462984d244282e3aa51b603da7d76d) **server** source exportKey client-side and stop server-issued sessionDataKey
- [`ee8ceb6`](https://github.com/walnut-admin/walnut-admin/commit/ee8ceb6280c4144a8d6662323cc0788ea11c4c05) **server** retire native signKey service and legacy interceptors

## 0.2.7

### 新功能

- [`e85d1bc`](https://github.com/walnut-admin/walnut-admin/commit/e85d1bc6bc9535c170760ca313c0eb0e924170e0) by @Zhaocl1997 **utils** 下沉响应信封/语言包/过渡名，mobile-app 与小程序共用
- [`f2fbf18`](https://github.com/walnut-admin/walnut-admin/commit/f2fbf1887506291f8779887d16dc90def785545c) by @Zhaocl1997 **mobile-app** 移动壳登录地基
- [`ac31579`](https://github.com/walnut-admin/walnut-admin/commit/ac31579cfb9bc89c99df95b19e49adb2bc35d04d) by @Zhaocl1997 **mobile-app** 扫码确认与相机权限
- [`7eef522`](https://github.com/walnut-admin/walnut-admin/commit/7eef522d7c206815d128ca7b18d6ccb971b469df) by @Zhaocl1997 **mobile-app** Android Keystore 安全存储
- [`e5a5569`](https://github.com/walnut-admin/walnut-admin/commit/e5a55695e4d13324d3a96a1567f45226635a1cc9) by @Zhaocl1997 **mobile-app** 单 APK 与 mobile-app 载体

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`41ce01f`](https://github.com/walnut-admin/walnut-admin/commit/41ce01f8331709970aa96ec53867e47a8be9fd30) by @Zhaocl1997 **mobile-app** 建移动端骨架（Vue3+Capacitor，共享层经 fetch adapter 打通真实后端）

### 基建（CI / 构建 / 部署）

- [`58bf72d`](https://github.com/walnut-admin/walnut-admin/commit/58bf72dcdce97ba44910c8bca7095eceafa973c9) by @Zhaocl1997 **tooling** release 增加 Android debug APK 资产
