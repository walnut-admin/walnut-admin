# @walnut/storage-sdk

## 0.4.3

### 修复

- [`fc88b5f`](https://github.com/walnut-admin/walnut-admin/commit/fc88b5fb2a5ca3c6c02fcee1fecc1ff964d5c20e) by @Zhaocl1997 **tooling** 修复 Cloudflare Oxlint 采纳规则命中的跨包源码

## 0.3.0

### 新功能

- [`c163105`](https://github.com/walnut-admin/walnut-admin/commit/c163105aa9825a7009ef0e72865afa7ec9278118) **storage-sdk** add encrypted storage SDK and Web vault migration
- [`1d90e75`](https://github.com/walnut-admin/walnut-admin/commit/1d90e755941e6c10e7589cb142d07615c2a08176) **storage-sdk** adapt miniapp v2 migration and mobile Keystore AAD
- [`ec1c561`](https://github.com/walnut-admin/walnut-admin/commit/ec1c561e6bfa30bc4ea629e845c6c3bfbb67c855) **tooling** unify four SDK tsdown bundles and bundle verification
- [`8748366`](https://github.com/walnut-admin/walnut-admin/commit/8748366fc0af4da712e6796836a01a39f1956c6b) **storage-sdk** add injected-cipher sync record layer and raw-key zeroization

### 修复

- [`e2580bb`](https://github.com/walnut-admin/walnut-admin/commit/e2580bb9a295d14b50cf2bd6a360fa20bf8613ac) **storage-sdk** harden plaintext limit and keyring state checks
- [`479026e`](https://github.com/walnut-admin/walnut-admin/commit/479026ec125397e79070ece33e48c2e39a49c634) **admin** drop legacy device RSA migration and document four-end coverage
- [`eb2259d`](https://github.com/walnut-admin/walnut-admin/commit/eb2259daaab1d4b2039917b6cd9e519049cc50b3) **sdk** reconcile round5 audit fixes with bundle verification

### 重构

- [`af240b4`](https://github.com/walnut-admin/walnut-admin/commit/af240b4d1f4d4157ff0ffb91c7f1bae4988ecb6c) **storage-sdk** 移出 Web adapter 与旧主密钥迁移到 client
