# @walnut/crypto-sdk

## 0.4.5

### 修复

- [`08f7550`](https://github.com/walnut-admin/walnut-admin/commit/08f755034fc8c2e488ef7c6563593c3cb7e9f2ed) by @Zhaocl1997 **crypto-sdk** 确定性化 RSA 随机测试并将推荐池抬升至 512 KiB

## 0.4.0

### 新功能

- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`9d0257d`](https://github.com/walnut-admin/walnut-admin/commit/9d0257db1e5cc158af2649fdb69c9662c16ba983) by @Zhaocl1997 **sdk** split sign-sdk, move primitives to crypto-sdk, add device identity SDK core
- [`f73cfe6`](https://github.com/walnut-admin/walnut-admin/commit/f73cfe678d500f2f4288027e3ba10db3726714d6) by @Zhaocl1997 **server** remove signing legacy, integrate device SDK and add docs norms

## 0.3.2

### 修复

- [`92b8f42`](https://github.com/walnut-admin/walnut-admin/commit/92b8f42357a5eef21bafb048330871311229d510) by @Zhaocl1997 harden round10 e2e, bootstrap diagnostics and post-verify

## 0.3.0

### 新功能

- [`1f7a6f3`](https://github.com/walnut-admin/walnut-admin/commit/1f7a6f3ac78f313d2b006f135051281a58e89190) **crypto-sdk** add stateless crypto SDK and wire admin crypto
- [`b446998`](https://github.com/walnut-admin/walnut-admin/commit/b4469989bd5b8f9d50a699032c794ea0b63659b2) **admin** add non-extractable Web device RSA keypair path
- [`ec1c561`](https://github.com/walnut-admin/walnut-admin/commit/ec1c561e6bfa30bc4ea629e845c6c3bfbb67c855) **tooling** unify four SDK tsdown bundles and bundle verification
- [`f5f0fd1`](https://github.com/walnut-admin/walnut-admin/commit/f5f0fd1d05ea6ad4b0d2a370c4032f53fe924c0d) **crypto-sdk** add RsaProvider and node-rsa pure-JS fallback

### 修复

- [`8d1a626`](https://github.com/walnut-admin/walnut-admin/commit/8d1a626f4ab6888ba03547e49f06c9b1f43e7043) **crypto-sdk** harden rsa profile, runtime types, rng and kat gate
- [`eb2259d`](https://github.com/walnut-admin/walnut-admin/commit/eb2259daaab1d4b2039917b6cd9e519049cc50b3) **sdk** reconcile round5 audit fixes with bundle verification
