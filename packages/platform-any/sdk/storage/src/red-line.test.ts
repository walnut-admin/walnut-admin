import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * SDK red lines (source-only scan):
 * no DOM globals, no wx / Capacitor, no HTTP, no UI / business codes / endpoints,
 * no console logging, no raw-key export, no `extractable: true` default;
 * runtime imports are relative modules or `@walnut/crypto-sdk` only.
 * Web adapter / legacy migration is platform-web code and must not come back:
 * it lives in `@walnut/client/src/persistent/storage-vault`.
 */

const SRC_DIR = import.meta.dirname

function sourceFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue
      files.push(...sourceFiles(full))
    } else if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.spec.ts')
    ) {
      files.push(full)
    }
  }
  return files
}

const files = sourceFiles(SRC_DIR)
const contents = files.map((file) => ({
  file: relative(SRC_DIR, file).replaceAll('\\', '/'),
  text: readFileSync(file, 'utf8'),
}))
const nonComment = contents.map(({ file, text }) => ({
  file,
  text: text
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n'),
}))

describe('storage-sdk red lines', () => {
  it('scans a non-trivial core-only source set (Web adapter moved to @walnut/client)', () => {
    expect(files.length).toBeGreaterThanOrEqual(5)
    expect(contents.every((entry) => entry.text.length > 0)).toBe(true)
    expect(contents.some((entry) => entry.file === 'record.ts')).toBe(true)
    expect(contents.some((entry) => entry.file === 'keyring.ts')).toBe(true)
    expect(contents.some((entry) => entry.file === 'vault.ts')).toBe(true)
    expect(contents.some((entry) => entry.file === 'web.ts' || entry.file === 'legacy.ts')).toBe(
      false,
    )
  })

  it('public API no longer exports Web adapter or legacy migration', () => {
    const index = readFileSync(join(SRC_DIR, 'index.ts'), 'utf8')
    const webOnlyNames = [
      'WebStorageVault',
      'openWebStorageVault',
      'createNonExtractableVaultKey',
      'WebVaultKeyringPort',
      'WebLockRunner',
      'WebRotateResult',
      'MigrationResult',
      'MigrationStatus',
      'decryptLegacyValue',
      'DecryptLegacyValueOptions',
    ]
    for (const name of webOnlyNames) {
      expect(index, `index.ts still exports ${name}`).not.toContain(name)
    }
  })

  it('runtime imports are relative or @walnut/crypto-sdk only (no node:*, no HTTP, no UI)', () => {
    for (const { file, text } of nonComment) {
      const specifiers = Array.from(text.matchAll(/from\s+['"]([^'"]+)['"]/g)).map(
        (match) => match[1] ?? '',
      )
      for (const specifier of specifiers) {
        const allowed = specifier.startsWith('.') || specifier === '@walnut/crypto-sdk'
        expect(allowed, `${file} imports ${specifier}`).toBe(true)
      }
    }
  })

  it('never touches DOM / wx / Capacitor / network / storage globals', () => {
    const forbidden = [
      /\blocalStorage\b/,
      /\bsessionStorage\b/,
      /\bindexedDB\b/,
      /\bwindow\b/,
      /\bdocument\b/,
      /\bnavigator\b/,
      /\bwx\b/,
      /\bCapacitor\b/,
      /\bfetch\s*\(/,
      /from ['"]axios['"]/,
      /from ['"]@walnut\/http['"]/,
      /from ['"]vue['"]/,
      /\bconsole\s*\./,
      /from ['"]node:/,
    ]
    for (const { file, text } of nonComment) {
      for (const pattern of forbidden) {
        expect(pattern.test(text), `${file} matches ${String(pattern)}`).toBe(false)
      }
    }
  })

  it('does not know auth / business codes, endpoints, retry or force policy', () => {
    const forbidden = [
      /\b40011\b/,
      /\b40012\b/,
      /\b40102\b/,
      /\b40119\b/,
      /\b40122\b/,
      /\bWA__/,
      /walnut-admin/,
      /\/sign\/aes-key/,
      /\/security\//,
    ]
    for (const { file, text } of nonComment) {
      for (const pattern of forbidden) {
        expect(pattern.test(text), `${file} matches ${String(pattern)}`).toBe(false)
      }
    }
  })

  it('never exports raw key material and never defaults to extractable:true', () => {
    for (const { file, text } of nonComment) {
      expect(/\bexportKey\b/.test(text), `${file} exports raw keys`).toBe(false)
      expect(/extractable\s*:\s*true/.test(text), `${file} forces extractable`).toBe(false)
    }
  })

  it('package.json depends only on @walnut/crypto-sdk at runtime', () => {
    const pkg = JSON.parse(readFileSync(join(SRC_DIR, '..', 'package.json'), 'utf8')) as {
      name: string
      dependencies?: Record<string, string>
      walnut?: { platform?: string; type?: string }
    }
    expect(pkg.name).toBe('@walnut/storage-sdk')
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(['@walnut/crypto-sdk'])
    expect(pkg.walnut).toMatchObject({ platform: 'any', type: 'sdk' })
  })
})
