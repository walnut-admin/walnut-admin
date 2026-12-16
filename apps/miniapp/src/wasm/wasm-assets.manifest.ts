// 生成物：由 apps/miniapp/scripts/extract-wasm-assets.ts 写出；不要手改。
export const WASM_ASSETS_MANIFEST = {
  opaque: {
    package: '@serenity-kit/opaque',
    version: '1.1.0',
    wasmFile: 'src/assets/wasm/opaque_bg.wasm',
    wasmSha256: '32255973125fe9ac1fdf54d7f152361b302299f4b6678a1cb1c9baa978f0d6db',
    wasmBytes: 309954,
    glueFile: 'src/wasm/opaque_bg_glue.ts',
    glueSha256: 'ad7ca84347c50e02ab6f9af36361bf9a4ae2d6e490c1c4627e9456a2d8f167b9',
  },
  cap: {
    package: '@cap.js/wasm',
    version: '0.0.6',
    wasmFile: 'src/assets/wasm/cap_wasm_bg.wasm',
    wasmSha256: '4eb7b21e7cf87d2a5a0bb76380e9b758e959fd286943ce2209ea362b93cfee2d',
    wasmBytes: 36032,
  },
} as const
