import type { IDataScopeSystemChannelExemption } from './data-scope-system-channel.registry'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DATA_SCOPE_SYSTEM_CHANNEL_EXEMPTIONS } from './data-scope-system-channel.registry'

/**
 * P2-4（2026-12-11）：数据权限系统通道的**豁免登记门禁**。
 *
 * 背景（AUTHZ-17）：管理端「按 id 操作用户」的端点如果走 `withWalnutSystemManager` /
 * `runAsSystem` / `@DataScopeSystemChannel`，就绕过了部门天花板。P2-4 的验收口径是
 * 「`system` 通道只用于明确豁免的登录前置/系统任务」——本 spec 把这句话变成机械判据：
 *
 * 1. 扫描 `apps/api/src/**` 与 `libs/**` 的全部 `.ts`（排除测试 / 构建产物）；
 * 2. 文件里出现 `withWalnutSystemManager(` 或
 *    `WalnutAdminDecoratorDataScopeSystemChannel()` ⇒ 必须在 registry 登记；
 * 3. 登记必须写 owner + reason；登记了但代码里已无用法 ⇒ 红（防止豁免变白条）。
 *
 * 纯源码扫描（不启动 Nest / 不连库）。
 */

const SERVER_ROOT = process.cwd()
const SCAN_ROOTS = [join(SERVER_ROOT, 'apps/api/src'), join(SERVER_ROOT, 'libs')]

const DECORATOR_DEFINITION_FILE = 'libs/guards/src/decorators/dataScope.decorator.ts'

/**
 * RLS 帮手自身的定义文件：`withWalnutRlsTransaction(` 在这里是**机制实现**，不是
 * 某条业务路径在开系统通道（`runInWalnutSystemTransaction` 也在这里）。与装饰器
 * 定义文件同理排除。
 */
const RLS_HELPER_DEFINITION_FILE = 'libs/db/src/data-scope-rls.ts'

function toRepoPath(absolute: string): string {
  return relative(SERVER_ROOT, absolute).replaceAll('\\', '/')
}

function isTestFileName(name: string): boolean {
  return name.endsWith('.spec.ts') || name.endsWith('.test.ts') || name.endsWith('.d.ts')
}

/**
 * 去掉注释再扫描：文档/注释里引用 `@WalnutAdminDecoratorDataScopeSystemChannel()`
 * 是说明而不是用法（如 `libs/db/src/data-scope-rls.ts` 的对比注释），不能算豁免。
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__tests__') {
        continue
      }
      walkSourceFiles(full, out)
      continue
    }
    if (entry.isFile() && entry.name.endsWith('.ts') && !isTestFileName(entry.name)) {
      out.push(full)
    }
  }
  return out
}

interface IDetectedUsage {
  file: string
  kind: IDataScopeSystemChannelExemption['kind']
}

function detectUsages(): IDetectedUsage[] {
  const usages: IDetectedUsage[] = []

  for (const file of SCAN_ROOTS.flatMap((root) => walkSourceFiles(root))) {
    const repoPath = toRepoPath(file)
    const source = stripComments(readFileSync(file, 'utf8'))

    if (source.includes('withWalnutSystemManager(')) {
      usages.push({ file: repoPath, kind: 'with-walnut-system-manager' })
    }

    if (
      repoPath !== DECORATOR_DEFINITION_FILE &&
      source.includes('WalnutAdminDecoratorDataScopeSystemChannel()')
    ) {
      usages.push({ file: repoPath, kind: 'decorator' })
    }

    // SCOPE-01：guard / 登录前置阶段自管的 system RLS 事务（没有请求上下文）。
    // 只认「withWalnutRlsTransaction + system 设置常量」同时出现 —— 基类仓库用同一
    // 帮手但传的是 actor 设置（不是系统通道），不能误伤。
    if (
      repoPath !== RLS_HELPER_DEFINITION_FILE &&
      source.includes('withWalnutRlsTransaction(') &&
      source.includes('WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS')
    ) {
      usages.push({ file: repoPath, kind: 'with-walnut-rls-transaction' })
    }

    // SCOPE-01：ALS 系统通道标记。现有生产代码零调用（仅定义/测试），登记表为空；
    // 新增调用会立刻要求 owner + reason。
    if (source.includes('runAsSystem(')) {
      usages.push({ file: repoPath, kind: 'run-as-system' })
    }
  }

  return usages
}

describe('data-scope system channel：P2-4 豁免登记', () => {
  it('每个系统通道用法都有登记（登录前置 / 系统任务），且登记必须写理由', () => {
    const usages = detectUsages()
    const registered = new Set(
      DATA_SCOPE_SYSTEM_CHANNEL_EXEMPTIONS.map((entry) => `${entry.file}#${entry.kind}`),
    )

    const unregistered = usages
      .map((usage) => `${usage.file}#${usage.kind}`)
      .filter((key) => !registered.has(key))

    expect(unregistered).toEqual([])

    for (const exemption of DATA_SCOPE_SYSTEM_CHANNEL_EXEMPTIONS) {
      expect(exemption.owner.length).toBeGreaterThan(0)
      expect(exemption.reason.length).toBeGreaterThan(0)
    }
  })

  it('登记不悬空：表里每条都能在源码里找到用法', () => {
    const usageKeys = new Set(detectUsages().map((usage) => `${usage.file}#${usage.kind}`))

    const dangling = DATA_SCOPE_SYSTEM_CHANNEL_EXEMPTIONS.map(
      (entry) => `${entry.file}#${entry.kind}`,
    ).filter((key) => !usageKeys.has(key))

    expect(dangling).toEqual([])
  })

  it('登记不重复', () => {
    const keys = DATA_SCOPE_SYSTEM_CHANNEL_EXEMPTIONS.map((entry) => `${entry.file}#${entry.kind}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
})
