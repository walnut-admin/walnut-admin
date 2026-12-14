import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const appRoot = resolve(import.meta.dirname, '..')

function read(relativePath: string): string {
  return readFileSync(resolve(appRoot, relativePath), 'utf8')
}

describe('单目标构建', () => {
  it('package scripts 不再暴露 admin-mobile / app 双构建', () => {
    const pkg = JSON.parse(read('package.json')) as {
      description: string
      scripts: Record<string, string>
    }

    expect(pkg.scripts).not.toHaveProperty('dev:admin-mobile')
    expect(pkg.scripts).not.toHaveProperty('build:admin-mobile')
    expect(pkg.scripts).not.toHaveProperty('build:app')
    expect(pkg.scripts.build).toBe('vite build')
    expect(pkg.scripts['build:android']).not.toContain('VITE_MOBILE_APP_TARGET')
    expect(pkg.description).not.toContain('admin-mobile')
  })

  it('env / 类型声明不再声明构建期 target', () => {
    for (const file of ['.env', '.env.android', '.env.production']) {
      expect(read(file)).not.toContain('VITE_MOBILE_APP_TARGET')
    }

    expect(read('types/vite-env.d.ts')).not.toContain('VITE_MOBILE_APP_TARGET')
  })
})
