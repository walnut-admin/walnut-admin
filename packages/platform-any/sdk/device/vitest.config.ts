import { resolve } from 'node:path'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import { defineConfig } from 'vitest/config'

/**
 * 包级单测（node 环境）：不依赖 DOM / Node 专属运行时（默认 CSPRNG 用 Node 24 WebCrypto）。
 *
 * 依赖在测试里显式 alias 回 `src`（与 Vite 的 `source` 条件同义）：
 * - `@walnut/crypto-sdk`：真 WebCrypto RSA provider（不 mock）；
 * - `@walnut/contract/crypto-wire`：crypto-sdk 的 AES-GCM wire 常量。
 * 这样 `pnpm --filter @walnut/device-identity-sdk test` 不要求先构建这些 workspace 包。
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
