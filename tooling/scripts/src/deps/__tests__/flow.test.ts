import { describe, expect, it } from 'vitest'

import type { DepsRuntime, DepsTarget, PnpmResult } from '../flow.ts'
import { PreconditionError, ViolationError } from '../../lib/errors.ts'
import { buildAddArgs, classifyPnpmFailure, pnpmErrorCode, runDeps, VERIFY_STEPS } from '../flow.ts'

type PnpmHandler = (args: readonly string[], files: Map<string, string>) => PnpmResult | undefined

const BASE_FILES: Record<string, string> = {
  'pnpm-workspace.yaml': [
    'packages:',
    "  - 'apps/*'",
    '  - packages/*',
    'catalog:',
    '  is-number: 7.0.0',
    '  axios: 1.22.0',
    '',
    'overrides:',
    '  axios: 1.22.0',
    '',
    'saveExact: true',
    '',
  ].join('\n'),
  'package.json': JSON.stringify(
    { name: 'walnut-admin', private: true, version: '0.0.1' },
    null,
    2,
  ),
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\npackages:\n  axios@1.22.0: {}\n",
}

function makeFiles(overrides: Record<string, string> = {}): Map<string, string> {
  return new Map(Object.entries({ ...BASE_FILES, ...overrides }))
}

function makeRuntime(
  files: Map<string, string>,
  handler: PnpmHandler = () => ({ code: 0, output: '' }),
  targets: readonly DepsTarget[] = [],
): {
  runtime: DepsRuntime
  calls: string[][]
  logs: string[]
  errors: string[]
} {
  const calls: string[][] = []
  const logs: string[] = []
  const errors: string[] = []
  const runtime: DepsRuntime = {
    cwd: '/fake-fixture',
    readFile: (relPath) => files.get(relPath) ?? null,
    writeFile: (relPath, content) => {
      files.set(relPath, content)
    },
    runPnpm: async (args) => {
      calls.push([...args])
      return handler(args, files) ?? { code: 0, output: '' }
    },
    log: (text) => logs.push(text),
    error: (text) => errors.push(text),
    targets,
  }
  return { runtime, calls, logs, errors }
}

const ASSERT_VERIFY_CALLS = VERIFY_STEPS.map((step) => [...step.args])

describe('buildAddArgs / classifyPnpmFailure（纯函数）', () => {
  it('root 用 -w；workspace 包用 --filter；dev 加 -D；顺序与 pnpm 12.30.1 实测一致', () => {
    expect(buildAddArgs({ name: 'ms', version: '2.1.3', to: 'root', dev: true })).toEqual([
      'add',
      '-w',
      '--save-catalog',
      '--save-exact',
      '-D',
      'ms@2.1.3',
    ])
    expect(
      buildAddArgs({ name: '@scope/pkg', version: '1.2.3', to: '@walnut/server', dev: false }),
    ).toEqual([
      'add',
      '--save-catalog',
      '--save-exact',
      '--filter',
      '@walnut/server',
      '@scope/pkg@1.2.3',
    ])
  })

  it('按 pnpm 错误码分类：构建脚本 / 冷却期 / 信任 / 其它', () => {
    expect(classifyPnpmFailure('... ERR_PNPM_IGNORED_BUILDS ...')).toBe('build-scripts')
    expect(classifyPnpmFailure('ERR_PNPM_NO_MATURE_MATCHING_VERSION')).toBe('release-age')
    expect(classifyPnpmFailure('ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION')).toBe('release-age')
    expect(classifyPnpmFailure('ERR_PNPM_TRUST_DOWNGRADE')).toBe('trust-policy')
    expect(classifyPnpmFailure('some other error')).toBe('other')
    expect(pnpmErrorCode('Error: ERR_PNPM_TRUST_DOWNGRADE\nhelp')).toBe('ERR_PNPM_TRUST_DOWNGRADE')
    expect(pnpmErrorCode('no code')).toBeNull()
  })
})

describe('deps add —— 成功路径（fake runtime，零真实仓库写入）', () => {
  it('root devDependency：add 参数正确，随后按序跑全部依赖验证', async () => {
    const files = makeFiles()
    const { runtime, calls, logs } = makeRuntime(files, (args) => {
      if (args[0] !== 'add') return undefined
      files.set(
        'pnpm-workspace.yaml',
        files
          .get('pnpm-workspace.yaml')!
          .replace('  is-number: 7.0.0', '  fresh: 2.0.0\n  is-number: 7.0.0'),
      )
      const manifest = JSON.parse(files.get('package.json')!) as Record<string, unknown>
      manifest.devDependencies = { fresh: 'catalog:' }
      files.set('package.json', JSON.stringify(manifest))
      files.set('pnpm-lock.yaml', `${files.get('pnpm-lock.yaml')}  fresh@2.0.0: {}\n`)
      return { code: 0, output: '' }
    })

    await runDeps(['add', 'fresh@2.0.0', '--to', 'root', '--dev'], runtime)

    expect(calls).toEqual([
      ['add', '-w', '--save-catalog', '--save-exact', '-D', 'fresh@2.0.0'],
      ...ASSERT_VERIFY_CALLS,
    ])
    expect(files.get('pnpm-workspace.yaml')).toContain('  fresh: 2.0.0')
    expect(
      (JSON.parse(files.get('package.json')!) as { devDependencies?: Record<string, string> })
        .devDependencies?.fresh,
    ).toBe('catalog:')
    expect(files.get('pnpm-lock.yaml')).toContain('fresh@2.0.0')
    expect(logs.join('\n')).toContain('deps add 完成')
  })

  it('workspace 包 dependency：--filter 指向目标包，manifest 写在该包 package.json', async () => {
    const files = makeFiles({
      'packages/example/package.json': JSON.stringify({
        name: '@walnut/example',
        private: true,
        version: '0.0.0',
      }),
    })
    const targets: DepsTarget[] = [
      { name: '@walnut/example', dir: 'packages/example', manifest: { name: '@walnut/example' } },
    ]
    const { runtime, calls } = makeRuntime(
      files,
      (args) => {
        if (args[0] !== 'add') return undefined
        const manifest = JSON.parse(files.get('packages/example/package.json')!) as Record<
          string,
          unknown
        >
        manifest.dependencies = { fresh: 'catalog:' }
        files.set('packages/example/package.json', JSON.stringify(manifest))
        return { code: 0, output: '' }
      },
      targets,
    )

    await runDeps(['add', 'fresh@2.0.0', '--to', '@walnut/example'], runtime)

    expect(calls[0]).toEqual([
      'add',
      '--save-catalog',
      '--save-exact',
      '--filter',
      '@walnut/example',
      'fresh@2.0.0',
    ])
    expect(calls.slice(1)).toEqual(ASSERT_VERIFY_CALLS)
    expect(
      (
        JSON.parse(files.get('packages/example/package.json')!) as {
          dependencies?: Record<string, string>
        }
      ).dependencies?.fresh,
    ).toBe('catalog:')
    expect(files.get('package.json')).not.toContain('fresh')
  })
})

describe('deps add —— 预检拒绝（不调用 pnpm、不改文件）', () => {
  it('目标 manifest 已声明同名依赖 → 指向 upgrade', async () => {
    const files = makeFiles({
      'package.json': JSON.stringify({
        name: 'walnut-admin',
        private: true,
        version: '0.0.1',
        dependencies: { fresh: 'catalog:' },
      }),
    })
    const { runtime, calls } = makeRuntime(files)
    await expect(runDeps(['add', 'fresh@2.0.0', '--to', 'root'], runtime)).rejects.toThrow(
      PreconditionError,
    )
    expect(calls).toEqual([])
  })

  it('catalog 已有不同版本 → 拒绝（共享版本走 upgrade）', async () => {
    const files = makeFiles({
      'pnpm-workspace.yaml': BASE_FILES['pnpm-workspace.yaml']!.replace(
        '  is-number: 7.0.0',
        '  fresh: 1.0.0\n  is-number: 7.0.0',
      ),
    })
    const { runtime, calls } = makeRuntime(files)
    await expect(runDeps(['add', 'fresh@2.0.0', '--to', 'root'], runtime)).rejects.toThrow(
      PreconditionError,
    )
    expect(calls).toEqual([])
  })

  it('未知 --to / 范围版本 / 同名 override 冲突都拒绝', async () => {
    const files = makeFiles({
      'pnpm-workspace.yaml': BASE_FILES['pnpm-workspace.yaml']!.replace(
        '  is-number: 7.0.0',
        '  fresh: 1.0.0\n  is-number: 7.0.0',
      ),
    })
    const { runtime } = makeRuntime(files)
    await expect(runDeps(['add', 'fresh@2.0.0', '--to', '@walnut/nope'], runtime)).rejects.toThrow(
      PreconditionError,
    )
    await expect(runDeps(['add', 'fresh@^2.0.0', '--to', 'root'], runtime)).rejects.toThrow(
      PreconditionError,
    )
    await expect(runDeps(['add', 'fresh@2.0.0', '--to', 'root'], runtime)).rejects.toThrow(
      PreconditionError,
    )
  })
})

describe('deps add —— 失败回滚 / 构建脚本审批点', () => {
  it('冷却期失败：pnpm 已写入的 catalog / manifest / lock 全部回滚，且不跑 verify', async () => {
    const initial = makeFiles()
    const files = new Map(initial)
    const { runtime, calls, errors } = makeRuntime(files, (args) => {
      if (args[0] !== 'add') return undefined
      // 模拟真实 pnpm：ERR_PNPM_NO_MATURE_MATCHING_VERSION 前已经把 catalog 写脏了
      files.set(
        'pnpm-workspace.yaml',
        files
          .get('pnpm-workspace.yaml')!
          .replace('  is-number: 7.0.0', '  fresh: 2.0.0\n  is-number: 7.0.0'),
      )
      files.set('package.json', `${files.get('package.json')}\n`)
      files.set('pnpm-lock.yaml', `${files.get('pnpm-lock.yaml')}\n`)
      return {
        code: 1,
        output:
          'ERR_PNPM_NO_MATURE_MATCHING_VERSION\n  fresh@2.0.0 was published within the minimumReleaseAge cutoff',
      }
    })

    await expect(runDeps(['add', 'fresh@2.0.0', '--to', 'root'], runtime)).rejects.toThrow(
      ViolationError,
    )
    expect(calls).toEqual([['add', '-w', '--save-catalog', '--save-exact', 'fresh@2.0.0']])
    expect([...files.entries()].sort()).toEqual([...initial.entries()].sort())
    expect(errors.join('\n')).toContain('minimumReleaseAge')
    expect(errors.join('\n')).toContain('已回滚')
  })

  it('trustPolicy 失败同样回滚', async () => {
    const initial = makeFiles()
    const files = new Map(initial)
    const { runtime, errors } = makeRuntime(files, (args) => {
      if (args[0] === 'add') {
        files.set('pnpm-workspace.yaml', `${files.get('pnpm-workspace.yaml')}\n# dirty\n`)
        return { code: 1, output: 'ERR_PNPM_TRUST_DOWNGRADE' }
      }
      return undefined
    })
    await expect(runDeps(['add', 'fresh@2.0.0', '--to', 'root'], runtime)).rejects.toThrow(
      ViolationError,
    )
    expect([...files.entries()].sort()).toEqual([...initial.entries()].sort())
    expect(errors.join('\n')).toContain('trustPolicy')
  })

  it('构建脚本失败（ERR_PNPM_IGNORED_BUILDS）保留写入并提示 allowBuilds（不自动批准）', async () => {
    const initial = makeFiles()
    const files = new Map(initial)
    const { runtime, calls, errors } = makeRuntime(files, (args) => {
      if (args[0] !== 'add') return undefined
      files.set('pnpm-workspace.yaml', `${files.get('pnpm-workspace.yaml')}  esbuild: 0.27.0\n`)
      files.set('package.json', '{"name":"walnut-admin","devDependencies":{"esbuild":"catalog:"}}')
      return { code: 1, output: 'ERR_PNPM_IGNORED_BUILDS\n  esbuild@0.27.0' }
    })
    await expect(
      runDeps(['add', 'esbuild@0.27.0', '--to', 'root', '--dev'], runtime),
    ).rejects.toThrow(ViolationError)
    expect(calls).toHaveLength(1)
    expect(files.get('package.json')).toContain('esbuild')
    expect(files.get('pnpm-workspace.yaml')).toContain('esbuild: 0.27.0')
    expect(errors.join('\n')).toContain('allowBuilds')
    expect(errors.join('\n')).toContain('pnpm ignored-builds')
  })
})

describe('deps upgrade —— 成功、回滚与拒绝', () => {
  it('同时更新 catalog 与同名 override，再 install + verify', async () => {
    const files = makeFiles()
    const { runtime, calls, logs } = makeRuntime(files, (args) => {
      if (args[0] === 'install') {
        files.set('pnpm-lock.yaml', "lockfileVersion: '9.0'\npackages:\n  axios@1.23.0: {}\n")
      }
      return { code: 0, output: '' }
    })
    await runDeps(['upgrade', 'axios@1.23.0'], runtime)
    expect(calls[0]).toEqual(['install', '--no-frozen-lockfile'])
    expect(calls.slice(1)).toEqual(ASSERT_VERIFY_CALLS)
    const ws = files.get('pnpm-workspace.yaml')!
    expect(ws.match(/^ {2}axios: 1\.23\.0$/gm)).toHaveLength(2)
    expect(ws).not.toContain('axios: 1.22.0')
    expect(ws).toContain('saveExact: true') // 其余文本原样
    expect(files.get('pnpm-lock.yaml')).toContain('axios@1.23.0')
    expect(logs.join('\n')).toContain('catalog + 同名 override 一起改')
  })

  it('upgrade 失败按错误类别回滚 catalog 与 lock', async () => {
    const initial = makeFiles()
    const files = new Map(initial)
    const { runtime, calls } = makeRuntime(files, (args) => {
      if (args[0] === 'install') {
        files.set('pnpm-lock.yaml', `${files.get('pnpm-lock.yaml')}\n# dirty\n`)
        return { code: 1, output: 'ERR_PNPM_TRUST_DOWNGRADE' }
      }
      return undefined
    })
    await expect(runDeps(['upgrade', 'is-number@7.0.1'], runtime)).rejects.toThrow(ViolationError)
    expect(calls).toEqual([['install', '--no-frozen-lockfile']])
    expect([...files.entries()].sort()).toEqual([...initial.entries()].sort())
  })

  it.each([
    ['missing', 'ghost@1.0.0'],
    ['same version', 'is-number@7.0.0'],
    ['non-exact catalog value', 'typescript@7.0.0'],
  ])('upgrade 预检拒绝：%s', async (_label, spec) => {
    const files = makeFiles({
      'pnpm-workspace.yaml': BASE_FILES['pnpm-workspace.yaml']!.replace(
        '  is-number: 7.0.0',
        '  is-number: 7.0.0\n  typescript: npm:typescript-native-bridge@6.0.3',
      ),
    })
    const { runtime, calls } = makeRuntime(files)
    await expect(runDeps(['upgrade', spec], runtime)).rejects.toThrow(PreconditionError)
    expect(calls).toEqual([])
  })

  it('同名 override 与 catalog 不相等时拒绝猜测', async () => {
    const files = makeFiles({
      'pnpm-workspace.yaml': BASE_FILES['pnpm-workspace.yaml']!.replace(
        '  axios: 1.22.0\n\nsaveExact',
        '  axios: 1.20.0\n\nsaveExact',
      ),
    })
    const { runtime } = makeRuntime(files)
    await expect(runDeps(['upgrade', 'axios@1.23.0'], runtime)).rejects.toThrow(PreconditionError)
  })
})

describe('deps verify / help', () => {
  it('verify 顺序跑五段依赖命令；第一段失败即停并报 ViolationError', async () => {
    const files = makeFiles()
    const { runtime, calls } = makeRuntime(files)
    await runDeps(['verify'], runtime)
    expect(calls).toEqual(ASSERT_VERIFY_CALLS)

    const failing = makeRuntime(files, (args) =>
      args[0] === 'walnut' && args[1] === 'deps:policy'
        ? { code: 1, output: 'violations' }
        : undefined,
    )
    await expect(runDeps(['verify'], failing.runtime)).rejects.toThrow(ViolationError)
    expect(failing.calls).toEqual([ASSERT_VERIFY_CALLS[0]])
    expect(failing.errors.join('\n')).toContain('依赖验证失败')
  })

  it('help 不调用 pnpm，只输出用法', async () => {
    const { runtime, calls, logs } = makeRuntime(makeFiles())
    await runDeps([], runtime)
    await runDeps(['--help'], runtime)
    expect(calls).toEqual([])
    expect(logs.join('\n')).toContain('add <pkg>@<exact-version>')
  })
})
