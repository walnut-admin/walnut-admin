import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

/**
 * test:security 固定清单 drift：安全 API / 集成 spec 必须全部进 package.json 的 test:security；
 * 清单路径存在 / 不重复 / 跑集成配置；新增安全 spec 时本守卫变红，迫使同步接线。
 * 扫描面 = 认证·安全·用户·策略中心 + 授权/守卫（platform）·设备·数据权限·审计·设备/数据/事务集成
 * —— 这些 spec 此前只在**不进 CI/prepush** 的 test:integration 跑，实测已随 Round6/7 语义变更腐化
 * （cap-guard-header 旧 UA 签名、guard-matrix 缺 step-up 锚点）。real-data 需 TEST_DATA=real
 * 单独跑，不进固定清单（exclude 由下方守卫钉住）。
 */

const SERVER_ROOT = process.cwd()

/** 目录下所有 API / 集成安全 spec 都属于清单扫描面 */
const REQUIRED_SPEC_DIRS = [
  { dir: 'apps/api/test/api/auth', suffix: '.api-spec.ts' },
  { dir: 'apps/api/test/api/security', suffix: '.api-spec.ts' },
  { dir: 'apps/api/test/api/system/policy-center', suffix: '.api-spec.ts' },
  { dir: 'apps/api/test/api/system/user', suffix: '.api-spec.ts' },
  { dir: 'apps/api/test/integration/auth', suffix: '.int-spec.ts' },
  { dir: 'apps/api/test/integration/security', suffix: '.int-spec.ts' },
  { dir: 'apps/api/test/integration/db', suffix: '.int-spec.ts' },
  {
    dir: 'apps/api/test/api/platform',
    suffix: '.api-spec.ts',
    exclude: ['apps/api/test/api/platform/real-data.api-spec.ts'],
  },
  { dir: 'apps/api/test/api/system/device', suffix: '.api-spec.ts' },
  { dir: 'apps/api/test/api/system/data-scope', suffix: '.api-spec.ts' },
  { dir: 'apps/api/test/api/system/logs', suffix: '.api-spec.ts' },
  { dir: 'apps/api/test/integration/device', suffix: '.int-spec.ts' },
  { dir: 'apps/api/test/integration/data', suffix: '.int-spec.ts' },
  { dir: 'apps/api/test/integration/tx', suffix: '.int-spec.ts' },
  { dir: 'apps/api/test/integration/platform', suffix: '.int-spec.ts' },
] as const

/** 根级 / 跨模块安全 spec（按文件名直点） */
const REQUIRED_FILES = [
  'apps/api/test/api/system/auth-client-policy.api-spec.ts',
  'apps/api/test/api/system/auth-client-policy-realm-gate.api-spec.ts',
  'apps/api/test/api/system/realm-write.api-spec.ts',
  'apps/api/test/integration/system/auth-miniapp-policy-state.int-spec.ts',
  'apps/api/test/integration/system/policy-runtime-consumers.int-spec.ts',
  'apps/api/test/integration/system/policy-runtime-wiring.int-spec.ts',
  'apps/api/test/api/system/role/role.api-spec.ts',
  'apps/api/test/api/system/menu/menu.api-spec.ts',
  'apps/api/test/api/shared/realm-shared.api-spec.ts',
  'apps/api/test/api/app/monitor/user/monitor-user.api-spec.ts',
] as const

function listSpecsUnder(dirRelative: string, suffix: string): string[] {
  const absolute = resolve(SERVER_ROOT, dirRelative)
  let stats
  try {
    stats = statSync(absolute)
  } catch {
    return []
  }
  if (!stats.isDirectory()) return []

  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-stage') {
          continue
        }
        walk(full)
        continue
      }
      if (entry.name.endsWith(suffix)) {
        out.push(relative(SERVER_ROOT, full).split('\\').join('/'))
      }
    }
  }
  walk(absolute)
  return out
}

interface ITestSecurityManifest {
  script: string
  args: string[]
  specArgs: string[]
}

function readTestSecurityManifest(): ITestSecurityManifest {
  const pkg = JSON.parse(readFileSync(resolve(SERVER_ROOT, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>
  }
  const script = pkg.scripts?.['test:security'] ?? ''
  const args = script.split(/\s+/).filter((token) => token !== '')
  const specArgs = args.filter((token) => token.endsWith('.ts') && !token.includes('vitest.config'))
  return { script, args, specArgs }
}

function requiredSpecs(): string[] {
  const specs = new Set<string>()
  for (const entry of REQUIRED_SPEC_DIRS) {
    const excluded = new Set<string>('exclude' in entry ? entry.exclude : [])
    for (const file of listSpecsUnder(entry.dir, entry.suffix)) {
      if (!excluded.has(file)) specs.add(file)
    }
  }
  for (const file of REQUIRED_FILES) {
    expect(statSync(resolve(SERVER_ROOT, file)).isFile(), `${file} 不存在`).toBe(true)
    specs.add(file)
  }
  return [...specs].sort()
}

describe('test:security 固定清单 drift：安全 spec 不漏接', () => {
  it('脚本使用集成测试配置（真实 PG + Redis），清单与扫描面精确一致', () => {
    const { script, specArgs } = readTestSecurityManifest()
    const required = requiredSpecs()

    expect(script).toContain('vitest run --config ./apps/api/vitest.config.integration.ts')
    // 不写魔法阈值（如 >50）：扫描面非空 + 与脚本精确一一对应（新增/删除/改名都会红）
    expect(
      required.length,
      '安全 spec 扫描面不能为空（目录改名 / 后缀口径失效会静默空集）',
    ).toBeGreaterThan(0)
    expect(
      new Set(specArgs),
      'test:security 清单必须与安全 spec 扫描面完全一致（不多不少；请同步 package.json 脚本或扫描面）',
    ).toEqual(new Set(required))
    expect(specArgs.length, 'test:security 存在重复路径').toBe(new Set(specArgs).size)
  })

  it('必需目录 / 文件扫描面非空（防目录改名后守卫静默空集）', () => {
    for (const { dir, suffix } of REQUIRED_SPEC_DIRS) {
      expect(listSpecsUnder(dir, suffix).length, `${dir} 下没有 ${suffix}`).toBeGreaterThan(0)
    }
    for (const file of REQUIRED_FILES) {
      expect(statSync(resolve(SERVER_ROOT, file)).isFile(), `${file} 不存在`).toBe(true)
    }
  })

  it('排除项不腐烂：每条 exclude 都对应真实文件，且确实不在固定清单里', () => {
    const { specArgs } = readTestSecurityManifest()
    for (const entry of REQUIRED_SPEC_DIRS) {
      const excluded = 'exclude' in entry ? entry.exclude : []
      for (const file of excluded) {
        expect(statSync(resolve(SERVER_ROOT, file)).isFile(), `exclude ${file} 不存在`).toBe(true)
        expect(specArgs, `${file} 在 exclude 里却仍被写进 test:security`).not.toContain(file)
      }
    }
  })

  it('清单内路径全部存在且不重复（脚本可执行、无悬空项）', () => {
    const { specArgs } = readTestSecurityManifest()
    const duplicates = specArgs.filter((file, index) => specArgs.indexOf(file) !== index)
    expect(duplicates, `test:security 存在重复路径`).toEqual([])

    const missing = specArgs.filter((file) => {
      try {
        return !statSync(resolve(SERVER_ROOT, file)).isFile()
      } catch {
        return true
      }
    })
    expect(missing, 'test:security 含不存在的路径').toEqual([])
  })

  it('所有 auth / security / policy-center / user API spec 与集成 auth/security/db spec 都已进入 test:security', () => {
    const { specArgs } = readTestSecurityManifest()
    const included = new Set(specArgs)
    const missing = requiredSpecs().filter((file) => !included.has(file))

    expect(
      missing,
      '以下安全 spec 未进入 test:security 固定清单（请同步 package.json 脚本）',
    ).toEqual([])
  })
})
