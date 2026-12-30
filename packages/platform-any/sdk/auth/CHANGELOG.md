# @walnut/auth-sdk

## 0.4.3

### 新功能

- [`7f4a631`](https://github.com/walnut-admin/walnut-admin/commit/7f4a6315910c88388a8ba8fe252b77b66a2a9031) by @Zhaocl1997 **auth-sdk** 会话编排 SDK 的会话记录与类型对齐全局模型

## 0.4.1

### 新功能

- [`dcc8f0e`](https://github.com/walnut-admin/walnut-admin/commit/dcc8f0e151ce4808ccccae3932bd0def67a25cda) by @Zhaocl1997 **tooling** add text encoding integrity gate

## 0.3.0

### 新功能

- [`fc76ad6`](https://github.com/walnut-admin/walnut-admin/commit/fc76ad62877b67019f11cadd0cb706904fef5bf3) **auth-sdk** add auth session SDK and wire admin session port
- [`ec1c561`](https://github.com/walnut-admin/walnut-admin/commit/ec1c561e6bfa30bc4ea629e845c6c3bfbb67c855) **tooling** unify four SDK tsdown bundles and bundle verification
- [`f276dbf`](https://github.com/walnut-admin/walnut-admin/commit/f276dbf4b06d523cf1379266ddc1a3646c4104c0) **request** add four-end error-code decision matrix
- [`617f58b`](https://github.com/walnut-admin/walnut-admin/commit/617f58b314da653819e8b54afb696b26a96e52ce) **auth-sdk** dedupe cross-instance refresh and harden session mechanisms

### 修复

- [`d8f2593`](https://github.com/walnut-admin/walnut-admin/commit/d8f2593772ed49c83233d06a961e5f5f081b9686) **auth-sdk** serialize session mutations and harden commit guards
- [`eb2259d`](https://github.com/walnut-admin/walnut-admin/commit/eb2259daaab1d4b2039917b6cd9e519049cc50b3) **sdk** reconcile round5 audit fixes with bundle verification

### 重构

- [`5d16f00`](https://github.com/walnut-admin/walnut-admin/commit/5d16f00f624c8d17b5b0116d1654d15a6840cee6) **auth-sdk** move refresh retry and failure policy to request
