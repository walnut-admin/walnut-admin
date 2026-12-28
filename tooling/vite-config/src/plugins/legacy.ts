import legacy from '@vitejs/plugin-legacy'

/**
 * legacy 模式必须关闭 `build.chunkImportMap`：插件的现代探测只认 `import.meta.resolve`，
 * Firefox 106/107 有它却没有 import maps，会加载依赖 import map 的现代 chunk 而失败。
 * `inlineChunks` 不受影响；普通构建保留开启（详见 README「已知限制」）。
 */
export function resolveChunkImportMap(legacyEnabled: boolean): boolean {
  return !legacyEnabled
}

/**
 * 旧浏览器兼容（`VITE_BUILD_LEGACY`）的目标环境有**两条独立的线**：
 *
 * - `targets`：只作用于 **legacy 产物**（Babel + SystemJS，`<script nomodule>` 才加载的老浏览器）；
 * - `modernTargets`：只作用于 **现代产物**（主 bundle）。插件用它覆盖 `build.target`。
 */
export function createLegacyPlugin() {
  return legacy({
    targets: ['last 10 versions and not dead, > 0.3%, Firefox ESR'],
    modernTargets: [
      'edge>=105, firefox>=106, chrome>=105, safari>=16.4, chromeAndroid>=105, iOS>=16.4',
    ],
  })
}
