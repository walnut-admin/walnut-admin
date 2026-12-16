# cap.js 自托管资产（mobile-app）

- WASM 版本：`@cap.js/wasm@0.0.6`（上游 <https://www.npmjs.com/package/@cap.js/wasm>，源码
  <https://github.com/tiagorangel1/cap>，Apache-2.0）
- Widget 版本：`widget@0.1.25`（与 `apps/server/apps/api/src/public/js/cap/widget@0.1.25.js`
  逐字节一致；源码 <https://github.com/tiagorangel1/cap>，Apache-2.0）
- vendor 日期：2026-12-16（WASM 复制自 `apps/admin/public/vendor/cap/`，widget 复制自
  `apps/server/apps/api/src/public/js/cap/widget@0.1.25.js`；均**逐字节原样**，未改动）
- 为什么自托管：mobile-app 是 Capacitor WebView 内的独立前端产物，离线 / 弱网时不能依赖
  jsDelivr；widget 与 WASM 都由本端 `public/vendor/cap/` 随 Vite 构建复制到 `dist/vendor/cap/`，
  与页面同源加载。

## 升级约束

- `cap_wasm.js` 是 wasm-bindgen glue，内部按 `new URL('cap_wasm_bg.wasm', import.meta.url)`
  取同目录兄弟文件；两个 WASM 文件必须一起替换。
- `window.CAP_CUSTOM_WASM_URL`（`src/http/cap.ts`）必须是**绝对 URL** 且指向
  `cap_wasm.js`（glue），不是 `.wasm`；widget 在 `blob:` worker 里 `import()` 它。
- 替换 widget 时同步更新 `apps/server/apps/api/src/public/js/cap/widget@0.1.25.js` 与
  服务端/本端 README 中的版本号。

## 校验值（sha256）

```text
e90c7d94e5be5a3ede1ba96e24f35e0238a94faac140cae83ee03956101e9f06  cap_wasm.js
4eb7b21e7cf87d2a5a0bb76380e9b758e959fd286943ce2209ea362b93cfee2d  cap_wasm_bg.wasm
1150c14b10f3203842ee7b74d245df0acd43d7fe0776ff890ec5f1fadcd2f65b  widget@0.1.25.js
```
