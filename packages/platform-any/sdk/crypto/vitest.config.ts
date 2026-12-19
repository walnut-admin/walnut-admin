import { resolve } from 'node:path'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import { defineConfig } from 'vitest/config'

/**
 * 包级单测（node 环境，真实 WebCrypto = globalThis.crypto / Node webcrypto）：
 * 不依赖 DOM；`@walnut/contract/crypto-wire` 显式 alias 回 src，
 * 这样 `pnpm --filter @walnut/crypto-sdk test` 不要求先构建 contract。
 */
const baseConfig = defineWalnutVitestConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
})

/**
 * `defineWalnutVitestConfig` 只透传 test/plugins；alias 需在 vitest 的 defineConfig 里合并，
 * 否则直接传 resolve 会被忽略（alias 不生效 → 未构建 contract 时找不到 crypto-wire）。
 */
export default defineConfig({
  ...baseConfig,
  resolve: {
    alias: {
      '@walnut/contract/crypto-wire': resolve(
        import.meta.dirname,
        '../../contract/src/crypto-wire.ts',
      ),
    },
  },
})
