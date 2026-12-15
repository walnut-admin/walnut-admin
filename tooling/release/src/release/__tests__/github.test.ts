/**
 * GitHub REST 客户端：Release 查询 + release PR / checks / merge / 分支清理。
 *
 * 「没有 Release」与「查不到」必须分开（404 / 空响应体 = null；网络故障 = 抛），
 * 把查询失败当成「没有」会让续跑阶梯误判。凭据一律走 Authorization 头，**不进 URL**。
 * 写操作（创建/合并 PR、删分支）缺 token 时在发请求之前就拒绝。
 *
 * remote 解析 / token 掩码 / API base / 网页链接的用例已随那四个函数下沉到
 * `@walnut/scripts` 的 `lib/__tests__/github.test.ts`。
 */

import type { GithubRepo } from '../github.ts'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createPullRequest,
  deleteBranchRef,
  findPullRequestsByHead,
  findRelease,
  getPullRequest,
  listCheckRunsForRef,
  mergePullRequest,
} from '../github.ts'

const originalApiUrl = process.env.GITHUB_API_URL

const REPO: GithubRepo = { host: 'github.com', owner: 'o', repo: 'r' }
const TOKEN = 'ghp_supersecrettokenvalue'

interface StubResponse {
  ok: boolean
  status: number
  text: () => Promise<string>
}

function responseOf(body: string, status = 200): StubResponse {
  return { ok: status >= 200 && status < 300, status, text: async () => body }
}

/** 装上 fetch 桩并返回它（调用参数供检查 URL / init） */
function stubFetch(response: StubResponse) {
  const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) => response)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function stubFetchSequence(responses: StubResponse[]) {
  let index = 0
  const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) => {
    const response = responses[index]
    index++
    if (!response) throw new Error('stub sequence exhausted')
    return response
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function prJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number: 12,
    state: 'open',
    merged: false,
    merged_at: null,
    mergeable: true,
    mergeable_state: 'clean',
    merge_commit_sha: null,
    head: { sha: 'abc123' },
    html_url: 'https://github.com/o/r/pull/12',
    ...overrides,
  }
}

beforeEach(() => {
  delete process.env.GITHUB_API_URL
})

afterEach(() => {
  if (originalApiUrl === undefined) delete process.env.GITHUB_API_URL
  else process.env.GITHUB_API_URL = originalApiUrl
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('findRelease —— 「没有 Release」与「查不到」分开', () => {
  it('http 404 ⇒ null，且不重试', async () => {
    const fetchMock = stubFetch(responseOf('{"message":"Not Found"}', 404))
    await expect(findRelease({ token: null, repo: REPO }, 'v1.2.0')).resolves.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('200 + 响应体是 JSON null ⇒ null', async () => {
    stubFetch(responseOf('null'))
    await expect(findRelease({ token: null, repo: REPO }, 'v1.2.0')).resolves.toBeNull()
  })

  it('200 + 空响应体 ⇒ null', async () => {
    stubFetch(responseOf(''))
    await expect(findRelease({ token: null, repo: REPO }, 'v1.2.0')).resolves.toBeNull()
  })

  it('200 + 对象但没有 id ⇒ null', async () => {
    stubFetch(responseOf(JSON.stringify({ tag_name: 'v1.2.0', name: 'x' })))
    await expect(findRelease({ token: null, repo: REPO }, 'v1.2.0')).resolves.toBeNull()
  })

  it('200 + 真 Release ⇒ 收口成 GithubRelease', async () => {
    stubFetch(
      responseOf(
        JSON.stringify({
          id: 42,
          tag_name: 'v1.2.0',
          name: 'v1.2.0',
          body: '正文',
          html_url: 'https://github.com/o/r/releases/tag/v1.2.0',
          draft: false,
          prerelease: false,
        }),
      ),
    )
    await expect(findRelease({ token: null, repo: REPO }, 'v1.2.0')).resolves.toEqual({
      id: 42,
      tagName: 'v1.2.0',
      name: 'v1.2.0',
      body: '正文',
      url: 'https://github.com/o/r/releases/tag/v1.2.0',
      draft: false,
      prerelease: false,
    })
  })

  it('5xx 用尽重试后抛（调用方据此把 releaseChecked 置 false）', async () => {
    const fetchMock = stubFetch(responseOf('boom', 503))
    await expect(findRelease({ token: null, repo: REPO }, 'v1.2.0')).rejects.toThrow('HTTP 503')
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1)
  })

  it('token 只走 Authorization 头，绝不进 URL', async () => {
    const fetchMock = stubFetch(responseOf('null'))
    await findRelease({ token: TOKEN, repo: REPO }, 'v1.2.0')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const call = fetchMock.mock.calls[0]
    const url = String(call?.[0])
    const init = call?.[1]
    expect(url).toBe('https://api.github.com/repos/o/r/releases/tags/v1.2.0')
    expect(url).not.toContain(TOKEN)
    expect(init?.method).toBe('GET')
    expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBe(
      `Bearer ${TOKEN}`,
    )
  })

  it('没有 token 时不带 Authorization 头（公开仓匿名查询）', async () => {
    const fetchMock = stubFetch(responseOf('null'))
    await findRelease({ token: null, repo: REPO }, 'v1.2.0')
    const init = fetchMock.mock.calls[0]?.[1]
    const headers = (init?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBeUndefined()
    expect(headers.Accept).toBe('application/vnd.github+json')
  })
})

describe('findPullRequestsByHead —— 按 head 分支查 open / all PR', () => {
  it('get /pulls?head=owner:branch&state=…，并把 merged_at 也收口成 merged', async () => {
    const fetchMock = stubFetch(
      responseOf(
        JSON.stringify([
          prJson(),
          prJson({
            number: 11,
            state: 'closed',
            merged: true,
            merged_at: '2026-01-01T00:00:00Z',
            mergeable: null,
            mergeable_state: 'unknown',
            merge_commit_sha: 'def456',
            head: { sha: 'old123' },
            html_url: 'https://github.com/o/r/pull/11',
          }),
        ]),
      ),
    )
    const prs = await findPullRequestsByHead({ token: TOKEN, repo: REPO }, 'release/v1.2.3', 'all')
    expect(prs).toEqual([
      {
        number: 12,
        state: 'open',
        merged: false,
        mergeable: true,
        mergeableState: 'clean',
        mergeCommitSha: null,
        headSha: 'abc123',
        htmlUrl: 'https://github.com/o/r/pull/12',
      },
      {
        number: 11,
        state: 'closed',
        merged: true,
        mergeable: null,
        mergeableState: 'unknown',
        mergeCommitSha: 'def456',
        headSha: 'old123',
        htmlUrl: 'https://github.com/o/r/pull/11',
      },
    ])
    const call = fetchMock.mock.calls[0]
    const url = String(call?.[0])
    expect(url).toContain('https://api.github.com/repos/o/r/pulls?')
    const parsed = new URL(url)
    expect(parsed.searchParams.get('head')).toBe('o:release/v1.2.3')
    expect(parsed.searchParams.get('state')).toBe('all')
    expect(parsed.searchParams.get('per_page')).toBe('100')
    expect(parsed.searchParams.get('head')).not.toContain(TOKEN)
  })

  it('state 默认 open；响应不是数组 → 报错', async () => {
    const fetchMock = stubFetch(responseOf('[]'))
    await expect(
      findPullRequestsByHead({ token: TOKEN, repo: REPO }, 'release/v1.2.3'),
    ).resolves.toEqual([])
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get('state')).toBe('open')

    stubFetch(responseOf('{"message":"bad"}'))
    await expect(
      findPullRequestsByHead({ token: TOKEN, repo: REPO }, 'release/v1.2.3'),
    ).rejects.toThrow('不是数组')
  })
})

describe('createPullRequest —— 需要 token 的 POST', () => {
  it('post /pulls，body 含 head/base/title/body，返回收口的 PR', async () => {
    const fetchMock = stubFetch(
      responseOf(JSON.stringify(prJson({ mergeable_state: 'unknown' })), 201),
    )
    const pr = await createPullRequest(
      { token: TOKEN, repo: REPO },
      { head: 'release/v1.2.3', base: 'main', title: 'chore(release): v1.2.3', body: '正文' },
    )
    expect(pr.number).toBe(12)
    expect(pr.mergeableState).toBe('unknown')

    const call = fetchMock.mock.calls[0]
    expect(String(call?.[0])).toBe('https://api.github.com/repos/o/r/pulls')
    expect(call?.[1]?.method).toBe('POST')
    const headers = call?.[1]?.headers as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
    expect(headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      head: 'release/v1.2.3',
      base: 'main',
      title: 'chore(release): v1.2.3',
      body: '正文',
    })
  })

  it('没有 token 时在发请求之前拒绝', async () => {
    const fetchMock = stubFetch(responseOf(JSON.stringify(prJson()), 201))
    await expect(
      createPullRequest(
        { token: null, repo: REPO },
        { head: 'release/v1.2.3', base: 'main', title: 't', body: 'b' },
      ),
    ).rejects.toThrow('需要 token')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('4xx 立即失败（不重试）且带截断的响应体', async () => {
    const fetchMock = stubFetch(responseOf('{"message":"A pull request already exists"}', 422))
    await expect(
      createPullRequest(
        { token: TOKEN, repo: REPO },
        { head: 'release/v1.2.3', base: 'main', title: 't', body: 'b' },
      ),
    ).rejects.toThrow('HTTP 422 {"message":"A pull request already exists"}')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('5xx 重试后成功', async () => {
    const fetchMock = stubFetchSequence([
      responseOf('boom', 503),
      responseOf(JSON.stringify(prJson({ number: 13 })), 201),
    ])
    const pr = await createPullRequest(
      { token: TOKEN, repo: REPO },
      { head: 'release/v1.2.3', base: 'main', title: 't', body: 'b' },
    )
    expect(pr.number).toBe(13)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('getPullRequest —— 读取 PR 状态 / mergeable_state / merge sha', () => {
  it('get /pulls/{number} 并收口字段', async () => {
    const fetchMock = stubFetch(
      responseOf(
        JSON.stringify(
          prJson({
            number: 7,
            state: 'closed',
            merged: true,
            mergeable: null,
            mergeable_state: 'clean',
            merge_commit_sha: 'merge-sha',
            head: { sha: 'head-sha' },
          }),
        ),
      ),
    )
    const pr = await getPullRequest({ token: TOKEN, repo: REPO }, 7)
    expect(pr).toEqual({
      number: 7,
      state: 'closed',
      merged: true,
      mergeable: null,
      mergeableState: 'clean',
      mergeCommitSha: 'merge-sha',
      headSha: 'head-sha',
      htmlUrl: 'https://github.com/o/r/pull/12',
    })
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://api.github.com/repos/o/r/pulls/7')
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('GET')
  })

  it('404 立即失败；非法 PR 编号直接拒绝', async () => {
    const fetchMock = stubFetch(responseOf('{"message":"Not Found"}', 404))
    await expect(getPullRequest({ token: TOKEN, repo: REPO }, 99)).rejects.toThrow(
      'HTTP 404 {"message":"Not Found"}',
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await expect(getPullRequest({ token: TOKEN, repo: REPO }, 0)).rejects.toThrow('正整数')
  })
})

describe('listCheckRunsForRef —— 分页', () => {
  it('total_count > 100/单页未取齐时按 page 继续拉，收口 name/status/conclusion', async () => {
    const fetchMock = stubFetchSequence([
      responseOf(
        JSON.stringify({
          total_count: 3,
          check_runs: [
            {
              name: 'Lint / Types / Test / Boundaries',
              status: 'completed',
              conclusion: 'success',
            },
            {
              name: 'Build (server + shared packages, admin if secrets available)',
              status: 'in_progress',
              conclusion: null,
            },
          ],
        }),
      ),
      responseOf(
        JSON.stringify({
          total_count: 3,
          check_runs: [
            {
              name: 'Dependency review (fail on high)',
              status: 'completed',
              conclusion: 'success',
            },
          ],
        }),
      ),
    ])
    const result = await listCheckRunsForRef({ token: TOKEN, repo: REPO }, 'abc123')
    expect(result).toEqual({
      totalCount: 3,
      checks: [
        {
          name: 'Lint / Types / Test / Boundaries',
          status: 'completed',
          conclusion: 'success',
        },
        {
          name: 'Build (server + shared packages, admin if secrets available)',
          status: 'in_progress',
          conclusion: null,
        },
        {
          name: 'Dependency review (fail on high)',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const firstUrl = new URL(String(fetchMock.mock.calls[0]?.[0]))
    expect(firstUrl.pathname).toBe('/repos/o/r/commits/abc123/check-runs')
    expect(firstUrl.searchParams.get('per_page')).toBe('100')
    expect(firstUrl.searchParams.get('page')).toBeNull()
    expect(new URL(String(fetchMock.mock.calls[1]?.[0])).searchParams.get('page')).toBe('2')
  })

  it('一页取齐时不再请求下一页', async () => {
    const fetchMock = stubFetch(
      responseOf(
        JSON.stringify({
          total_count: 1,
          check_runs: [
            {
              name: 'Dependency review (fail on high)',
              status: 'completed',
              conclusion: 'success',
            },
          ],
        }),
      ),
    )
    const result = await listCheckRunsForRef({ token: null, repo: REPO }, 'abc123')
    expect(result.totalCount).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('mergePullRequest —— PUT merge，固定 merge_method=merge', () => {
  it('发送 commit_title/commit_message 并返回 merged/sha', async () => {
    const fetchMock = stubFetch(
      responseOf(JSON.stringify({ sha: 'merge-sha', merged: true, message: 'merged' })),
    )
    const result = await mergePullRequest({ token: TOKEN, repo: REPO }, 7, {
      title: 'Merge pull request #7 from o/release/v1.2.3',
      message: 'chore(release): v1.2.3',
    })
    expect(result).toEqual({ merged: true, sha: 'merge-sha' })

    const call = fetchMock.mock.calls[0]
    expect(String(call?.[0])).toBe('https://api.github.com/repos/o/r/pulls/7/merge')
    expect(call?.[1]?.method).toBe('PUT')
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      merge_method: 'merge',
      commit_title: 'Merge pull request #7 from o/release/v1.2.3',
      commit_message: 'chore(release): v1.2.3',
    })
    expect((call?.[1]?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('merged=false 原样返回（调用方据此拒绝继续打 tag）', async () => {
    stubFetch(responseOf(JSON.stringify({ sha: null, merged: false, message: 'not mergeable' })))
    await expect(
      mergePullRequest({ token: TOKEN, repo: REPO }, 7, { title: 't', message: 'm' }),
    ).resolves.toEqual({ merged: false, sha: null })
  })

  it('405 立即失败并带响应体；缺 token 在发请求前拒绝', async () => {
    const fetchMock = stubFetch(responseOf('{"message":"Pull Request is not mergeable"}', 405))
    await expect(
      mergePullRequest({ token: TOKEN, repo: REPO }, 7, { title: 't', message: 'm' }),
    ).rejects.toThrow('HTTP 405 {"message":"Pull Request is not mergeable"}')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.unstubAllGlobals()
    const noTokenFetch = stubFetch(responseOf('{}'))
    await expect(
      mergePullRequest({ token: null, repo: REPO }, 7, { title: 't', message: 'm' }),
    ).rejects.toThrow('需要 token')
    expect(noTokenFetch).not.toHaveBeenCalled()
  })
})

describe('deleteBranchRef —— 合并后 best-effort 清理 release 分支', () => {
  it('delete /git/refs/heads/<branch>（路径分段编码）', async () => {
    const fetchMock = stubFetch(responseOf('', 204))
    await deleteBranchRef({ token: TOKEN, repo: REPO }, 'release/v1.2.3')
    const call = fetchMock.mock.calls[0]
    expect(String(call?.[0])).toBe('https://api.github.com/repos/o/r/git/refs/heads/release/v1.2.3')
    expect(call?.[1]?.method).toBe('DELETE')
    expect((call?.[1]?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('缺 token 在发请求前拒绝', async () => {
    const fetchMock = stubFetch(responseOf('', 204))
    await expect(deleteBranchRef({ token: null, repo: REPO }, 'release/v1.2.3')).rejects.toThrow(
      '需要 token',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
