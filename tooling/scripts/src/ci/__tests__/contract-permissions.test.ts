/**
 * `contract-permissions`（`pnpm walnut contract:permissions`）的用例 —— C12 从 server 的
 * `permissions-parity.drift.spec.ts` 迁移并改写为「夹具目录 + 纯函数」形态。
 *
 * 覆盖三类判据：扫描器（字面量 / 同文件常量 / contract 常量路径 / SetMetadata）、
 * 双向对账（覆盖 / 反孤儿 / 唯一性 / 排除前缀）、以及「解析失败必须 fail loudly」
 * （contract 形态变化 / 模板串实参）。夹具是一棵最小仓库树，不借用真实仓库的 contract。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  collectAllProblems,
  collectContractStructureProblems,
  collectCoverageProblems,
  collectFindings,
  collectReverseProblems,
  CONTRACT_PERMISSIONS_FILE,
  contractLeaves,
  loadContractPermissionTrees,
  PermissionScanError,
  scanAll,
} from '../contract-permissions.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const CONTRACT_PERMISSIONS = `export const SystemPermissions = {
  USER: {
    LIST: 'system:user:list',
    READ: 'system:user:read',
  },
  ROLE: {
    LIST: 'system:role:list',
  },
} as const

export const AppPermissions = {
  KEY: {
    READ: 'app:key:read',
  },
} as const

export const MePermissions = {
  AUTH: {
    OPAQUE: {
      CHANGE_PASSWORD: 'me:auth:opaque:changePassword',
    },
  },
} as const
`

const CONTROLLERS: Record<string, string> = {
  'apps/server/apps/api/src/modules/system/role/role.controller.ts': `const Permissions = {
  LIST: 'system:role:list',
}

@Controller('system/role')
export class RoleController {
  @WalnutAdminDecoratorHasPermission(Permissions.LIST) list() {}
}
`,
  'apps/server/apps/api/src/modules/system/user/user.controller.ts': `@Controller('system/user')
export class UserController {
  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.LIST) list() {}
  @WalnutAdminDecoratorHasPermission(SystemPermissions.USER.READ) read() {}
}
`,
  'apps/server/apps/api/src/modules/app/key/key.controller.ts': `@Controller('app/key')
export class KeyController {
  @SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, AppPermissions.KEY.READ)
  current() {}
}
`,
  'apps/server/apps/api/src/modules/me/me.controller.ts': `@Controller('me')
export class MeController {
  @WalnutAdminDecoratorHasPermission(MePermissions.AUTH.OPAQUE.CHANGE_PASSWORD) update() {}
}
`,
  'apps/server/libs/app-domain/src/demo/demo.controller.ts': `@Controller('app/demo')
export class DemoController {
  @WalnutAdminDecoratorHasPermission('app:demo:create') create() {}
}
`,
  'apps/server/libs/app-domain/src/error/error.controller.ts': `@Controller('app/error')
export class ErrorController {
  @WalnutAdminDecoratorHasPermission('app:error:test') test() {}
}
`,
}

interface FixtureOptions {
  contract?: string
  controllers?: Record<string, string>
}

function makeRepo(options: FixtureOptions = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'walnut-contract-permissions-'))
  roots.push(root)
  const write = (rel: string, content: string): void => {
    const file = join(root, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }

  write(CONTRACT_PERMISSIONS_FILE, options.contract ?? CONTRACT_PERMISSIONS)
  for (const [rel, content] of Object.entries(options.controllers ?? CONTROLLERS))
    write(rel, content)
  // 扫描面固定看 apps/server/libs/*/src —— 目录不存在时 readdir 会 ENOENT（不是被测行为）
  mkdirSync(join(root, 'apps/server/libs'), { recursive: true })
  return root
}

describe('contract-permissions —— 真实仓库', () => {
  it('本仓当前零问题（这条会在权限装饰器 / contract 漂移时先红）', () => {
    expect(collectFindings(REPO_ROOT)).toEqual([])
  })

  it('扫描面规模有下限（contract 源码解析器与装饰器扫描器都不是空转）', () => {
    const trees = loadContractPermissionTrees(REPO_ROOT)
    const scan = scanAll(REPO_ROOT, trees)
    expect(scan.fileCount).toBeGreaterThan(200)
    expect(scan.entries.length).toBeGreaterThan(100)
    expect(contractLeaves(trees).length).toBeGreaterThan(100)
  })
})

describe('contract-permissions —— 夹具扫描器', () => {
  it('四种实参形态都能解析：字面量 / 同文件常量 / contract 路径 / SetMetadata', () => {
    const root = makeRepo()
    const scan = scanAll(root, loadContractPermissionTrees(root))
    const values = scan.entries.map((entry) => entry.value)

    expect(values).toContain('system:role:list') // 同文件 const
    expect(values).toContain('system:user:list') // contract 路径
    expect(values).toContain('me:auth:opaque:changePassword') // 三层 contract 路径
    expect(values).toContain('app:key:read') // SetMetadata(PERMISSION)
    expect(values).toContain('app:demo:create') // 字面量（排除前缀）
    expect(scan.entries.some((entry) => entry.form === 'set-metadata')).toBe(true)
  })
})

describe('contract-permissions —— 对账反例（每条判据都要能红）', () => {
  it('装饰器实参不在 contract 全集 ⇒ 报红', () => {
    const root = makeRepo({
      controllers: {
        ...CONTROLLERS,
        'apps/server/apps/api/src/modules/system/unregistered.controller.ts': `@Controller('system/unregistered')
export class UnregisteredController {
  @WalnutAdminDecoratorHasPermission('system:unregistered:action') action() {}
}
`,
      },
    })
    const details = collectFindings(root).map((finding) => finding.detail)
    expect(details.some((detail) => detail.includes('system:unregistered:action'))).toBe(true)
  })

  it('contract 值没有执行点（死权限）⇒ 报红', () => {
    const root = makeRepo({
      contract: CONTRACT_PERMISSIONS.replace(
        "LIST: 'system:role:list',",
        "LIST: 'system:role:list',\n    DEAD: 'system:role:dead',",
      ),
    })
    const details = collectFindings(root).map((finding) => finding.detail)
    expect(details.some((detail) => detail.includes('system:role:dead'))).toBe(true)
  })

  it('跨分组重复值 ⇒ 报红', () => {
    const root = makeRepo({
      contract: CONTRACT_PERMISSIONS.replace(
        "READ: 'app:key:read',",
        "READ: 'app:key:read',\n    DUP: 'system:user:list',",
      ),
    })
    const details = collectFindings(root).map((finding) => finding.detail)
    expect(details.some((detail) => detail.includes('重复'))).toBe(true)
  })

  it('排除前缀出现在非 demo / error 文件 ⇒ 报红（真权限不许藏进排除名单）', () => {
    const injected = {
      file: 'apps/server/apps/api/src/modules/system/role/role.controller.ts',
      line: 1,
      raw: "'app:demo:create'",
      value: 'app:demo:create',
      form: 'has-permission' as const,
    }
    const problems = collectCoverageProblems({ entries: [injected], contractValues: [] })
    expect(problems.some((problem) => problem.includes('排除前缀'))).toBe(true)
  })

  it('对账自测：注入孤儿实参 / 死亡契约值 / 重复值都必须报红（证明对账不是空转）', () => {
    const scan = scanAll(makeRepo(), undefined)
    const contractValues = [
      ...scan.entries.map((entry) => entry.value),
      'app:injected:dead',
      'system:user:list', // 已存在 → 重复
    ]
    const injected = {
      file: 'apps/server/apps/api/src/modules/system/role/role.controller.ts',
      line: 1,
      raw: 'Permissions.CREATE',
      value: 'app:injected:orphan',
      form: 'has-permission' as const,
    }
    const problems = collectAllProblems({
      entries: [...scan.entries, injected],
      contractValues,
    })

    expect(problems.some((problem) => problem.includes('app:injected:orphan'))).toBe(true)
    expect(problems.some((problem) => problem.includes('app:injected:dead'))).toBe(true)
    expect(problems.some((problem) => problem.includes('重复'))).toBe(true)
  })
})

describe('contract-permissions —— 解析失败必须 fail loudly', () => {
  it('contract 分组缺失 ⇒ 抛 PermissionScanError', () => {
    const root = makeRepo({
      contract: CONTRACT_PERMISSIONS.replace('export const MePermissions', 'const MePermissions'),
    })
    expect(() => loadContractPermissionTrees(root)).toThrow(PermissionScanError)
  })

  it('权限实参用了模板串 ⇒ 抛出（不允许动态拼接静默漏扫）', () => {
    const root = makeRepo({
      controllers: {
        'apps/server/apps/api/src/modules/system/dynamic.controller.ts': `@Controller('system/dynamic')
export class DynamicController {
  @WalnutAdminDecoratorHasPermission(\`system:role:\${'list'}\`) list() {}
}
`,
      },
    })
    expect(() => scanAll(root, loadContractPermissionTrees(root))).toThrow(PermissionScanError)
  })

  it('contract 源码里一个值都解析不到 ⇒ 抛错（空集会让反孤儿永远通过）', () => {
    expect(collectReverseProblems({ entries: [], contractValues: ['x'] }).length).toBe(1)
    expect(collectContractStructureProblems(['System:Bad']).length).toBeGreaterThan(0)
  })
})
