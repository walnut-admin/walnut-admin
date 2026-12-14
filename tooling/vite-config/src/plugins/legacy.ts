import legacy from '@vitejs/plugin-legacy'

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
