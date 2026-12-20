import { resolve } from 'node:path'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'

/**
 * 包级单测（node 环境）：纯 TS / Node VM 都可运行，不依赖浏览器 DOM。
 *
 * workspace 依赖在测试里显式 alias 回 `src`（与 Vite 的 `source` 条件同义）：
 * 这样 `pnpm --filter @walnut/sign-sdk test` 不要求先构建 @walnut/utils / @walnut/contract /
 * @walnut/crypto-sdk。构建（tsdown.config.ts）用同一组 alias，保证产物内联这些依赖。
 */
export default defineWalnutVitestConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
  resolve: {
    alias: {
      // 本包在目录组容器内（`packages/platform-any/sdk/sign`），依赖仍是 platform-any 下一级。
      '@walnut/utils/sign-raw': resolve(import.meta.dirname, '../../utils-core/src/sign-raw.ts'),
      '@walnut/contract/http': resolve(import.meta.dirname, '../../contract/src/http.ts'),
      '@walnut/contract/sign-v3': resolve(import.meta.dirname, '../../contract/src/sign-v3.ts'),
      '@walnut/contract/response-sign': resolve(
        import.meta.dirname,
        '../../contract/src/response-sign.ts',
      ),
      '@walnut/crypto-sdk': resolve(import.meta.dirname, '../crypto/src/index.ts'),
    },
  },
})
