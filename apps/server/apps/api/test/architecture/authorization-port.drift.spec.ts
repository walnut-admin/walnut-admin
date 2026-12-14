import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 授权端口 / 匹配器下沉的机械守卫（R2-B1，纯静态扫描，不启动 Nest/DB）：
 * 一套匹配器（server 只 re-export contract；guard/interceptor 不 import 具体 provider）；
 * orRole 不接线（生产无 matchesWalnutAdminPermissionRequirement 调用方）；
 * admin hasPermission 调 contract matcher，不再用 permissions.includes。
 */

const SERVER_ROOT = process.cwd()
const ADMIN_SRC = join(SERVER_ROOT, '..', '..', 'apps', 'admin', 'src')

function isTestFile(name: string): boolean {
  return name.endsWith('.spec.ts') || name.endsWith('.test.ts') || name.endsWith('.d.ts')
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', '__tests__'].includes(entry.name)) continue
      walk(full, out)
      continue
    }
    if (entry.isFile() && entry.name.endsWith('.ts') && !isTestFile(entry.name)) out.push(full)
  }
  return out
}

function relativeToServer(file: string): string {
  return relative(SERVER_ROOT, file).replaceAll('\\', '/')
}

/** 注释里提到实现类名是允许的（文档说明），判据只看代码 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

/** 返回 pattern 命中的「行号:片段」清单（排障定位） */
function mentions(source: string, pattern: RegExp): string[] {
  const hits: string[] = []
  for (const match of source.matchAll(pattern)) {
    const index = match.index ?? 0
    const line = source.slice(0, index).split('\n').length
    hits.push(`${line}:${match[0].trim()}`)
  }
  return hits
}

describe('授权端口 drift：guard / interceptor 只依赖端口与 contract', () => {
  const guardSources = [
    ...walk(join(SERVER_ROOT, 'libs/guards/src/guards')),
    ...walk(join(SERVER_ROOT, 'libs/guards/src/interceptors')),
  ]

  it('guard / interceptor 不 import 具体 RbacAuthorizationProvider 实现', () => {
    const offenders = guardSources.flatMap((file) => {
      const source = stripComments(readFileSync(file, 'utf8'))
      return mentions(source, /RbacAuthorizationProvider/g).map(
        (hit) => `${relativeToServer(file)}:${hit}`,
      )
    })

    expect(
      offenders,
      `guard/interceptor 只能经 WALNUT_ADMIN_AUTHORIZATION_PROVIDER 端口取授权能力：\n${offenders.join('\n')}`,
    ).toEqual([])
  })

  it('permission / roles guard 注入端口符号，而不是 provider 类', () => {
    for (const name of ['guards/permission.guard.ts', 'guards/roles.guard.ts']) {
      const source = readFileSync(join(SERVER_ROOT, 'libs/guards/src', name), 'utf8')
      expect(source, `${name} 应注入 WALNUT_ADMIN_AUTHORIZATION_PROVIDER`).toContain(
        'WALNUT_ADMIN_AUTHORIZATION_PROVIDER',
      )
      expect(stripComments(source)).not.toContain('RbacAuthorizationProvider')
    }
  })

  it('生产代码没有第二份 permission matcher 实现（server 文件只有 re-export）', () => {
    const source = readFileSync(
      join(SERVER_ROOT, 'libs/guards/src/authorization/permission-matcher.ts'),
      'utf8',
    )

    expect(source).toContain("export * from '@walnut/contract/permission-match'")
    expect(source).not.toMatch(/(?:function|const|class)\s+matchesWalnutAdminPermission/)
    expect(source).not.toMatch(/function\s+matchesGrantWildcardPrefix/)
  })

  it('orRole 无生产调用方（matchesWalnutAdminPermissionRequirement 仅测试/定义使用）', () => {
    const roots = [
      join(SERVER_ROOT, 'libs'),
      join(SERVER_ROOT, 'apps/api/src'),
      join(SERVER_ROOT, 'apps/worker/src'),
      join(SERVER_ROOT, 'apps/cli/src'),
    ]
    const hits = roots.flatMap((root) =>
      walk(root).flatMap((file) => {
        const source = readFileSync(file, 'utf8')
        return mentions(source, /\bmatchesWalnutAdminPermissionRequirement\s*\(/g).map(
          (hit) => `${relativeToServer(file)}:${hit}`,
        )
      }),
    )

    expect(
      hits,
      [
        'orRole 接线需要单独评审（D-8）：@HasRole 已承担角色门，permission 的 OR 腿',
        '会让「有角色即绕过权限」成为隐式后门。生产代码不应调用该纯函数：',
        ...hits,
      ].join('\n'),
    ).toEqual([])
  })

  it('admin hasPermission 复用 contract matcher（不是第二套 includes）', () => {
    const source = readFileSync(join(ADMIN_SRC, 'store/modules/user/user-permission.ts'), 'utf8')

    expect(source).toContain('matchesWalnutAdminPermission')
    expect(source).toContain("from '@walnut/contract'")
    expect(source).not.toContain('permissions.includes(payload)')
  })
})
