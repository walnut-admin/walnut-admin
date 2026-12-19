# @walnut/sign-sdk

## 0.3.0

### 新功能

- [`a36bbaa`](https://github.com/walnut-admin/walnut-admin/commit/a36bbaa2d76ba0d641514db01a941b7be282a7ca) **sign-sdk** fold native key id into X-Sign v1 envelope
- [`ec1c561`](https://github.com/walnut-admin/walnut-admin/commit/ec1c561e6bfa30bc4ea629e845c6c3bfbb67c855) **tooling** unify four SDK tsdown bundles and bundle verification
- [`356ed89`](https://github.com/walnut-admin/walnut-admin/commit/356ed89a6df5a55e6c5c820d823475a657e9da9f) **server** unify per-session sessionExportKey across login methods and clients
- [`82e39a0`](https://github.com/walnut-admin/walnut-admin/commit/82e39a018b2ab4746ec24a3ee16131bee97198c0) **sign-sdk** add sign v2 protocol across four ends and guard
- [`1f06018`](https://github.com/walnut-admin/walnut-admin/commit/1f06018bbbb3ac33634454bf6a580f1d69faf147) **sign-sdk** add sign v2 protocol across four ends and guard

### 修复

- [`8de04de`](https://github.com/walnut-admin/walnut-admin/commit/8de04de2d4cd8830b0f8d7a1c8ba5cc2ac784d2e) **sign-sdk** align wire body/query signing across clients

### 重构

- [`228e097`](https://github.com/walnut-admin/walnut-admin/commit/228e0978555ea3469dc43310e4995e762286644f) **sign-sdk** move signing SDK into platform-any/sdk group container
- [`82c4c38`](https://github.com/walnut-admin/walnut-admin/commit/82c4c38f6d98fe7fc10e1fbf097e09d691b69d65) **auth** name per-session key sessionDataKey
- [`c9bbdb3`](https://github.com/walnut-admin/walnut-admin/commit/c9bbdb390f2d4237c9c797f9b0693e95180023a2) **auth** remove OPAQUE exportKey special path; unify sessionDataKey
- [`48e50c4`](https://github.com/walnut-admin/walnut-admin/commit/48e50c474e462984d244282e3aa51b603da7d76d) **server** source exportKey client-side and stop server-issued sessionDataKey
- [`ee8ceb6`](https://github.com/walnut-admin/walnut-admin/commit/ee8ceb6280c4144a8d6662323cc0788ea11c4c05) **server** retire native signKey service and legacy interceptors
