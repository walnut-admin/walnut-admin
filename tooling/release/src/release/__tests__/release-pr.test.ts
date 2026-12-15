/**
 * Release PR 确定性逻辑：命名 / 正文 / 必需检查判定 / 轮询等待（注入 sleep + clock + 取数，
 * 零网络、零真实等待）。
 */

import type { GithubCheckRun, GithubPullRequest } from '../github.ts'
import { describe, expect, it, vi } from 'vitest'
import {
  buildMergeCommitTitle,
  buildReleasePrBody,
  buildReleasePrTitle,
  evaluateCheckRuns,
  RELEASE_PR_POLL_INTERVAL_DEFAULT_MS,
  RELEASE_PR_REQUIRED_CHECKS,
  RELEASE_PR_WAIT_TIMEOUT_DEFAULT_MS,
  releaseBranchForVersion,
  releasePrWaitTimeoutMs,
  waitForReleasePr,
} from '../release-pr.ts'

function pr(overrides: Partial<GithubPullRequest> = {}): GithubPullRequest {
  return {
    number: 12,
    state: 'open',
    merged: false,
    mergeable: true,
    mergeableState: 'clean',
    mergeCommitSha: null,
    headSha: 'head-sha',
    htmlUrl: 'https://github.com/o/r/pull/12',
    ...overrides,
  }
}

function check(
  name: string,
  status = 'completed',
  conclusion: string | null = 'success',
): GithubCheckRun {
  return { name, status, conclusion }
}

function passingChecks(): GithubCheckRun[] {
  return RELEASE_PR_REQUIRED_CHECKS.map((name) => check(name))
}

describe('release PR 命名 / 正文', () => {
  it('branch / title / merge commit title', () => {
    expect(releaseBranchForVersion('1.2.3')).toBe('release/v1.2.3')
    expect(releaseBranchForVersion('v1.2.3')).toBe('release/v1.2.3')
    expect(buildReleasePrTitle('1.2.3')).toBe('chore(release): v1.2.3')
    expect(buildReleasePrTitle('v1.2.3')).toBe('chore(release): v1.2.3')
    expect(
      buildMergeCommitTitle({
        prNumber: 12,
        owner: 'walnut-admin',
        headBranch: 'release/v1.2.3',
      }),
    ).toBe('Merge pull request #12 from walnut-admin/release/v1.2.3')
  })

  it('正文含版本跃迁 / 基线 tag / release commit / CI 验证后合并', () => {
    const body = buildReleasePrBody({
      version: '1.2.3',
      fromVersion: '1.2.2',
      baseTag: 'v1.2.2',
      releaseCommitSha: 'abcdef1234567890',
      baseBranch: 'main',
    })
    expect(body).toContain('Automated release PR for v1.2.3')
    expect(body).toContain('v1.2.2 → v1.2.3')
    expect(body).toContain('Base tag: v1.2.2')
    expect(body).toContain('`chore(release): v1.2.3`（`abcdef123456`）')
    expect(body).toContain('`release/v1.2.3` → `main`')
    expect(body).toContain('Required CI checks run on this PR before merge')
    expect(body).toContain('tags the merge commit `v1.2.3`')
    expect(body).toContain('pushes only the tag')
  })

  it('首次发版没有基线 tag 时明确写出', () => {
    const body = buildReleasePrBody({ version: '0.1.0', baseTag: null, releaseCommitSha: null })
    expect(body).toContain('首次发版 → v0.1.0')
    expect(body).toContain('Base tag: （无，首次发版）')
    expect(body).toContain('`chore(release): v0.1.0`')
  })
})

describe('必需检查列表 —— 与 main 分支保护一致', () => {
  it('包含 6 个必需检查的名字', () => {
    expect(RELEASE_PR_REQUIRED_CHECKS).toEqual([
      'Lint / Types / Test / Boundaries',
      'Build (server + shared packages, admin if secrets available)',
      'OpenAPI drift (export + generate)',
      'Auth authorization matrix (DB-backed)',
      'Real server process e2e (dist + HTTP)',
      'Dependency review (fail on high)',
    ])
  })
})

describe('evaluateCheckRuns —— pending / passed / failed', () => {
  it('必选检查全部 completed/success ⇒ passed（额外 neutral 不影响）', () => {
    const evaluation = evaluateCheckRuns([
      ...passingChecks(),
      check('Pages changed - docs', 'completed', 'neutral'),
      check('actionlint'),
    ])
    expect(evaluation.phase).toBe('passed')
    expect(evaluation.passed).toEqual([...RELEASE_PR_REQUIRED_CHECKS])
    expect(evaluation.failed).toEqual([])
  })

  it('缺少 / 进行中的必需检查 ⇒ pending', () => {
    const checks = passingChecks().filter((item) => item.name !== RELEASE_PR_REQUIRED_CHECKS[0])
    checks[0] = check(RELEASE_PR_REQUIRED_CHECKS[1]!, 'in_progress', null)
    const evaluation = evaluateCheckRuns(checks)
    expect(evaluation.phase).toBe('pending')
    expect(evaluation.missing).toEqual([RELEASE_PR_REQUIRED_CHECKS[0]])
    expect(evaluation.pending).toEqual([RELEASE_PR_REQUIRED_CHECKS[1]])
  })

  it('必需检查失败 ⇒ failed，带名字/状态/结论', () => {
    const checks = passingChecks()
    checks[0] = check(RELEASE_PR_REQUIRED_CHECKS[0]!, 'completed', 'failure')
    const evaluation = evaluateCheckRuns(checks)
    expect(evaluation.phase).toBe('failed')
    expect(evaluation.failed).toEqual([
      {
        name: RELEASE_PR_REQUIRED_CHECKS[0],
        status: 'completed',
        conclusion: 'failure',
      },
    ])
  })

  it('必需检查 completed 但结论不是 success（skipped/neutral）⇒ failed', () => {
    const checks = passingChecks()
    checks[0] = check(RELEASE_PR_REQUIRED_CHECKS[0]!, 'completed', 'skipped')
    const evaluation = evaluateCheckRuns(checks)
    expect(evaluation.phase).toBe('failed')
    expect(evaluation.failed[0]?.conclusion).toBe('skipped')
  })

  it('非必需检查失败也失败（不合并红灯 PR）', () => {
    const evaluation = evaluateCheckRuns([
      ...passingChecks(),
      check('actionlint', 'completed', 'timed_out'),
    ])
    expect(evaluation.phase).toBe('failed')
    expect(evaluation.failed.map((item) => item.name)).toEqual(['actionlint'])
  })
})

describe('waitForReleasePr —— 注入 sleep/clock/取数', () => {
  function fakeClock() {
    let current = 0
    return {
      now: () => current,
      sleep: vi.fn(async (ms: number) => {
        current += ms
      }),
    }
  }

  it('pending → ready：等待必需检查全绿且 mergeable_state=clean，并打心跳日志', async () => {
    const clock = fakeClock()
    const logs: string[] = []
    const pendingChecks = passingChecks()
    pendingChecks[0] = check(RELEASE_PR_REQUIRED_CHECKS[0]!, 'in_progress', null)
    const listCheckRunsForRef = vi
      .fn()
      .mockResolvedValueOnce({ totalCount: pendingChecks.length, checks: pendingChecks })
      .mockResolvedValueOnce({ totalCount: pendingChecks.length, checks: passingChecks() })
    const getPullRequest = vi
      .fn()
      .mockResolvedValueOnce(pr({ mergeableState: 'blocked' }))
      .mockResolvedValueOnce(pr({ mergeableState: 'clean' }))

    const result = await waitForReleasePr({
      prNumber: 12,
      timeoutMs: 60_000,
      getPullRequest,
      listCheckRunsForRef,
      now: clock.now,
      sleep: clock.sleep,
      log: (message) => logs.push(message),
    })

    expect(result.kind).toBe('ready')
    expect(getPullRequest).toHaveBeenCalledTimes(2)
    expect(listCheckRunsForRef).toHaveBeenCalledTimes(2)
    expect(clock.sleep).toHaveBeenCalledTimes(1)
    expect(clock.sleep).toHaveBeenCalledWith(RELEASE_PR_POLL_INTERVAL_DEFAULT_MS)
    expect(logs.join('\n')).toContain('等待 release PR 检查')
    expect(logs.join('\n')).toContain('必需检查全部通过且 mergeable_state=clean')
  })

  it('检查已全绿但 mergeable_state=unknown 时继续等，直到 clean', async () => {
    const clock = fakeClock()
    const getPullRequest = vi
      .fn()
      .mockResolvedValueOnce(pr({ mergeableState: 'unknown' }))
      .mockResolvedValueOnce(pr({ mergeableState: 'clean' }))
    const result = await waitForReleasePr({
      prNumber: 12,
      timeoutMs: 60_000,
      getPullRequest,
      listCheckRunsForRef: vi.fn().mockResolvedValue({ totalCount: 6, checks: passingChecks() }),
      now: clock.now,
      sleep: clock.sleep,
    })
    expect(result.kind).toBe('ready')
    expect(getPullRequest).toHaveBeenCalledTimes(2)
  })

  it('检查失败立即抛错（列出名字与结论），不 sleep', async () => {
    const clock = fakeClock()
    const failed = passingChecks()
    failed[1] = check(RELEASE_PR_REQUIRED_CHECKS[1]!, 'completed', 'failure')
    const sleep = vi.fn(async () => {})
    await expect(
      waitForReleasePr({
        prNumber: 12,
        timeoutMs: 60_000,
        getPullRequest: vi.fn().mockResolvedValue(pr()),
        listCheckRunsForRef: vi.fn().mockResolvedValue({ totalCount: 6, checks: failed }),
        now: clock.now,
        sleep,
      }),
    ).rejects.toThrow(
      `release PR #12 的检查失败，已停止等待：${RELEASE_PR_REQUIRED_CHECKS[1]}（completed/failure）`,
    )
    expect(sleep).not.toHaveBeenCalled()
  })

  it('超时报错（含 RELEASE_PR_WAIT_TIMEOUT_MS 与当前状态），sleep 受剩余时间约束', async () => {
    const clock = fakeClock()
    const pending = passingChecks()
    pending[0] = check(RELEASE_PR_REQUIRED_CHECKS[0]!, 'queued', null)
    const getPullRequest = vi.fn().mockResolvedValue(pr({ mergeableState: 'blocked' }))
    let caught: unknown = null
    try {
      await waitForReleasePr({
        prNumber: 12,
        timeoutMs: 30_000,
        pollIntervalMs: 20_000,
        getPullRequest,
        listCheckRunsForRef: vi.fn().mockResolvedValue({ totalCount: 6, checks: pending }),
        now: clock.now,
        sleep: clock.sleep,
      })
    } catch (reason: unknown) {
      caught = reason
    }

    expect(caught).toBeInstanceOf(Error)
    const message = (caught as Error).message
    expect(message).toContain('超时')
    expect(message).toContain('RELEASE_PR_WAIT_TIMEOUT_MS')
    expect(message).toContain('必需检查 5/6 通过')
    expect(message).toContain('进行中：Lint / Types / Test / Boundaries')
    expect(message).toContain('mergeable_state=blocked')
    // 第一次睡 20s、第二次只睡剩余 10s，不在超时后继续空转/额外请求
    expect(clock.sleep).toHaveBeenNthCalledWith(1, 20_000)
    expect(clock.sleep).toHaveBeenNthCalledWith(2, 10_000)
    expect(getPullRequest).toHaveBeenCalledTimes(2)
  })

  it('已合并的 PR ⇒ 返回 merged（续跑路径）', async () => {
    const listCheckRunsForRef = vi.fn()
    const result = await waitForReleasePr({
      prNumber: 12,
      timeoutMs: 60_000,
      getPullRequest: vi
        .fn()
        .mockResolvedValue(pr({ state: 'closed', merged: true, mergeCommitSha: 'merge-sha' })),
      listCheckRunsForRef,
    })
    expect(result.kind).toBe('merged')
    expect(result.pr.mergeCommitSha).toBe('merge-sha')
    expect(listCheckRunsForRef).not.toHaveBeenCalled()
  })

  it('已关闭未合并 / 冲突 / behind ⇒ 立即失败', async () => {
    await expect(
      waitForReleasePr({
        prNumber: 12,
        timeoutMs: 60_000,
        getPullRequest: vi.fn().mockResolvedValue(pr({ state: 'closed', merged: false })),
        listCheckRunsForRef: vi.fn(),
      }),
    ).rejects.toThrow('已关闭但未合并')

    await expect(
      waitForReleasePr({
        prNumber: 12,
        timeoutMs: 60_000,
        getPullRequest: vi.fn().mockResolvedValue(pr({ mergeableState: 'dirty' })),
        listCheckRunsForRef: vi.fn().mockResolvedValue({ totalCount: 6, checks: passingChecks() }),
      }),
    ).rejects.toThrow('mergeable_state=dirty')

    await expect(
      waitForReleasePr({
        prNumber: 12,
        timeoutMs: 60_000,
        getPullRequest: vi.fn().mockResolvedValue(pr({ mergeableState: 'behind' })),
        listCheckRunsForRef: vi.fn().mockResolvedValue({ totalCount: 6, checks: passingChecks() }),
      }),
    ).rejects.toThrow('mergeable_state=behind')
  })
})

describe('releasePrWaitTimeoutMs —— 环境变量覆盖', () => {
  it('默认 30 分钟、轮询 15s', () => {
    expect(RELEASE_PR_WAIT_TIMEOUT_DEFAULT_MS).toBe(30 * 60_000)
    expect(RELEASE_PR_POLL_INTERVAL_DEFAULT_MS).toBeGreaterThanOrEqual(15_000)
    expect(RELEASE_PR_POLL_INTERVAL_DEFAULT_MS).toBeLessThanOrEqual(20_000)
    expect(releasePrWaitTimeoutMs({})).toBe(RELEASE_PR_WAIT_TIMEOUT_DEFAULT_MS)
  })

  it('合法正整数覆盖；非法/非正/空白回退默认', () => {
    expect(releasePrWaitTimeoutMs({ RELEASE_PR_WAIT_TIMEOUT_MS: '120000' })).toBe(120_000)
    expect(releasePrWaitTimeoutMs({ RELEASE_PR_WAIT_TIMEOUT_MS: ' 5000 ' })).toBe(5000)
    for (const bad of ['0', '-1', 'abc', '   ', 'Infinity']) {
      expect(releasePrWaitTimeoutMs({ RELEASE_PR_WAIT_TIMEOUT_MS: bad })).toBe(
        RELEASE_PR_WAIT_TIMEOUT_DEFAULT_MS,
      )
    }
  })
})
