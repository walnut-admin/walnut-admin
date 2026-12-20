import { resolve } from 'node:path'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'

/**
 * 包级单测（node 环境）：不依赖 DOM / Node 专属 API（默认 CSPRNG 用 Node 24 的 WebCrypto）。
 *
 * 依赖在测试里显式 alias 回 `src`（与 Vite 的 `source` 条件同义）：
 * - `@walnut/sign-sdk/protocol` + 其传递的 `@walnut/utils/sign-raw` / `@walnut/contract`；
 * - `@walnut/crypto-sdk/p256`：真 WebCrypto provider（不 mock）。
 * 这样 `pnpm --filter @walnut/session-key-sdk test` 不要求先构建这些 workspace 包。
 */
export default defineWalnutVitestConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@walnut/sign-sdk/protocol': resolve(import.meta.dirname, '../sign/src/protocol.ts'),
      '@walnut/crypto-sdk/p256': resolve(import.meta.dirname, '../crypto/src/p256.ts'),
      '@walnut/utils/sign-raw': resolve(import.meta.dirname, '../../utils-core/src/sign-raw.ts'),
      '@walnut/utils/sign-header': resolve(
        import.meta.dirname,
        '../../utils-core/src/sign-header.ts',
      ),
      '@walnut/contract/http': resolve(import.meta.dirname, '../../contract/src/http.ts'),
      '@walnut/contract/sign-v3': resolve(import.meta.dirname, '../../contract/src/sign-v3.ts'),
    },
  },
})
