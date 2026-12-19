import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * env 访问边界 drift spec：生产源码裸读 process.env 只允许配置层与登记的小口
 * （libs/config/src/**、const/app/env.ts 的 getProcessEnv、Node 原生执行的 data-source.cli）。
 * 其他运行时读取走 getProcessEnv() 或显式注入 env；新增裸读会被判红，allowlist 只能缩小。
 * 字面量读取是否已登记由 env-registry.spec.ts 校验。
 * // LINK: apps/docs/src/zh-CN/content/plans/backend-env-config-governance-plan.md
 */

const SERVER_ROOT = process.cwd()
const SOURCE_ROOTS = ['libs', 'apps/api/src', 'apps/worker/src', 'apps/cli/src'] as const

/** 允许出现原始 process.env 的路径（精确文件或目录前缀，posix 形态） */
const PROCESS_ENV_ALLOWLIST: ReadonlyArray<{
  prefix: string
  isDirectory: boolean
  reason: string
}> = [
  {
    prefix: 'libs/config/src/',
    isDirectory: true,
    reason: '配置层：ConfigModule + registerAs 工厂 + 启动校验是 env 的唯一合法读取面',
  },
  {
    prefix: 'libs/const/src/app/env.ts',
    isDirectory: false,
    reason: '最低层运行环境判定与 getProcessEnv() 动态访问器',
  },
  {
    prefix: 'apps/cli/src/data-source.cli.ts',
    isDirectory: false,
    reason:
      'TypeORM migration CLI 由 Node 原生类型剥离执行，只用 process.env.NODE_ENV 定位 env-local',
  },
]

/** 已经迁到 getProcessEnv() 的运行时读取文件（锁定回退） */
const RUNTIME_READERS_MIGRATED = [
  'libs/cache/src/cache.service.ts',
  'libs/observability/src/event-bus/event-bus.config.ts',
  'apps/api/src/app/schedule.composition.ts',
  'apps/api/src/modules/techniques/task/bootstrap-task.module.ts',
  'apps/api/src/common/swagger/swagger.options.ts',
] as const

function toPosix(path: string): string {
  return path.replaceAll('\\', '/')
}

function relativeToServer(abs: string): string {
  return toPosix(abs.slice(resolve(SERVER_ROOT).length + 1))
}

function walkProductionSource(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'dist-stage', '__tests__', 'test'].includes(entry.name)) continue

    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      walkProductionSource(abs, out)
      continue
    }

    if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(abs)
    }
  }

  return out
}

function stripComments(source: string): string {
  // 足够覆盖生产源码里的整块 / 行注释；字符串内容不参与错报（env 键不会写在字符串里）
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function isAllowlisted(file: string): boolean {
  return PROCESS_ENV_ALLOWLIST.some((rule) =>
    rule.isDirectory ? file.startsWith(rule.prefix) : file === rule.prefix,
  )
}

const sourceEntries = SOURCE_ROOTS.flatMap((root) =>
  walkProductionSource(resolve(SERVER_ROOT, root)),
).map((abs) => ({
  file: relativeToServer(abs),
  code: stripComments(readFileSync(abs, 'utf8')),
}))

describe('env 访问边界：生产源码禁止裸 process.env（配置层与低层访问器除外）', () => {
  it('除 allowlist 外的生产源码零命中 process.env', () => {
    const offenders = sourceEntries
      .filter(({ file }) => !isAllowlisted(file))
      .filter(({ code }) => /\bprocess\s*\.\s*env\b/.test(code))
      .map(({ file }) => file)

    expect(
      offenders,
      `以下生产源码仍裸读 process.env；请改用配置层 / @walnut-server/const/app/env 的 getProcessEnv()，` +
        `或先在 ARCH-ENV-ALLOWLIST 登记理由：\n  ${offenders.join('\n  ')}`,
    ).toEqual([])
  })

  it('allowlist 条目都真实存在且确实包含 process.env（防止 allowlist 腐烂）', () => {
    for (const rule of PROCESS_ENV_ALLOWLIST) {
      const abs = resolve(
        SERVER_ROOT,
        rule.isDirectory ? join(rule.prefix, 'index.ts') : rule.prefix,
      )
      if (rule.isDirectory) {
        const dir = resolve(SERVER_ROOT, rule.prefix)
        expect(existsSync(dir), `${rule.prefix} 应存在`).toBe(true)
        const offenders = sourceEntries.filter(
          (entry) => entry.file.startsWith(rule.prefix) && /\bprocess\.env\b/.test(entry.code),
        )
        expect(
          offenders.length,
          `${rule.prefix} 应仍有 process.env 读取（说明 ${rule.reason}）`,
        ).toBeGreaterThan(0)
      } else {
        expect(existsSync(abs), `${rule.prefix} 应存在`).toBe(true)
        const entry = sourceEntries.find((candidate) => candidate.file === rule.prefix)
        expect(entry, `${rule.prefix} 应在扫描结果中`).toBeDefined()
        expect(entry?.code, `${rule.prefix} 应仍包含 process.env`).toContain('process.env')
      }
    }
  })

  it('已迁移的运行时读取文件都走 getProcessEnv()', () => {
    for (const file of RUNTIME_READERS_MIGRATED) {
      const entry = sourceEntries.find((candidate) => candidate.file === file)
      expect(entry, `${file} 应存在`).toBeDefined()
      expect(entry?.code, `${file} 应使用 getProcessEnv()`).toContain('getProcessEnv')
    }
  })

  it('cleanup 配置不读任何 env（Policy Center auth.cleanup.retention 唯一定源）', () => {
    const entry = sourceEntries.find(
      (candidate) => candidate.file === 'libs/const/src/app/cleanup.ts',
    )
    expect(entry, 'libs/const/src/app/cleanup.ts 应在扫描结果中').toBeDefined()
    expect(entry?.code, 'cleanup.ts 不应再含 env 读取').not.toContain('getProcessEnv')
    expect(entry?.code, 'cleanup.ts 不应再含 AUTH_RT_RETENTION_DAYS').not.toContain(
      'AUTH_RT_RETENTION_DAYS',
    )
  })

  it('client-policy 的 AUTH_CLIENT_* env 兜底层文件已删除', () => {
    expect(
      existsSync(resolve(SERVER_ROOT, 'libs/auth/src/modules/client/client-policy.env.ts')),
      'client-policy.env.ts 应已删除（env 治理：策略行 > 契约 / Policy Center 默认）',
    ).toBe(false)
  })
})
