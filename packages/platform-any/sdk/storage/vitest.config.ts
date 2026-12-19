import { resolve } from 'node:path'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import { defineConfig } from 'vitest/config'

/**
 * 包级单测（node 环境，真实 WebCrypto = globalThis.crypto / Node webcrypto）：
 * 不依赖 DOM；`@walnut/crypto-sdk` 显式 alias 回 src，这样
 * `pnpm --filter @walnut/storage-sdk test` 不要求先构建上游包。
 */
const baseConfig = defineWalnutVitestConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
})

export default defineConfig({
  ...baseConfig,
  resolve: {
    alias: {
      '@walnut/crypto-sdk': resolve(import.meta.dirname, '../crypto/src/index.ts'),
      '@walnut/contract/crypto-wire': resolve(
        import.meta.dirname,
        '../../contract/src/crypto-wire.ts',
      ),
    },
  },
})
