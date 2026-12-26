/**
 * Node 版本锁步：本地基线（`.nvmrc`）、生产镜像（`apps/server/Dockerfile` 的 node FROM）与
 * 所有 workflow 的 `actions/setup-node` `node-version` 必须是同一个完整版本。
 *
 * 背景：renovate 曾只把 workflow 的 node-version 一次升到 26.15.1，而 `.nvmrc`、Dockerfile
 * 与 engines 仍停在 24.24.0 —— CI 在 Node 26 上绿、线上却跑 Node 24，运行时差异只会在生产暴露。
 * 三处声明各自手写、没有共同真源，所以这里用机械断言盯住它们，防止未来再次单边漂移。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

import { REPO_ROOT } from '../../lib/repo-root.ts'

const WORKFLOW_DIR = '.github/workflows'
const SEMVER = /^\d+\.\d+\.\d+$/

interface DockerNodeFrom {
  /** Dockerfile 中的 1-based 行号 */
  line: number
  tag: string
  version: string
}

interface SetupNodeUse {
  file: string
  /** `jobs.<id>.steps[<index>]` 的定位，失败时能直接回到那一步 */
  where: string
  nodeVersion: unknown
}

function read(rel: string): string {
  return readFileSync(join(REPO_ROOT, rel), 'utf8')
}

function nvmrcVersion(): string {
  const version = read('.nvmrc').trim().replace(/^v/, '')
  expect(version, '.nvmrc 应当只写一个完整的 x.y.z 版本').toMatch(SEMVER)
  return version
}

/** 取出 Dockerfile 中所有 `FROM node:<tag>` 的版本（去掉 `-bookworm-slim` 这类变体后缀）。 */
function dockerNodeVersions(): DockerNodeFrom[] {
  const found: DockerNodeFrom[] = []
  read('apps/server/Dockerfile')
    .split(/\r?\n/)
    .forEach((raw, index) => {
      const line = raw.trim()
      if (!/^FROM\s/i.test(line)) return
      // FROM [--platform=...] node:<tag> [AS <name>]；@digest 不属于版本的一部分。
      const tag = /^FROM\s+(?:--\S+\s+)*node:([^\s@]+)/i.exec(line)?.[1]
      if (tag === undefined) return
      const version = /^(\d+\.\d+\.\d+)(?:[-+._].*)?$/.exec(tag)?.[1] ?? tag
      found.push({ line: index + 1, tag, version })
    })
  return found
}

/** 遍历全部 workflow，收集每个 `actions/setup-node` 步骤的 `with.node-version`。 */
function setupNodeUses(): SetupNodeUse[] {
  const files = readdirSync(join(REPO_ROOT, WORKFLOW_DIR))
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .sort()
  const uses: SetupNodeUse[] = []
  for (const file of files) {
    const doc: unknown = parseYaml(read(`${WORKFLOW_DIR}/${file}`))
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) continue
    const jobs = (doc as { jobs?: unknown }).jobs
    if (jobs === null || typeof jobs !== 'object' || Array.isArray(jobs)) continue
    for (const [jobId, job] of Object.entries(jobs as Record<string, unknown>)) {
      if (job === null || typeof job !== 'object' || Array.isArray(job)) continue
      const steps = (job as { steps?: unknown }).steps
      if (!Array.isArray(steps)) continue
      steps.forEach((step: unknown, index: number) => {
        if (step === null || typeof step !== 'object' || Array.isArray(step)) return
        const record = step as { uses?: unknown; with?: unknown }
        if (typeof record.uses !== 'string') return
        if (!record.uses.toLowerCase().startsWith('actions/setup-node@')) return
        const inputs =
          record.with !== null && typeof record.with === 'object' && !Array.isArray(record.with)
            ? (record.with as Record<string, unknown>)
            : {}
        uses.push({
          file,
          where: `${file} · jobs.${jobId}.steps[${index}]`,
          nodeVersion: inputs['node-version'],
        })
      })
    }
  }
  return uses
}

describe('node 版本三方锁步', () => {
  it('.nvmrc 写的是完整 x.y.z 版本（其余两处都要逐字等于它）', () => {
    expect(nvmrcVersion()).toMatch(SEMVER)
  })

  it('apps/server/Dockerfile 的所有 node FROM 等于 .nvmrc', () => {
    const expected = nvmrcVersion()
    const froms = dockerNodeVersions()
    expect(froms.length, 'Dockerfile 里应当至少有一个 FROM node:<version>').toBeGreaterThan(0)
    for (const from of froms) {
      expect(from.version, `Dockerfile:${from.line} FROM node:${from.tag}`).toBe(expected)
    }
  })

  it('所有 workflow 的 setup-node 都显式钉 node-version，且等于 .nvmrc', () => {
    const expected = nvmrcVersion()
    const uses = setupNodeUses()
    expect(uses.length, 'workflow 里应当至少有一个 actions/setup-node 步骤').toBeGreaterThan(0)
    for (const use of uses) {
      expect(use.nodeVersion, `${use.where} 缺少 actions/setup-node 的 with.node-version`).toBe(
        expected,
      )
    }
  })
})
