import { describe, expect, it } from 'vitest'

import { isExactVersion, parseExactSelector, parsePackageSpec } from '../spec.ts'

describe('parsePackageSpec', () => {
  it('接受普通与 scoped 的精确 name@version（含 prerelease）', () => {
    expect(parsePackageSpec('is-number@7.0.0')).toEqual({ name: 'is-number', version: '7.0.0' })
    expect(parsePackageSpec('@scope/pkg@1.2.3-beta.1')).toEqual({
      name: '@scope/pkg',
      version: '1.2.3-beta.1',
    })
    expect(parsePackageSpec('tsrs@7.1.0-beta.tsrs5')).toEqual({
      name: 'tsrs',
      version: '7.1.0-beta.tsrs5',
    })
  })

  it.each([
    'is-number',
    'is-number@',
    'is-number@^7.0.0',
    'is-number@~7.0.0',
    'is-number@7',
    'is-number@latest',
    'is-number@7.0.0 || 8.0.0',
    '@scope/pkg',
    '@scope/pkg@>=1.0.0',
    'bad name@1.0.0',
    '@scope/pkg@1.0.0 # comment',
    '',
  ])('拒绝 `%s`', (spec) => {
    expect(parsePackageSpec(spec)).toBeNull()
  })
})

describe('parseExactSelector', () => {
  it('接受 scoped 精确 selector', () => {
    expect(parseExactSelector('@vercel/detect-agent@1.2.7')).toEqual({
      name: '@vercel/detect-agent',
      version: '1.2.7',
    })
    expect(parseExactSelector('  rollup@2.80.0  ')).toEqual({ name: 'rollup', version: '2.80.0' })
  })

  it.each(['rollup', 'rollup@^2', '@scope/*', 'parent>child@1.0.0', 'a b@1.0.0', ''])(
    '拒绝不精确的 `%s`',
    (selector) => {
      expect(parseExactSelector(selector)).toBeNull()
    },
  )

  it('仅在显式开启时接受 pnpm 12.26+ 的受 scope 限制名称通配 + 精确版本', () => {
    expect(parseExactSelector('@rolldown/binding-*@1.6.0')).toBeNull()
    expect(
      parseExactSelector('@rolldown/binding-*@1.6.0', { allowScopedNamePattern: true }),
    ).toEqual({ name: '@rolldown/binding-*', version: '1.6.0' })
    expect(parseExactSelector('@rolldown/*@1.6.0')).toBeNull()
    expect(
      parseExactSelector('@rolldown/binding-*@^1.6.0', { allowScopedNamePattern: true }),
    ).toBeNull()
  })
})

describe('isExactVersion', () => {
  it('只认 x.y.z[-pre][+build]', () => {
    expect(isExactVersion('1.2.3')).toBe(true)
    expect(isExactVersion('1.2.3-rc.1+build.7')).toBe(true)
    expect(isExactVersion('1.2')).toBe(false)
    expect(isExactVersion('^1.2.3')).toBe(false)
  })
})
