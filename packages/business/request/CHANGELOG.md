# @walnut/request

## 0.4.3

### 新功能

- [`a1de212`](https://github.com/walnut-admin/walnut-admin/commit/a1de212604e4b7c1d2c1c4ee7639db991e104f33) by @Zhaocl1997 **request** 请求层准入与响应签验签改为端无关统一规则

## 0.4.1

### 新功能

- [`389afcc`](https://github.com/walnut-admin/walnut-admin/commit/389afccef25183f51b01c9f154137654203eafe7) by @Zhaocl1997 **server** unify TOTP self-service, open shared capabilities and repair journey auth

## 0.4.0

### 新功能

- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`5e674da`](https://github.com/walnut-admin/walnut-admin/commit/5e674da7f36ccd9a4d4ffb1ef2d6e8b98da5c7e1) by @Zhaocl1997 **server** response signing v3, SignGuard split and MFA login fix
- [`9d0257d`](https://github.com/walnut-admin/walnut-admin/commit/9d0257db1e5cc158af2649fdb69c9662c16ba983) by @Zhaocl1997 **sdk** split sign-sdk, move primitives to crypto-sdk, add device identity SDK core
- [`6e9e1c1`](https://github.com/walnut-admin/walnut-admin/commit/6e9e1c1fe9849bc0ca11d5f3c87e1e7b2d623c7b) by @Zhaocl1997 **admin** integrate error presentation and device-block UX across three surfaces
- [`452f51b`](https://github.com/walnut-admin/walnut-admin/commit/452f51b5aa2e37cd82ac1d366dd08289379e4d90) by @Zhaocl1997 **security** make request and response signing v3-only
- [`2dbec92`](https://github.com/walnut-admin/walnut-admin/commit/2dbec927d381658a82bd5c32b06446e8a9c180ca) by @Zhaocl1997 **security** complete v3-only migration, evidence and docs

## 0.3.0

### 新功能

- [`491b553`](https://github.com/walnut-admin/walnut-admin/commit/491b55340d40650b37e11f53a84010df31a281ce) **request** add shared business request layer and wire admin http pipeline
- [`1bde406`](https://github.com/walnut-admin/walnut-admin/commit/1bde4066b9008a43c2278405f340ea2e7c352930) **request** add fetch adapter for business request layer
- [`f276dbf`](https://github.com/walnut-admin/walnut-admin/commit/f276dbf4b06d523cf1379266ddc1a3646c4104c0) **request** add four-end error-code decision matrix
- [`e6aff9f`](https://github.com/walnut-admin/walnut-admin/commit/e6aff9f5d7583758243c6fe0ada2fe8586c1ddf6) **request** re-export session reasons and default refresh timeout
- [`82e39a0`](https://github.com/walnut-admin/walnut-admin/commit/82e39a018b2ab4746ec24a3ee16131bee97198c0) **sign-sdk** add sign v2 protocol across four ends and guard
- [`9e3b0ee`](https://github.com/walnut-admin/walnut-admin/commit/9e3b0eeeb0d5b4ff3c921ff3e1158fc445fb97de) **server** high-value response signing (X-Response-Sign) with fail-closed client verify
- [`1f06018`](https://github.com/walnut-admin/walnut-admin/commit/1f06018bbbb3ac33634454bf6a580f1d69faf147) **sign-sdk** add sign v2 protocol across four ends and guard
- [`8a04d70`](https://github.com/walnut-admin/walnut-admin/commit/8a04d70cf94779c32c73911f78888aae7e09fedd) **server** one-time sensitive step-up tickets replace device grant

### 修复

- [`43f51f6`](https://github.com/walnut-admin/walnut-admin/commit/43f51f67f831692d3044da02464471010a72d6d3) **admin** keep session on client-not-allowed capability denial
- [`8de04de`](https://github.com/walnut-admin/walnut-admin/commit/8de04de2d4cd8830b0f8d7a1c8ba5cc2ac784d2e) **sign-sdk** align wire body/query signing across clients
- [`a211892`](https://github.com/walnut-admin/walnut-admin/commit/a211892856a96e2d8ece7a474dedeadce55e4a79) **request** recheck session after revoke and refresh prepare credentials
- [`f8d1e75`](https://github.com/walnut-admin/walnut-admin/commit/f8d1e75846ff2653543f0ade8283a718a2c5f46b) **request** add notify dedupe window and 40119 challenge parser
- [`a33e8d5`](https://github.com/walnut-admin/walnut-admin/commit/a33e8d5384605ddf3e75c66fc0598507dc073e3d) **server** align response-sign with sign-v2 session hash and add real API E2E
- [`33a6fcd`](https://github.com/walnut-admin/walnut-admin/commit/33a6fcd456923a8b07e91d8ec8f3f031cfa6b7fe) **server** final round7 lint, format and contract approvals

### 重构

- [`5d16f00`](https://github.com/walnut-admin/walnut-admin/commit/5d16f00f624c8d17b5b0116d1654d15a6840cee6) **auth-sdk** move refresh retry and failure policy to request
- [`ee8ceb6`](https://github.com/walnut-admin/walnut-admin/commit/ee8ceb6280c4144a8d6662323cc0788ea11c4c05) **server** retire native signKey service and legacy interceptors
