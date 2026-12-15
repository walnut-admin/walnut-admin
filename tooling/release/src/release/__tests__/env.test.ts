/**
 * 发版子进程的环境策略 + 凭据解析。
 *
 * 为什么这些用例重要：`git push` 会触发本仓自己的 pre-push 钩子，而钩子内容可以被一次提交改掉 ——
 * 「有合并权限的人」不该因此被放大成「有发版机凭据的人」。策略是**剥掉**而不是 `--no-verify`。
 */

import type { ReleaseArgs } from '../args.ts'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseReleaseArgs } from '../args.ts'
import { resolveToken } from '../credentials.ts'

const ORIGINAL_GITHUB_TOKEN = process.env.GITHUB_TOKEN
const ORIGINAL_GH_TOKEN = process.env.GH_TOKEN
const ORIGINAL_MARKER = process.env.WALNUT_TEST_MARKER

/** 环境变量口径用例显式禁用 git credential 回退（避免用例受本机 credential store 影响） */
const ENV_ONLY = { readGitCredential: null } as const

function restoreEnv(name: string, original: string | undefined): void {
  if (original === undefined) delete process.env[name]
  else process.env[name] = original
}

/** 用生产代码拿一份默认 args，再按需覆盖（避免在用例里抄一份参数表） */
function argsWith(overrides: Partial<ReleaseArgs> = {}): ReleaseArgs {
  const parsed = parseReleaseArgs([])
  if (!parsed.ok) throw new Error(`默认参数应当解析成功：${parsed.message}`)
  return { ...parsed.args, ...overrides }
}

afterEach(() => {
  restoreEnv('GITHUB_TOKEN', ORIGINAL_GITHUB_TOKEN)
  restoreEnv('GH_TOKEN', ORIGINAL_GH_TOKEN)
  restoreEnv('WALNUT_TEST_MARKER', ORIGINAL_MARKER)
  vi.resetModules()
})

describe('子进程环境 RELEASE_CHILD_ENV —— 每个子进程统一从这里取环境', () => {
  it('剥掉全部凭据变量、强制 GIT_TERMINAL_PROMPT=0，且不是 process.env 本身', async () => {
    // 先设进 process.env 再动态 import：模块加载时就会做一次 sanitizeEnv
    process.env.GITHUB_TOKEN = 'ghp_dummy_token_that_must_be_stripped'
    process.env.GH_TOKEN = 'ghp_dummy_gh_token_that_must_be_stripped'
    vi.resetModules()
    const { RELEASE_CHILD_ENV, RELEASE_CHILD_ENV_SECRETS } = await import('../env.ts')

    expect([...RELEASE_CHILD_ENV_SECRETS]).toEqual(['GITHUB_TOKEN', 'GH_TOKEN'])
    for (const name of RELEASE_CHILD_ENV_SECRETS) {
      expect(process.env[name], `前提：${name} 应当已经设在 process.env 里`).toBeDefined()
      expect(
        RELEASE_CHILD_ENV[name],
        `${name} 绝不能进任何子进程（钩子内容可被一次提交改掉）`,
      ).toBeUndefined()
    }
    expect(RELEASE_CHILD_ENV.GIT_TERMINAL_PROMPT).toBe('0')
    expect(RELEASE_CHILD_ENV).not.toBe(process.env)
  })

  it('是 process.env 的克隆：非凭据变量照旧带过去', async () => {
    process.env.WALNUT_TEST_MARKER = 'keep-me'
    vi.resetModules()
    const { RELEASE_CHILD_ENV } = await import('../env.ts')
    expect(RELEASE_CHILD_ENV.WALNUT_TEST_MARKER).toBe('keep-me')
  })

  it('源对象不被就地改动（删掉的是克隆里那一份）', async () => {
    process.env.GITHUB_TOKEN = 'ghp_still_here_after_sanitize'
    vi.resetModules()
    const { RELEASE_CHILD_ENV } = await import('../env.ts')
    expect(RELEASE_CHILD_ENV.GITHUB_TOKEN).toBeUndefined()
    expect(process.env.GITHUB_TOKEN).toBe('ghp_still_here_after_sanitize')
  })
})

describe('resolveToken —— 来源顺序 `--token` > `GITHUB_TOKEN` > `GH_TOKEN` > git credential > 无', () => {
  it('--token 赢过环境变量，source 记作 --token', () => {
    process.env.GITHUB_TOKEN = 'ghp_from_environment'
    process.env.GH_TOKEN = 'ghp_from_gh_env'
    expect(resolveToken(argsWith({ token: 'ghp_from_flag' }), ENV_ONLY)).toEqual({
      token: 'ghp_from_flag',
      source: '--token',
    })
  })

  it('没有 --token 时用 GITHUB_TOKEN，source 记作 GITHUB_TOKEN', () => {
    process.env.GITHUB_TOKEN = 'ghp_from_environment'
    process.env.GH_TOKEN = 'ghp_from_gh_env'
    expect(resolveToken(argsWith(), ENV_ONLY)).toEqual({
      token: 'ghp_from_environment',
      source: 'GITHUB_TOKEN',
    })
  })

  it('没有 GITHUB_TOKEN 时回退到 GH_TOKEN，source 记作 GH_TOKEN', () => {
    delete process.env.GITHUB_TOKEN
    process.env.GH_TOKEN = 'ghp_from_gh_env'
    expect(resolveToken(argsWith(), ENV_ONLY)).toEqual({
      token: 'ghp_from_gh_env',
      source: 'GH_TOKEN',
    })
  })

  it('环境变量首尾空白被 trim；只有空白等于没给', () => {
    delete process.env.GH_TOKEN
    process.env.GITHUB_TOKEN = '  ghp_padded  '
    expect(resolveToken(argsWith(), ENV_ONLY)).toEqual({
      token: 'ghp_padded',
      source: 'GITHUB_TOKEN',
    })

    process.env.GITHUB_TOKEN = '   '
    expect(resolveToken(argsWith(), ENV_ONLY)).toEqual({ token: null, source: null })
  })

  it('两个环境变量都没有且没有 credential 回退 ⇒ { token: null, source: null }', () => {
    delete process.env.GITHUB_TOKEN
    delete process.env.GH_TOKEN
    expect(resolveToken(argsWith(), ENV_ONLY)).toEqual({ token: null, source: null })
  })

  it('可注入 env 对象（用例不必改 process.env）', () => {
    expect(
      resolveToken(argsWith(), {
        env: { GH_TOKEN: 'ghp_injected_env' },
        readGitCredential: null,
      }),
    ).toEqual({ token: 'ghp_injected_env', source: 'GH_TOKEN' })
  })
})

describe('resolveToken —— git credential fill 回退', () => {
  it('token 来源为空时按 origin host 调用 credential helper，source=git-credential', () => {
    const seen: string[] = []
    const resolved = resolveToken(argsWith(), {
      env: {},
      remoteUrl: 'https://github.com/o/r.git',
      readGitCredential: (host) => {
        seen.push(host)
        return 'ghp_from_credential_store'
      },
    })
    expect(seen).toEqual(['github.com'])
    expect(resolved).toEqual({ token: 'ghp_from_credential_store', source: 'git-credential' })
  })

  it('企业 host 原样传给 credential helper', () => {
    const seen: string[] = []
    resolveToken(argsWith(), {
      env: {},
      remoteUrl: 'git@git.corp.example.com:team/repo.git',
      readGitCredential: (host) => {
        seen.push(host)
        return 'ghp_enterprise'
      },
    })
    expect(seen).toEqual(['git.corp.example.com'])
  })

  it('--token / 环境变量命中时不触碰 credential helper', () => {
    let calls = 0
    const reader = (): string => {
      calls++
      return 'ghp_should_not_be_used'
    }
    expect(
      resolveToken(argsWith({ token: 'ghp_from_flag' }), {
        env: {},
        remoteUrl: 'https://github.com/o/r.git',
        readGitCredential: reader,
      }),
    ).toEqual({ token: 'ghp_from_flag', source: '--token' })
    expect(
      resolveToken(argsWith(), {
        env: { GITHUB_TOKEN: 'ghp_from_env' },
        remoteUrl: 'https://github.com/o/r.git',
        readGitCredential: reader,
      }),
    ).toEqual({ token: 'ghp_from_env', source: 'GITHUB_TOKEN' })
    expect(calls).toBe(0)
  })

  it('credential helper 无凭据 / origin 非 GitHub / 显式关闭回退 ⇒ { token: null, source: null }', () => {
    expect(
      resolveToken(argsWith(), {
        env: {},
        remoteUrl: 'https://github.com/o/r.git',
        readGitCredential: () => null,
      }),
    ).toEqual({ token: null, source: null })

    let called = 0
    const reader = (): string => {
      called++
      return 'ghp_never'
    }
    expect(
      resolveToken(argsWith(), {
        env: {},
        remoteUrl: 'file:///tmp/repo.git',
        readGitCredential: reader,
      }),
    ).toEqual({ token: null, source: null })
    expect(
      resolveToken(argsWith(), {
        env: {},
        remoteUrl: null,
        readGitCredential: reader,
      }),
    ).toEqual({ token: null, source: null })
    expect(called).toBe(0)
  })
})
