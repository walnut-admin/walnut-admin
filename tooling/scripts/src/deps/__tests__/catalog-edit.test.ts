import { describe, expect, it } from 'vitest'

import { PreconditionError } from '../../lib/errors.ts'
import {
  setCatalogVersion,
  setMapEntryVersion,
  setSameNameOverrideVersion,
} from '../catalog-edit.ts'

const WORKSPACE = [
  'packages:',
  "  - 'apps/*'",
  'catalog:',
  '  # keep this comment about is-number',
  '  is-number: 7.0.0',
  "  '@scope/pkg': 1.0.0",
  '  # keep this comment about axios',
  '  axios: 1.22.0',
  '',
  'overrides:',
  '  # pinned for the security floor',
  '  axios: 1.22.0',
  "  '@babel/core@^7': 7.29.17",
  '  engine.io-client>ws: 8.23.0',
  '',
  'saveExact: true',
  '',
].join('\n')

describe('setCatalogVersion', () => {
  it('只替换目标行的版本，保留注释 / 引号 / 其它条目', () => {
    const next = setCatalogVersion(WORKSPACE, 'is-number', '7.0.1')
    expect(next).toBe(WORKSPACE.replace('  is-number: 7.0.0', '  is-number: 7.0.1'))
    expect(next).toContain('# keep this comment about is-number')
    expect(next).toContain("  '@scope/pkg': 1.0.0")
    expect(next).toContain('  axios: 1.22.0')
  })

  it('scoped / quoted key 也能改', () => {
    const next = setCatalogVersion(WORKSPACE, '@scope/pkg', '1.2.3-beta.1')
    expect(next).toContain("  '@scope/pkg': 1.2.3-beta.1")
    expect(next).not.toContain("  '@scope/pkg': 1.0.0")
  })

  it('不改 overrides 段里的同名行', () => {
    const next = setCatalogVersion(WORKSPACE, 'axios', '1.23.0')
    expect(next.match(/^ {2}axios: 1\.22\.0$/gm)).toHaveLength(1)
    expect(next).toContain('  axios: 1.23.0')
  })

  it('缺失 / 非精确当前值 / 同版本都抛 PreconditionError，且不改文本', () => {
    expect(() => setCatalogVersion(WORKSPACE, 'missing', '1.0.0')).toThrow(PreconditionError)
    expect(() => setCatalogVersion(WORKSPACE, 'is-number', '7.0.0')).toThrow(PreconditionError)
    expect(() => setCatalogVersion(WORKSPACE, 'is-number', '^7.0.1')).toThrow(PreconditionError)
    const alias = 'catalog:\n  typescript: npm:typescript-native-bridge@6.0.3\n'
    expect(() => setCatalogVersion(alias, 'typescript', '7.0.0')).toThrow(PreconditionError)
  })

  it('section 缺失或目标重复时拒绝猜测', () => {
    expect(() => setCatalogVersion('packages:\n  - apps/*\n', 'x', '1.0.0')).toThrow(
      PreconditionError,
    )
    expect(() => setCatalogVersion('catalog:\n  x: 1.0.0\n  x: 2.0.0\n', 'x', '3.0.0')).toThrow(
      PreconditionError,
    )
  })
})

describe('setSameNameOverrideVersion', () => {
  it('只改 overrides 段的同名精确条目', () => {
    const next = setSameNameOverrideVersion(WORKSPACE, 'axios', '1.23.0')
    expect(next).toContain('  axios: 1.23.0')
    expect(next.match(/^ {2}axios: 1\.22\.0$/gm)).toHaveLength(1)
    expect(next).toContain('# pinned for the security floor')
    expect(next).toContain("  '@babel/core@^7': 7.29.17")
    expect(next).toContain('  engine.io-client>ws: 8.23.0')
  })

  it('带空格的 override selector 仍只替换值，不碰 selector 本身', () => {
    const withRange = 'overrides:\n  foo@>=1.0.0 <2.0.0: 1.5.0\n'
    expect(setMapEntryVersion(withRange, 'overrides', 'foo@>=1.0.0 <2.0.0', '1.6.0')).toContain(
      '  foo@>=1.0.0 <2.0.0: 1.6.0',
    )
  })
})
