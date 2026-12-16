import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 认证测试命名守卫：`describe` / `it` / `test` 标题描述行为，不携带批次编号或优先级标签
 * （这类临时编号会随批次归档腐烂，且读测试列表时看不出被测行为）。只扫描认证相关测试；
 * 证据留在测试体 / 提交历史里。
 *
 * 例外：以下文件属于并行在途的 MFA / OTP / 小程序 / 另一批测试，按任务约定先不抢改，
 * 改名后从 allowlist 移除即可（allowlist 只减不增）。
 */
const SCAN_ROOTS = [
  'libs/auth/src',
  'apps/api/test/api/auth',
  'apps/api/test/api/system/policy-center',
  'apps/api/test/api/system/auth-client-policy.api-spec.ts',
  'apps/api/test/api/system/auth-client-policy-realm-gate.api-spec.ts',
] as const

const ALLOWLIST = new Set([
  'libs/auth/src/modules/mfa/__tests__/mfa.post.service.spec.ts',
  'libs/auth/src/modules/mfa/__tests__/mfa.service.spec.ts',
  'libs/auth/src/modules/otp/shared/__tests__/otp-abuse.service.spec.ts',
  'libs/auth/src/modules/otp/shared/__tests__/otp.shared.service.spec.ts',
  'libs/auth/src/modules/otp/__tests__/otp.service.send.spec.ts',
  'libs/auth/src/modules/wechat/__tests__/wechat-auth.realm-and-phone.spec.ts',
  'apps/api/test/api/auth/authz-p0.api-spec.ts',
  'apps/api/test/api/auth/otp/otp.api-spec.ts',
  'apps/api/test/api/auth/otp/otp.app-realm.api-spec.ts',
  'apps/api/test/api/auth/wechat/wechat-login.api-spec.ts',
])

const BATCH_ID_PATTERN =
  /\b(?:R\d+(?:-[A-Za-z0-9]+)?|BE-\d+|CL-\d+|TS-\d+|W-\d+|P\d+(?:-[A-Za-z0-9]+)?|K\d+[a-z]?|F-\d+|AU-\d+|OBS-\d+|REV-[A-Z]+-\d+|D\d+[a-z]?)\b|问题\s*\d+|批次\s*\d+/g

const TEST_TITLE_PATTERN =
  /\b(?:describe|it|test)(?:\.\w+)?\(\s*(?<quote>['"`])((?:\\.|(?!\k<quote>).)*)\k<quote>/g

const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-stage'])

function walkTestFiles(target: string, out: string[] = []): string[] {
  const absolute = resolve(process.cwd(), target)
  let entries
  try {
    entries = readdirSync(absolute, { withFileTypes: true })
  } catch {
    return out
  }

  for (const entry of entries) {
    const path = join(absolute, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walkTestFiles(path, out)
      continue
    }
    if (/\.(?:spec|api-spec)\.ts$/.test(entry.name)) out.push(path)
  }

  return out
}

function findViolations(): string[] {
  const violations: string[] = []

  for (const root of SCAN_ROOTS) {
    for (const file of walkTestFiles(root)) {
      const rel = relative(process.cwd(), file).split('\\').join('/')
      if (ALLOWLIST.has(rel)) continue

      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(TEST_TITLE_PATTERN)) {
        const title = match[2] ?? ''
        BATCH_ID_PATTERN.lastIndex = 0
        if (!BATCH_ID_PATTERN.test(title)) continue
        const line = text.slice(0, match.index).split('\n').length
        violations.push(`${rel}:${line} → ${title}`)
      }
    }
  }

  return violations
}

describe('认证测试命名 drift：标题不含批次编号', () => {
  it('扫描面非空（目录 / 正则改坏时守卫必须失效报警）', () => {
    expect(walkTestFiles('libs/auth/src').length).toBeGreaterThan(0)
    expect(walkTestFiles('apps/api/test/api/auth').length).toBeGreaterThan(0)
  })

  it('describe/it/test 标题以行为命名，不含 R1/R2/BE/TS/P/W/K/F/AU 等批次编号', () => {
    expect(
      findViolations(),
      '请把测试标题改成行为描述（批次编号留在注释 / 提交历史里）；在途 allowlist 只减不增',
    ).toEqual([])
  })
})
