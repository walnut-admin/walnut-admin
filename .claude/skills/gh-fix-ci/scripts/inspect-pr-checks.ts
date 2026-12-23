#!/usr/bin/env node
/**
 * Inspect failing GitHub PR checks, fetch GitHub Actions logs, and extract a failure snippet.
 *
 * TypeScript port of openai/skills `gh-fix-ci` scripts/inspect_pr_checks.py
 * (commit 49f948faa9258a0c61caceaf225e179651397431, Apache-2.0; see ../LICENSE.txt
 * and ../UPSTREAM.md). Node 24+ only, stdlib only, no external dependencies.
 */
import { spawnSync } from 'node:child_process'
import process from 'node:process'

const FAILURE_CONCLUSIONS = new Set(['failure', 'cancelled', 'timed_out', 'action_required'])
const FAILURE_STATES = new Set(['failure', 'error', 'cancelled', 'timed_out', 'action_required'])
const FAILURE_BUCKETS = new Set(['fail'])
const FAILURE_MARKERS = [
  'error',
  'fail',
  'failed',
  'traceback',
  'exception',
  'assert',
  'panic',
  'fatal',
  'timeout',
  'segmentation fault',
]
const PENDING_LOG_MARKERS = ['still in progress', 'log will be available when it is complete']
const DEFAULT_MAX_LINES = 160
const DEFAULT_CONTEXT_LINES = 30
const MAX_BUFFER = 128 * 1024 * 1024
const PRIMARY_FIELDS = ['name', 'state', 'conclusion', 'detailsUrl', 'startedAt', 'completedAt']
const FALLBACK_FIELDS = ['name', 'state', 'bucket', 'link', 'startedAt', 'completedAt', 'workflow']
const RUN_METADATA_FIELDS = [
  'conclusion',
  'status',
  'workflowName',
  'name',
  'event',
  'headBranch',
  'headSha',
  'url',
]

type JsonObject = Record<string, unknown>

interface GhResult {
  returncode: number
  stdout: string
  stderr: string
}

interface GhRawResult {
  returncode: number
  stdout: Buffer
  stderr: string
}

interface Options {
  repo: string
  pr?: string
  maxLines: number
  context: number
  json: boolean
}

type Cli = { help: true } | ({ help: false } & Options)

const USAGE = `Inspect failing GitHub PR checks, fetch GitHub Actions logs, and extract a failure snippet.

Usage:
  node inspect-pr-checks.ts [--repo .] [--pr <number-or-url>] [--max-lines 160] [--context 30] [--json]

Options:
  --repo <path>       Path inside the target Git repository (default: .)
  --pr <value>        PR number or URL (default: current branch PR)
  --max-lines <n>     Maximum log lines to keep (default: 160)
  --context <n>       Lines of context around the last failure marker (default: 30)
  --json              Emit machine-readable JSON instead of text
  -h, --help          Show this help

Exits 0 when no failing checks are detected, 1 when failures remain or the lookup fails.`

function runGh(args: string[], cwd: string): GhResult {
  const result = spawnSync('gh', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error) {
    return { returncode: 1, stdout: '', stderr: result.error.message }
  }
  return {
    returncode: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

function runGhRaw(args: string[], cwd: string): GhRawResult {
  const result = spawnSync('gh', args, {
    cwd,
    maxBuffer: MAX_BUFFER,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error) {
    return { returncode: 1, stdout: Buffer.alloc(0), stderr: result.error.message }
  }
  return {
    returncode: result.status ?? 1,
    stdout: result.stdout ?? Buffer.alloc(0),
    stderr: result.stderr?.toString() ?? '',
  }
}

function fail(message: string): void {
  console.error(message)
}

function parseCli(argv: string[]): Cli {
  const options: Options = {
    repo: '.',
    maxLines: DEFAULT_MAX_LINES,
    context: DEFAULT_CONTEXT_LINES,
    json: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '-h' || arg === '--help') return { help: true }
    const [flag, inlineValue] = arg?.startsWith('--') ? arg.split(/=(.*)/s, 2) : [arg, undefined]
    const takeValue = (): string => {
      if (inlineValue !== undefined) return inlineValue
      const next = argv[index + 1]
      if (next === undefined) throw new Error(`missing value for ${flag}`)
      index += 1
      return next
    }

    switch (flag) {
      case '--repo':
        options.repo = takeValue()
        break
      case '--pr':
        options.pr = takeValue()
        break
      case '--max-lines': {
        const parsed = Number.parseInt(takeValue(), 10)
        if (!Number.isFinite(parsed)) throw new Error('--max-lines must be an integer')
        options.maxLines = Math.max(1, parsed)
        break
      }
      case '--context': {
        const parsed = Number.parseInt(takeValue(), 10)
        if (!Number.isFinite(parsed)) throw new Error('--context must be an integer')
        options.context = Math.max(1, parsed)
        break
      }
      case '--json':
        options.json = true
        break
      default:
        throw new Error(`unknown argument: ${arg}`)
    }
  }

  return { help: false, ...options }
}

function findGitRoot(start: string): string | null {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: start,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error || result.status !== 0) return null
  const root = result.stdout.trim()
  return root || null
}

function ensureGhAvailable(repoRoot: string): boolean {
  const result = runGh(['auth', 'status'], repoRoot)
  if (result.returncode === 0) return true
  const message = (result.stderr || result.stdout || '').trim()
  fail(message || 'Error: gh not authenticated, or gh is not installed.')
  return false
}

function resolvePr(prValue: string | undefined, repoRoot: string): string | null {
  if (prValue) return prValue
  const result = runGh(['pr', 'view', '--json', 'number'], repoRoot)
  if (result.returncode !== 0) {
    const message = (result.stderr || result.stdout || '').trim()
    fail(message || 'Error: unable to resolve PR.')
    return null
  }
  try {
    const data = JSON.parse(result.stdout || '{}') as JsonObject
    const number = data.number
    if (!number) {
      fail('Error: no PR number found.')
      return null
    }
    return String(number)
  } catch {
    fail('Error: unable to parse PR JSON.')
    return null
  }
}

function parseAvailableFields(message: string): string[] {
  if (!message.includes('Available fields:')) return []
  const fields: string[] = []
  let collecting = false
  for (const line of message.split(/\r?\n/)) {
    if (line.includes('Available fields:')) {
      collecting = true
      continue
    }
    if (!collecting) continue
    const field = line.trim()
    if (!field) continue
    fields.push(field)
  }
  return fields
}

function fetchChecks(prValue: string, repoRoot: string): JsonObject[] | null {
  let result = runGh(['pr', 'checks', prValue, '--json', PRIMARY_FIELDS.join(',')], repoRoot)
  if (result.returncode !== 0) {
    const message = [result.stderr, result.stdout].filter(Boolean).join('\n').trim()
    const availableFields = parseAvailableFields(message)
    if (!availableFields.length) {
      fail(message || 'Error: gh pr checks failed.')
      return null
    }
    const selectedFields = FALLBACK_FIELDS.filter((field) => availableFields.includes(field))
    if (!selectedFields.length) {
      fail('Error: no usable fields available for gh pr checks.')
      return null
    }
    result = runGh(['pr', 'checks', prValue, '--json', selectedFields.join(',')], repoRoot)
    if (result.returncode !== 0) {
      const retryMessage = (result.stderr || result.stdout || '').trim()
      fail(retryMessage || 'Error: gh pr checks failed.')
      return null
    }
  }

  let data: unknown
  try {
    data = JSON.parse(result.stdout || '[]')
  } catch {
    fail('Error: unable to parse checks JSON.')
    return null
  }
  if (!Array.isArray(data)) {
    fail('Error: unexpected checks JSON shape.')
    return null
  }
  return data as JsonObject[]
}

function normalizeField(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value).trim().toLowerCase()
}

function isFailing(check: JsonObject): boolean {
  if (FAILURE_CONCLUSIONS.has(normalizeField(check.conclusion))) return true
  if (FAILURE_STATES.has(normalizeField(check.state ?? check.status))) return true
  return FAILURE_BUCKETS.has(normalizeField(check.bucket))
}

function extractRunId(url: string): string | null {
  if (!url) return null
  for (const pattern of [/\/actions\/runs\/(\d+)/, /\/runs\/(\d+)/]) {
    const match = pattern.exec(url)
    if (match?.[1]) return match[1]
  }
  return null
}

function extractJobId(url: string): string | null {
  if (!url) return null
  const withRun = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(url)
  if (withRun?.[1]) return withRun[1]
  const bareJob = /\/job\/(\d+)/.exec(url)
  return bareJob?.[1] ?? null
}

function fetchRunMetadata(runId: string, repoRoot: string): JsonObject | null {
  const result = runGh(['run', 'view', runId, '--json', RUN_METADATA_FIELDS.join(',')], repoRoot)
  if (result.returncode !== 0) return null
  try {
    const data: unknown = JSON.parse(result.stdout || '{}')
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null
    return data as JsonObject
  } catch {
    return null
  }
}

function fetchRunLog(runId: string, repoRoot: string): [string, string] {
  const result = runGh(['run', 'view', runId, '--log'], repoRoot)
  if (result.returncode !== 0) {
    return ['', (result.stderr || result.stdout || '').trim() || 'gh run view failed']
  }
  return [result.stdout, '']
}

function fetchRepoSlug(repoRoot: string): string | null {
  const result = runGh(['repo', 'view', '--json', 'nameWithOwner'], repoRoot)
  if (result.returncode !== 0) return null
  try {
    const data = JSON.parse(result.stdout || '{}') as JsonObject
    return data.nameWithOwner ? String(data.nameWithOwner) : null
  } catch {
    return null
  }
}

function isZipPayload(payload: Buffer): boolean {
  return payload.length >= 2 && payload[0] === 0x50 && payload[1] === 0x4b
}

function fetchJobLog(jobId: string, repoRoot: string): [string, string] {
  const repoSlug = fetchRepoSlug(repoRoot)
  if (!repoSlug) return ['', 'Error: unable to resolve repository name for job logs.']
  const endpoint = `/repos/${repoSlug}/actions/jobs/${jobId}/logs`
  const result = runGhRaw(['api', endpoint], repoRoot)
  if (result.returncode !== 0) {
    const message = (result.stderr || result.stdout.toString()).trim()
    return ['', message || 'gh api job logs failed']
  }
  if (isZipPayload(result.stdout)) return ['', 'Job logs returned a zip archive; unable to parse.']
  return [result.stdout.toString(), '']
}

function isLogPendingMessage(message: string): boolean {
  const lowered = message.toLowerCase()
  return PENDING_LOG_MARKERS.some((marker) => lowered.includes(marker))
}

function fetchCheckLog(
  runId: string,
  jobId: string | null,
  repoRoot: string,
): [string, string, 'ok' | 'pending' | 'error'] {
  const [logText, logError] = fetchRunLog(runId, repoRoot)
  if (!logError) return [logText, '', 'ok']

  if (isLogPendingMessage(logError) && jobId) {
    const [jobLog, jobError] = fetchJobLog(jobId, repoRoot)
    if (jobLog) return [jobLog, '', 'ok']
    if (jobError && isLogPendingMessage(jobError)) return ['', jobError, 'pending']
    if (jobError) return ['', jobError, 'error']
    return ['', logError, 'pending']
  }

  if (isLogPendingMessage(logError)) return ['', logError, 'pending']
  return ['', logError, 'error']
}

function findFailureIndex(lines: string[]): number | null {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const lowered = lines[index]?.toLowerCase() ?? ''
    if (FAILURE_MARKERS.some((marker) => lowered.includes(marker))) return index
  }
  return null
}

function tailLines(text: string, maxLines: number): string {
  if (maxLines <= 0) return ''
  return text.split(/\r?\n/).slice(-maxLines).join('\n')
}

function extractFailureSnippet(logText: string, maxLines: number, context: number): string {
  const lines = logText.split(/\r?\n/)
  if (!lines.length) return ''
  const markerIndex = findFailureIndex(lines)
  if (markerIndex === null) return lines.slice(-maxLines).join('\n')

  const start = Math.max(0, markerIndex - context)
  const end = Math.min(lines.length, markerIndex + context)
  let window = lines.slice(start, end)
  if (window.length > maxLines) window = window.slice(-maxLines)
  return window.join('\n')
}

function analyzeCheck(check: JsonObject, repoRoot: string, maxLines: number, context: number) {
  const url = String(check.detailsUrl ?? check.link ?? '')
  const runId = extractRunId(url)
  const jobId = extractJobId(url)
  const base: JsonObject = {
    name: check.name ?? '',
    detailsUrl: url,
    runId,
    jobId,
  }

  if (runId === null) {
    base.status = 'external'
    base.note = 'No GitHub Actions run id detected in detailsUrl.'
    return base
  }

  const metadata = fetchRunMetadata(runId, repoRoot)
  const [logText, logError, logStatus] = fetchCheckLog(runId, jobId, repoRoot)

  if (logStatus === 'pending') {
    base.status = 'log_pending'
    base.note = logError || 'Logs are not available yet.'
    if (metadata) base.run = metadata
    return base
  }

  if (logError) {
    base.status = 'log_unavailable'
    base.error = logError
    if (metadata) base.run = metadata
    return base
  }

  base.status = 'ok'
  base.run = metadata ?? {}
  base.logSnippet = extractFailureSnippet(logText, maxLines, context)
  base.logTail = tailLines(logText, maxLines)
  return base
}

function indentBlock(text: string, prefix = '  '): string {
  return text
    .split(/\r?\n/)
    .map((line) => `${prefix}${line}`)
    .join('\n')
}

function renderResults(prNumber: string, results: JsonObject[]): void {
  console.log(`PR #${prNumber}: ${results.length} failing checks analyzed.`)
  for (const result of results) {
    console.log('-'.repeat(60))
    console.log(`Check: ${String(result.name ?? '')}`)
    if (result.detailsUrl) console.log(`Details: ${String(result.detailsUrl)}`)
    if (result.runId) console.log(`Run ID: ${String(result.runId)}`)
    if (result.jobId) console.log(`Job ID: ${String(result.jobId)}`)
    console.log(`Status: ${String(result.status ?? 'unknown')}`)

    const runMeta = (result.run ?? {}) as JsonObject
    if (Object.keys(runMeta).length > 0) {
      const branch = String(runMeta.headBranch ?? '')
      const sha = String(runMeta.headSha ?? '').slice(0, 12)
      const workflow = String(runMeta.workflowName ?? runMeta.name ?? '')
      const conclusion = String(runMeta.conclusion ?? runMeta.status ?? '')
      console.log(`Workflow: ${workflow} (${conclusion})`)
      if (branch || sha) console.log(`Branch/SHA: ${branch} ${sha}`)
      if (runMeta.url) console.log(`Run URL: ${String(runMeta.url)}`)
    }

    if (result.note) console.log(`Note: ${String(result.note)}`)
    if (result.error) {
      console.log(`Error fetching logs: ${String(result.error)}`)
      continue
    }

    const snippet = String(result.logSnippet ?? '')
    if (snippet) {
      console.log('Failure snippet:')
      console.log(indentBlock(snippet))
    } else {
      console.log('No snippet available.')
    }
  }
  console.log('-'.repeat(60))
}

function main(): number {
  let cli: Cli
  try {
    cli = parseCli(process.argv.slice(2))
  } catch (error) {
    fail(`Error: ${error instanceof Error ? error.message : String(error)}`)
    console.error(`\n${USAGE}`)
    return 1
  }
  if (cli.help) {
    console.log(USAGE)
    return 0
  }

  const repoRoot = findGitRoot(cli.repo)
  if (repoRoot === null) {
    fail('Error: not inside a Git repository.')
    return 1
  }
  if (!ensureGhAvailable(repoRoot)) return 1

  const prValue = resolvePr(cli.pr, repoRoot)
  if (prValue === null) return 1

  const checks = fetchChecks(prValue, repoRoot)
  if (checks === null) return 1

  const failing = checks.filter(isFailing)
  if (!failing.length) {
    console.log(`PR #${prValue}: no failing checks detected.`)
    return 0
  }

  const results = failing.map((check) => analyzeCheck(check, repoRoot, cli.maxLines, cli.context))

  if (cli.json) {
    console.log(JSON.stringify({ pr: prValue, results }, null, 2))
  } else {
    renderResults(prValue, results)
  }
  return 1
}

process.exitCode = main()
