# 小程序 WXWebAssembly 资产

本目录的 `.wasm` 资产与 `src/wasm/opaque_bg_glue.ts` 均由
`apps/miniapp/scripts/extract-wasm-assets.ts`（`pnpm --filter @walnut/miniapp extract:wasm`）
确定性生成，**不要手改**。

## 来源与版本

- `cap_wasm_bg.wasm`：`@cap.js/wasm@0.0.6`（Apache-2.0）中 `browser/cap_wasm_bg.wasm`
  的逐字节副本，源文件取仓库 `apps/admin/public/vendor/cap/cap_wasm_bg.wasm`。
  sha256：`4eb7b21e7cf87d2a5a0bb76380e9b758e959fd286943ce2209ea362b93cfee2d`。
  小程序用自写最小 glue（`src/wasm/cap_wasm_glue.ts`）通过 `WXWebAssembly.instantiate` 路径加载。
- `opaque_bg.wasm`：从 `@serenity-kit/opaque@1.1.0`（MIT）ESM 单文件内联 base64 提取的
  `opaque_bg.wasm`（309,954 bytes）。
  sha256：`32255973125fe9ac1fdf54d7f152361b302299f4b6678a1cb1c9baa978f0d6db`。
- `src/wasm/opaque_bg_glue.ts`：同一版本的 glue，已剥离 413KB 内联 base64、移除
  `WebAssembly.compile` / `fetch` / `new Function` 路径，改为注入 loader（生产走
  weapp-vite `?init` → `WXWebAssembly.instantiate(path, imports)`，单测走 Node
  `WebAssembly.instantiate(bytes, imports)`），并改接注入的同步随机源（`wx.getRandomValues`
  预取池，耗尽 fail-closed）。

`wasm-assets.manifest.ts` 记录哈希与字节数；`test/node/wasm-assets.test.ts` 会重算校验，
防止内联 base64 回潮或资产与钉版包漂移。升级 `@serenity-kit/opaque` / `@cap.js/wasm`
时必须同步脚本常量、重跑 `extract:wasm` 并在 DevTools + 真机复验。
