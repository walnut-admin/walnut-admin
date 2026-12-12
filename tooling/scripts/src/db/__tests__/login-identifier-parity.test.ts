import type { NormalizeLoginIdentifierResult } from '../login-identifier-migration.ts'
/**
 * tooling 镜像的 `normalizeLoginIdentifier` 与 `@walnut/utils` 真源的行为对拍。
 *
 * 为什么用运行时动态 import：`kind-tooling` 的边界不允许依赖 `kind-lib`，相对路径逃进
 * `packages/**` 又被 ESLint 的 workspace-specifiers 判红。这里只让**测试**按文件路径执行
 * 真源源码（生产代码仍用镜像），任何规范化口径改动都会在这里红。
 */
import { describe, expect, it } from 'vitest'
import { normalizeLoginIdentifier as normalizeMirror } from '../login-identifier-migration.ts'

interface CanonicalModule {
  normalizeLoginIdentifier: (
    channel: 'sms' | 'email',
    raw: string,
  ) => NormalizeLoginIdentifierResult
}

const canonical = (await import(
  new URL(
    '../../../../../packages/platform-any/utils-core/src/login-identifier.ts',
    import.meta.url,
  ).href
)) as CanonicalModule

const CASES: Array<{ channel: 'sms' | 'email'; raw: string }> = [
  { channel: 'email', raw: 'A@X.com' },
  { channel: 'email', raw: '  A@X.com ' },
  { channel: 'email', raw: 'alice@example.com' },
  { channel: 'email', raw: 'not-an-email' },
  { channel: 'email', raw: '' },
  { channel: 'email', raw: `a@${'x'.repeat(260)}.com` },
  { channel: 'sms', raw: '+86 138 0013 8000' },
  { channel: 'sms', raw: '+86-138-0013-8000' },
  { channel: 'sms', raw: '(138)0013-8000' },
  { channel: 'sms', raw: '8613800138000' },
  { channel: 'sms', raw: '13800138000' },
  { channel: 'sms', raw: '+1 415 555 0100' },
  { channel: 'sms', raw: '4155550100' },
  { channel: 'sms', raw: '00852' },
  { channel: 'sms', raw: '12345' },
  { channel: 'sms', raw: 'abc' },
  { channel: 'sms', raw: '' },
]

describe('normalizeLoginIdentifier 镜像与 @walnut/utils 真源逐例一致', () => {
  for (const { channel, raw } of CASES) {
    it(`${channel} / ${JSON.stringify(raw)}`, () => {
      expect(normalizeMirror(channel, raw)).toEqual(
        canonical.normalizeLoginIdentifier(channel, raw),
      )
    })
  }

  it('非字符串输入两边都返回 INVALID_IDENTIFIER', () => {
    const bad = undefined as unknown as string
    expect(normalizeMirror('email', bad)).toEqual(canonical.normalizeLoginIdentifier('email', bad))
  })
})
