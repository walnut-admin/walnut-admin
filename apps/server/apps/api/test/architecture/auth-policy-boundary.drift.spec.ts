import type { Dirent } from 'node:fs'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SERVER_ROOT } from './module-graph'

/**
 * K1 · 准入边界（drift）：
 * 1. 整个 `libs/auth/src` 不得 import `@walnut-server/guards`（依赖只能 guards → auth）。
 * 2. admission 不读旧开关（K0–K1 硬 observe，不推导 admission mode）。
 * 3. AdmissionGuard 只依赖 AuthContext / AuthPolicyService，不读 request.user。
 *
 * 循环依赖由 `pnpm --filter @walnut/server madge` 覆盖；本 spec 只做文本级边界。
 */

const AUTH_SOURCE_ROOT = 'libs/auth/src'
const ADMISSION_ROOT = 'libs/auth/src/modules/admission'
const ADMISSION_GUARD_FILE = 'libs/guards/src/guards/admission.guard.ts'

function walk(dir: string): string[] {
  const entries: Dirent[] = readdirSync(dir, { withFileTypes: true })
  const files: string[] = []

  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') {
      continue
    }

    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...walk(abs))
      continue
    }

    if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) {
      files.push(abs)
    }
  }

  return files
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function toRepoRelative(abs: string): string {
  return abs.slice(resolve(SERVER_ROOT).length + 1).replaceAll('\\', '/')
}

const authSourceFiles = walk(resolve(SERVER_ROOT, AUTH_SOURCE_ROOT))
const admissionFiles = walk(resolve(SERVER_ROOT, ADMISSION_ROOT))

describe('auth-policy-boundary drift：libs/auth 不得反向依赖 guards', () => {
  it('整个 libs/auth/src 不出现 @walnut-server/guards', () => {
    const offenders = authSourceFiles
      .filter((abs) => /@walnut-server\/guards/.test(stripComments(readFileSync(abs, 'utf8'))))
      .map(toRepoRelative)

    expect(offenders, `libs/auth 反向 import guards：${offenders.join(', ')}`).toEqual([])
  })

  it('admission 不 import app 路径（@/）或装饰器实现', () => {
    const offenders = admissionFiles
      .filter((abs) => {
        const code = stripComments(readFileSync(abs, 'utf8'))
        return /\bfrom\s+['"]@\//.test(code) || /decorators\//.test(code)
      })
      .map(toRepoRelative)

    expect(
      offenders,
      `admission 只能依赖 contract / const / types：${offenders.join(', ')}`,
    ).toEqual([])
  })

  it('admission 不读旧开关（K0–K1 硬 observe，不从旧开关推导 mode）', () => {
    const oldSwitches = [/AUTH_CLIENT_ENFORCE/, /AUTH_ADMISSION_OBLIGATIONS/]

    for (const abs of admissionFiles) {
      const code = stripComments(readFileSync(abs, 'utf8'))
      for (const pattern of oldSwitches) {
        expect(code, `${toRepoRelative(abs)} 不得读取 ${String(pattern)}`).not.toMatch(pattern)
      }
    }
  })
})

describe('auth-policy-boundary drift：AdmissionGuard 的输入面', () => {
  it('准入守卫不读 request.user（唯一事实源是 AuthContext）', () => {
    const code = stripComments(readFileSync(resolve(SERVER_ROOT, ADMISSION_GUARD_FILE), 'utf8'))

    expect(code).not.toMatch(/\b(?:request|req)\s*\.\s*user\b/)
  })

  it('准入守卫通过 AuthPolicyService 决策，不在 guard 内复制 401xx 判定链', () => {
    const code = stripComments(readFileSync(resolve(SERVER_ROOT, ADMISSION_GUARD_FILE), 'utf8'))

    expect(code).toContain('AuthPolicyService')
    expect(code).toContain('evaluateEntry')
    expect(code).toContain('evaluateAccess')
  })
})
