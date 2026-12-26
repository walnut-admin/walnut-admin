/* eslint-disable no-template-curly-in-string -- 桩脚本里的 ${…} 是 bash 变量展开，不是 JS 模板 */
/**
 * deploy.yml / docker-compose.yml 的韧性回归：
 * 1) nginx 同步失败回滚：真跑 workflow 带标记的 shell 段（假 docker/curl 桩），钉住备份按来源
 *    分目录、回滚只恢复对应位置、不混入 conf.d、根文件缺失/备份缺失都安全处理。
 * 2) 首装顺序：nginx→backend 只能 service_started（空库迁移/seed 前 backend 不可能 healthy），
 *    同时钉住 seed 后的健康等待与分批 force-recreate 语义。
 * 3) I-08/I-09：发布资产与 registry digest 前置校验、seed 上传前清理、部署后 fail-closed 复核。
 * 4) I-10：post-verify 注解只在本步 outcome=failure 时读 /tmp/post-verify.log。
 * 无真实 Docker/gh：第 2/3 条是 YAML 断言 + 桩脚本行为测试；第 1 条有 bash 才真跑。
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { findBash } from '../check-workflow-shell.ts'

interface WorkflowStep {
  name?: string
  id?: string
  if?: string
  uses?: string
  env?: Record<string, string>
  run?: string
  with?: { script?: string }
}

interface WorkflowDoc {
  jobs: { deploy: { steps: WorkflowStep[] } }
}

const DEPLOY_SOURCE = readFileSync(join(REPO_ROOT, '.github/workflows/deploy.yml'), 'utf8')
const COMPOSE_SOURCE = readFileSync(join(REPO_ROOT, 'deploy/docker-compose.yml'), 'utf8')
const deployDoc = parse(DEPLOY_SOURCE) as WorkflowDoc
const deploySteps = deployDoc.jobs.deploy.steps

function stepScript(name: string): string {
  const found = deploySteps.find((item) => item.name === name)
  if (found === undefined) throw new Error(`deploy.yml 里没有步骤「${name}」`)
  return found.run ?? found.with?.script ?? ''
}

function stepByName(name: string): WorkflowStep {
  const found = deploySteps.find((item) => item.name === name)
  if (found === undefined) throw new Error(`deploy.yml 里没有步骤「${name}」`)
  return found
}

function stepIndex(name: string): number {
  const index = deploySteps.findIndex((item) => item.name === name)
  if (index < 0) throw new Error(`deploy.yml 里没有步骤「${name}」`)
  return index
}

/** GitHub Actions 表达式字面量（普通字符串里的 `${{ }}` 会触发 no-template-curly-in-string） */
function ghExpr(expression: string): string {
  return `\${{ ${expression} }}`
}

const DEPLOY_ON_SERVER = stepScript('Deploy on server')

/** 从真实 workflow 脚本文本中抽取待测段（带 begin/end 标记，改 workflow 时不会测到旧的副本） */
function nginxConfigSyncBlock(): string {
  const match = DEPLOY_ON_SERVER.match(
    /# >>> nginx-config-sync:begin >>>\n([\s\S]*?)\n[ \t]*# <<< nginx-config-sync:end <<</,
  )
  if (match?.[1] === undefined) {
    throw new Error('deploy.yml 的 Deploy on server 里找不到 nginx-config-sync 标记段')
  }
  return match[1]
}

const NGINX_BLOCK = nginxConfigSyncBlock()

const BASH = findBash()

interface SandboxOptions {
  /** 旧 frontend-server.conf 不存在（模拟没有根文件的历史状态） */
  omitOldRoot?: boolean
  /** 传给被测 shell 的桩开关 */
  env?: Record<string, string>
}

interface SandboxResult {
  dir: string
  status: number | null
  stdout: string
  stderr: string
  dockerCalls: string[]
}

function readIfExists(dir: string, relative: string): string | null {
  const target = join(dir, relative)
  return existsSync(target) ? readFileSync(target, 'utf8') : null
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    const target = join(root, relative)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content, 'utf8')
  }
}

function runNginxBlockInSandbox(
  options: SandboxOptions,
  verify: (result: SandboxResult) => void,
): void {
  const dir = mkdtempSync(join(tmpdir(), 'walnut-nginx-rollback-'))
  try {
    const oldFiles: Record<string, string> = {
      'nginx/conf.d/api.conf': 'old api\n',
      'nginx/conf.d/legacy.conf': 'old legacy\n',
      'deploy-files/nginx/conf.d/api.conf': 'new api\n',
      'deploy-files/nginx/conf.d/extra.conf': 'new extra\n',
      'deploy-files/nginx/frontend-server.conf': 'new root\n',
    }
    if (options.omitOldRoot !== true) oldFiles['nginx/frontend-server.conf'] = 'old root\n'
    writeFiles(dir, oldFiles)

    // 桩：docker 只认被测段里的三条调用（nginx -t / nginx -s reload）；curl 的返回值由
    // "当前根文件是否还是 new"决定（回滚后旧根文件/无根文件 → 200，回滚前 → 502/503）。
    const wrapper = [
      'set -e',
      'docker() {',
      '  printf \'docker %s\\n\' "$*" >> docker-calls.log',
      '  case "$*" in',
      '    "compose exec -T nginx nginx -t") [ "${FAKE_NGINX_T_OK:-1}" = "1" ] ;;',
      '    "compose exec -T nginx nginx -s reload") return 0 ;;',
      '    *) echo "unexpected docker invocation: $*" >&2; return 97 ;;',
      '  esac',
      '}',
      'curl() {',
      '  if [ -f nginx/frontend-server.conf ] && grep -q "new" nginx/frontend-server.conf; then',
      '    if [ "${FAKE_DROP_SNAPSHOT:-0}" = "1" ]; then rm -f nginx-backup/*/.snapshot; fi',
      '    printf "%s" "${FAKE_NEW_CODE:-502}"',
      '  else',
      '    printf "%s" "${FAKE_ROLLBACK_CODE:-200}"',
      '  fi',
      '}',
      'sleep() { :; }',
      NGINX_BLOCK,
      '',
    ].join('\n')
    writeFileSync(join(dir, 'run-nginx-sync.sh'), wrapper, 'utf8')

    const spawned = spawnSync(BASH ?? 'bash', [join(dir, 'run-nginx-sync.sh')], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, FAKE_NGINX_T_OK: '1', FAKE_ROLLBACK_CODE: '200', ...options.env },
    })
    const dockerCalls = readIfExists(dir, 'docker-calls.log')?.trim().split(/\r?\n/) ?? []
    verify({
      dir,
      status: spawned.status,
      stdout: spawned.stdout ?? '',
      stderr: spawned.stderr ?? '',
      dockerCalls,
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function expectRunOk(result: SandboxResult): void {
  if (result.status !== 0) {
    throw new Error(
      `nginx 同步段非零退出（status=${String(result.status)}）\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    )
  }
}

function expectOldConfigRestored(result: SandboxResult): void {
  expect(readIfExists(result.dir, 'nginx/conf.d/api.conf')).toBe('old api\n')
  // 备份是整份 conf.d 快照：新配置没有的旧文件也要回来（不是只覆盖同名文件）
  expect(readIfExists(result.dir, 'nginx/conf.d/legacy.conf')).toBe('old legacy\n')
  // 新配置多出来的文件必须被清掉（准确回到同步前，而不是新旧叠加）
  expect(readIfExists(result.dir, 'nginx/conf.d/extra.conf')).toBeNull()
  // 根文件恢复到根位置；备份根目录下的同名文件绝不能被复制进 conf.d
  expect(readIfExists(result.dir, 'nginx/frontend-server.conf')).toBe('old root\n')
  expect(readIfExists(result.dir, 'nginx/conf.d/frontend-server.conf')).toBeNull()
  expect(readdirSync(join(result.dir, 'nginx/conf.d')).sort()).toEqual(['api.conf', 'legacy.conf'])
}

function expectBackupKept(result: SandboxResult): void {
  const backups = readdirSync(join(result.dir, 'nginx-backup'))
  expect(backups).toHaveLength(1)
  const backup = `nginx-backup/${backups[0]}`
  expect(readIfExists(result.dir, `${backup}/conf.d/api.conf`)).toBe('old api\n')
  expect(readIfExists(result.dir, `${backup}/conf.d/legacy.conf`)).toBe('old legacy\n')
  expect(readIfExists(result.dir, `${backup}/conf.d/extra.conf`)).toBeNull()
  expect(readIfExists(result.dir, `${backup}/conf.d/frontend-server.conf`)).toBeNull()
  expect(readIfExists(result.dir, `${backup}/frontend-server.conf`)).toBe('old root\n')
  expect(readIfExists(result.dir, `${backup}/.snapshot`)).toBe(
    'conf.d=present\nfrontend-server.conf=present\n',
  )
}

describe('deploy.yml：nginx 配置同步失败回滚（真跑带标记的 workflow shell 段）', () => {
  it.runIf(BASH !== null)(
    'nginx -t 失败：恢复整份旧 conf.d 与根 frontend-server.conf，不混入 conf.d',
    () => {
      runNginxBlockInSandbox({ env: { FAKE_NGINX_T_OK: '0' } }, (result) => {
        expectRunOk(result)
        expectOldConfigRestored(result)
        expectBackupKept(result)
        expect(result.stdout).toContain('WARN 新配置未通过 nginx -t，回滚配置')
        expect(result.stdout).toContain('已从备份回滚 nginx 配置')
        expect(result.stdout).toContain('回滚后探测：200')
        // nginx -t 失败时没有首次 reload，只有回滚后的 reload
        expect(result.dockerCalls.filter((call) => call.endsWith('nginx -s reload'))).toHaveLength(
          1,
        )
      })
    },
  )

  it.runIf(BASH !== null)('探测返回 5xx：从备份回滚并保留 WARN 与回滚后探测输出', () => {
    runNginxBlockInSandbox({ env: { FAKE_NEW_CODE: '503' } }, (result) => {
      expectRunOk(result)
      expectOldConfigRestored(result)
      expectBackupKept(result)
      expect(result.stdout).toContain('WARN 入口 nginx 探测返回 503，回滚配置')
      expect(result.stdout).toContain('已从备份回滚 nginx 配置')
      expect(result.stdout).toContain('回滚后探测：200')
      // 先 reload 新配置再探测失败，回滚后再 reload
      expect(result.dockerCalls.filter((call) => call.endsWith('nginx -s reload'))).toHaveLength(2)
    })
  })

  it.runIf(BASH !== null)('旧根文件本来不存在：回滚删除本次新增的根文件，conf.d 仍准确恢复', () => {
    runNginxBlockInSandbox({ omitOldRoot: true, env: { FAKE_NEW_CODE: '502' } }, (result) => {
      expectRunOk(result)
      expect(readIfExists(result.dir, 'nginx/conf.d/api.conf')).toBe('old api\n')
      expect(readIfExists(result.dir, 'nginx/conf.d/legacy.conf')).toBe('old legacy\n')
      expect(readIfExists(result.dir, 'nginx/conf.d/extra.conf')).toBeNull()
      expect(readIfExists(result.dir, 'nginx/frontend-server.conf')).toBeNull()
      expect(readIfExists(result.dir, 'nginx/conf.d/frontend-server.conf')).toBeNull()
      const backups = readdirSync(join(result.dir, 'nginx-backup'))
      expect(backups).toHaveLength(1)
      const backup = `nginx-backup/${backups[0]}`
      expect(readIfExists(result.dir, `${backup}/frontend-server.conf`)).toBeNull()
      expect(readIfExists(result.dir, `${backup}/.snapshot`)).toBe(
        'conf.d=present\nfrontend-server.conf=absent\n',
      )
      expect(result.stdout).toContain('已从备份回滚 nginx 配置')
    })
  })

  it.runIf(BASH !== null)(
    '备份缺失（.snapshot 不在）：告警跳过回滚，不误删也不覆盖当前配置',
    () => {
      runNginxBlockInSandbox(
        { env: { FAKE_DROP_SNAPSHOT: '1', FAKE_NEW_CODE: '502' } },
        (result) => {
          expectRunOk(result)
          // 不能把"缺备份"当成"旧文件不存在"而删掉当前根文件，也不能清空当前 conf.d
          expect(readIfExists(result.dir, 'nginx/frontend-server.conf')).toBe('new root\n')
          expect(readIfExists(result.dir, 'nginx/conf.d/api.conf')).toBe('new api\n')
          expect(readIfExists(result.dir, 'nginx/conf.d/extra.conf')).toBe('new extra\n')
          expect(readIfExists(result.dir, 'nginx/conf.d/frontend-server.conf')).toBeNull()
          expect(result.stdout).toContain('WARN nginx 备份不完整或缺失')
          expect(result.stdout).toContain('跳过文件回滚，保留当前配置')
        },
      )
    },
  )
})

describe('首装启动顺序：首条 up 不在迁移前等 backend healthy，seed 后仍等健康', () => {
  const compose = parse(COMPOSE_SOURCE) as {
    services: Record<
      string,
      {
        depends_on?: Record<string, { condition?: string }>
        healthcheck?: unknown
      }
    >
  }

  it('compose：nginx 只等 backend 容器启动（service_started），backend 仍等数据层 healthy 且自带 healthcheck', () => {
    const nginxDeps = compose.services.nginx?.depends_on ?? {}
    expect(Object.keys(nginxDeps).sort()).toEqual(['backend', 'frontend'])
    expect(nginxDeps.frontend?.condition).toBe('service_started')
    // 空库首装时 backend 在 migration/seed 前不可能 healthy：这里若写 service_healthy，
    // 首条 `up -d --remove-orphans` 会一直等它，流程走不到后面的迁移/seed。
    expect(nginxDeps.backend?.condition).toBe('service_started')
    expect(nginxDeps.backend?.condition).not.toBe('service_healthy')
    // 数据层依赖不能被顺手放宽
    for (const dependency of ['postgres', 'redis']) {
      expect(compose.services.backend?.depends_on?.[dependency]?.condition).toBe('service_healthy')
    }
    expect(compose.services.backend?.healthcheck).toBeDefined()
  })

  it('deploy on server：首条 up 不带 --wait / --no-deps，且分批重建与迁移顺序保持不变', () => {
    // 精确到整行：首条 up 必须仍是"启动全部服务、不等健康"，不能悄悄带 --wait
    expect(DEPLOY_ON_SERVER).toMatch(/^docker compose up -d --remove-orphans$/m)
    const firstUp = DEPLOY_ON_SERVER.indexOf('docker compose up -d --remove-orphans')
    const recreateBackend = DEPLOY_ON_SERVER.indexOf(
      'docker compose up -d --no-deps --force-recreate backend worker',
    )
    const boundedWait = DEPLOY_ON_SERVER.indexOf('WARN backend 重建后 120s 内未 healthy')
    const recreateFrontend = DEPLOY_ON_SERVER.indexOf(
      'docker compose up -d --no-deps --force-recreate frontend nginx',
    )
    const migration = DEPLOY_ON_SERVER.indexOf('--- phase: 数据库结构迁移（migration:run）')

    expect(firstUp).toBeGreaterThan(-1)
    expect(recreateBackend).toBeGreaterThan(firstUp)
    expect(boundedWait).toBeGreaterThan(recreateBackend)
    expect(recreateFrontend).toBeGreaterThan(boundedWait)
    expect(migration).toBeGreaterThan(recreateFrontend)
    // 首条 up 本身不能带 --wait（--wait 会把空库首装卡死在迁移前）
    const firstUpLine = DEPLOY_ON_SERVER.split(/\r?\n/).find((line) =>
      line.startsWith('docker compose up -d --remove-orphans'),
    )
    expect(firstUpLine).toBe('docker compose up -d --remove-orphans')
    expect(firstUpLine).not.toContain('--wait')
    expect(firstUpLine).not.toContain('--no-deps')
  })

  it('wait for health after seeding：--wait + 显式 inspect 轮询兜底，超时 exit 1（不依赖 compose 版本/nginx 依赖）', () => {
    const waitScript = stepScript('Wait for health after seeding')
    expect(waitScript).toContain('docker compose up -d --wait --wait-timeout 180 --remove-orphans')
    // compose >= 2.17 的 --wait 已等到 healthy；老版本 fallback 不带 --wait，由下面的显式轮询补上
    expect(waitScript).toMatch(/^\s*docker compose up -d --remove-orphans$/m)

    const waitCommand = waitScript.indexOf(
      'docker compose up -d --wait --wait-timeout 180 --remove-orphans',
    )
    const poll = waitScript.indexOf(
      'until [ "$(docker inspect -f \'{{.State.Health.Status}}\' walnut-backend 2>/dev/null || true)" = "healthy" ]; do',
    )
    const afterHealthPrint = waitScript.indexOf('echo "=== 健康检查后 ==="')
    expect(waitCommand).toBeGreaterThan(-1)
    expect(poll).toBeGreaterThan(waitCommand)
    expect(afterHealthPrint).toBeGreaterThan(poll)
    expect(waitScript).toContain('health_wait=$((health_wait + 1))')
    expect(waitScript).toMatch(/if \[ "\$health_wait" -ge 180 \]; then[\s\S]*?exit 1/)
    expect(waitScript).toContain('seed 后等待 backend healthy 超时')

    // 健康等待必须排在 seed 之后、登录 readiness 与 post-verify 之前
    const seed = stepIndex('Seed reference data on server')
    const health = stepIndex('Wait for health after seeding')
    const readiness = stepIndex('Verify login readiness on server')
    const postVerify = stepIndex('Post-deploy verification')
    expect(seed).toBeLessThan(health)
    expect(health).toBeLessThan(readiness)
    expect(readiness).toBeLessThan(postVerify)
  })
})

const DIGEST_NGINX = `sha256:${'a'.repeat(64)}`
const DIGEST_BACKEND = `sha256:${'b'.repeat(64)}`
const DIGEST_FRONTEND = `sha256:${'c'.repeat(64)}`
const PASS_DIGESTS = {
  nginx: DIGEST_NGINX,
  backend: DIGEST_BACKEND,
  frontend: DIGEST_FRONTEND,
} as const

interface ScriptRunResult {
  status: number | null
  stdout: string
  stderr: string
  dockerCalls: string[]
}

function runBashScript(wrapper: string, env: Record<string, string>): ScriptRunResult {
  const dir = mkdtempSync(join(tmpdir(), 'walnut-deploy-script-'))
  try {
    writeFileSync(join(dir, 'run.sh'), wrapper, 'utf8')
    const spawned = spawnSync(BASH ?? 'bash', [join(dir, 'run.sh')], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, ...env },
    })
    return {
      status: spawned.status,
      stdout: spawned.stdout ?? '',
      stderr: spawned.stderr ?? '',
      dockerCalls: readIfExists(dir, 'docker-calls.log')?.trim().split(/\r?\n/) ?? [],
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function runRegistryDigestPreflight(
  overrides: {
    expected?: Partial<Record<'nginx' | 'backend' | 'frontend', string>>
    actual?: Partial<Record<'nginx' | 'backend' | 'frontend', string>>
  } = {},
): ScriptRunResult {
  const expected = { ...PASS_DIGESTS, ...overrides.expected }
  const actual = { ...PASS_DIGESTS, ...overrides.actual }
  const wrapper = [
    'set -euo pipefail',
    'docker() {',
    '  printf \'docker %s\\n\' "$*" >> docker-calls.log',
    '  case "$4" in',
    '    */nginx:*) printf "%s" "$FAKE_ACTUAL_NGINX" ;;',
    '    */backend:*) printf "%s" "$FAKE_ACTUAL_BACKEND" ;;',
    '    */frontend:*) printf "%s" "$FAKE_ACTUAL_FRONTEND" ;;',
    '    *) echo "unexpected docker invocation: $*" >&2; return 97 ;;',
    '  esac',
    '}',
    stepScript('Verify registry image digests'),
    '',
  ].join('\n')
  return runBashScript(wrapper, {
    TAG: 'v9.9.9',
    REGISTRY: 'registry.test',
    IMAGE_NS: 'walnut',
    DIGEST_NGINX: expected.nginx,
    DIGEST_BACKEND: expected.backend,
    DIGEST_FRONTEND: expected.frontend,
    FAKE_ACTUAL_NGINX: actual.nginx,
    FAKE_ACTUAL_BACKEND: actual.backend,
    FAKE_ACTUAL_FRONTEND: actual.frontend,
  })
}

function runServerDigestVerify(
  overrides: {
    expected?: Partial<Record<'nginx' | 'backend' | 'frontend', string>>
    imageIds?: Partial<Record<'nginx' | 'backend' | 'frontend', string>>
    repoDigests?: Partial<Record<'nginx' | 'backend' | 'frontend', string>>
  } = {},
): ScriptRunResult {
  const expected = { ...PASS_DIGESTS, ...overrides.expected }
  const imageIds = {
    nginx: 'img-nginx',
    backend: 'img-backend',
    frontend: 'img-frontend',
    ...overrides.imageIds,
  }
  const repoDigests = {
    nginx: `registry.test/walnut/nginx@${PASS_DIGESTS.nginx}`,
    backend: `registry.test/walnut/backend@${PASS_DIGESTS.backend}`,
    frontend: `registry.test/walnut/frontend@${PASS_DIGESTS.frontend}`,
    ...overrides.repoDigests,
  }
  const wrapper = [
    'set -euo pipefail',
    'cd() { :; }',
    'docker() {',
    '  printf \'docker %s\\n\' "$*" >> docker-calls.log',
    '  case "$*" in',
    '    "inspect walnut-nginx --format {{.Image}}") printf "%s" "$FAKE_ID_NGINX" ;;',
    '    "inspect walnut-backend --format {{.Image}}") printf "%s" "$FAKE_ID_BACKEND" ;;',
    '    "inspect walnut-frontend --format {{.Image}}") printf "%s" "$FAKE_ID_FRONTEND" ;;',
    '    "image inspect img-nginx --format {{range .RepoDigests}}{{println .}}{{end}}") printf "%s\\n" "$FAKE_REPO_NGINX" ;;',
    '    "image inspect img-backend --format {{range .RepoDigests}}{{println .}}{{end}}") printf "%s\\n" "$FAKE_REPO_BACKEND" ;;',
    '    "image inspect img-frontend --format {{range .RepoDigests}}{{println .}}{{end}}") printf "%s\\n" "$FAKE_REPO_FRONTEND" ;;',
    '    *) echo "unexpected docker invocation: $*" >&2; return 97 ;;',
    '  esac',
    '}',
    stepScript('Verify image digests on server'),
    '',
  ].join('\n')
  return runBashScript(wrapper, {
    DIGEST_NGINX: expected.nginx,
    DIGEST_BACKEND: expected.backend,
    DIGEST_FRONTEND: expected.frontend,
    FAKE_ID_NGINX: imageIds.nginx,
    FAKE_ID_BACKEND: imageIds.backend,
    FAKE_ID_FRONTEND: imageIds.frontend,
    FAKE_REPO_NGINX: repoDigests.nginx,
    FAKE_REPO_BACKEND: repoDigests.backend,
    FAKE_REPO_FRONTEND: repoDigests.frontend,
  })
}

describe('发布资产与 digest 前置校验（I-08 / I-09）', () => {
  const preflight = [
    'Read digests from the release',
    'Verify registry image digests',
    'Download seed asset from the release',
    'Clear previous seed asset on server',
    'Upload seed asset to server',
  ]
  const productionChanging = [
    'Generate server env files',
    'Upload env files to server',
    'Deploy on server',
  ]

  it('顺序：读 digests、registry 校验、seed 资产下载与上传全部早于 Generate / Upload env / Deploy on server', () => {
    for (const name of [...preflight, ...productionChanging]) {
      expect(
        deploySteps.filter((item) => item.name === name),
        `步骤 ${name} 应恰好出现一次`,
      ).toHaveLength(1)
    }
    const maxPreflight = Math.max(...preflight.map(stepIndex))
    const minProductionChanging = Math.min(...productionChanging.map(stepIndex))
    expect(maxPreflight).toBeLessThan(minProductionChanging)
    expect(stepIndex('Verify images exist in TCR')).toBeLessThan(
      stepIndex('Read digests from the release'),
    )
    expect(stepIndex('Read digests from the release')).toBeLessThan(
      stepIndex('Verify registry image digests'),
    )
    expect(stepIndex('Verify registry image digests')).toBeLessThan(
      stepIndex('Download seed asset from the release'),
    )
    expect(stepIndex('Download seed asset from the release')).toBeLessThan(
      stepIndex('Clear previous seed asset on server'),
    )
    expect(stepIndex('Clear previous seed asset on server')).toBeLessThan(
      stepIndex('Upload seed asset to server'),
    )
    // 生产变更及其后的门禁顺序保持不变（部署后服务器复核仍保留在 Deploy 之后）
    expect(stepIndex('Generate server env files')).toBeLessThan(
      stepIndex('Upload env files to server'),
    )
    expect(stepIndex('Upload env files to server')).toBeLessThan(stepIndex('Deploy on server'))
    expect(stepIndex('Deploy on server')).toBeLessThan(stepIndex('Verify image digests on server'))
    expect(stepIndex('Verify image digests on server')).toBeLessThan(
      stepIndex('Seed reference data on server'),
    )
    expect(stepIndex('Seed reference data on server')).toBeLessThan(
      stepIndex('Wait for health after seeding'),
    )
    expect(stepIndex('Wait for health after seeding')).toBeLessThan(
      stepIndex('Verify login readiness on server'),
    )
    expect(stepIndex('Verify login readiness on server')).toBeLessThan(
      stepIndex('Post-deploy verification'),
    )
  })

  it('read digests：缺资产明确报错退出，导出三个 DIGEST_* 给后续步骤（GITHUB_ENV 依赖成立）', () => {
    const read = stepByName('Read digests from the release')
    expect(read.env).toEqual({ GH_TOKEN: ghExpr('secrets.GITHUB_TOKEN') })
    const script = stepScript('Read digests from the release')
    expect(script).toContain('gh release download "$TAG" --pattern digests.json --dir . --clobber')
    expect(script).toMatch(
      /if ! gh release download "\$TAG" --pattern digests\.json[\s\S]*?缺少 digests\.json 资产[\s\S]*?生产未改动[\s\S]*?exit 1/,
    )
    expect(script).toContain('cat digests.json')
    expect(script).toContain('for img in nginx backend frontend; do')
    expect(script).toContain(
      'echo "DIGEST_$(echo "$img" | tr \'[:lower:]\' \'[:upper:]\')=$value" >> "$GITHUB_ENV"',
    )
    expect(script).toContain('jq -r --arg k "$img" \'.[$k] // "n/a"\' digests.json')

    // Verify registry 与部署后服务器复核都消费同一个 GITHUB_ENV 输出（且排在 Read 之后）
    for (const name of ['Verify registry image digests', 'Verify image digests on server']) {
      const consumer = stepByName(name)
      expect(consumer.env).toEqual({
        DIGEST_NGINX: ghExpr('env.DIGEST_NGINX'),
        DIGEST_BACKEND: ghExpr('env.DIGEST_BACKEND'),
        DIGEST_FRONTEND: ghExpr('env.DIGEST_FRONTEND'),
      })
      expect(stepIndex('Read digests from the release')).toBeLessThan(stepIndex(name))
    }
  })

  it('download seed asset：缺资产明确报错退出；Upload seed asset 仍传到后续 Seed 读取的服务器路径', () => {
    const download = stepByName('Download seed asset from the release')
    expect(download.env).toEqual({ GH_TOKEN: ghExpr('secrets.GITHUB_TOKEN') })
    const script = stepScript('Download seed asset from the release')
    expect(script).toContain(
      'gh release download "$TAG" --pattern \'walnut-admin-seed-*.tar.gz\' --dir seed-asset',
    )
    expect(script).toMatch(/缺少 seed 资产[\s\S]*?生产未改动[\s\S]*?exit 1/)
    expect(script).toContain('seed 资产数量为 $count')
    expect(script).toContain('ls -l seed-asset')

    const clear = stepByName('Clear previous seed asset on server')
    expect(clear.uses).toMatch(/^appleboy\/ssh-action@v\d+\.\d+\.\d+$/)
    expect(clear.with).toMatchObject({
      script: 'rm -rf /home/ubuntu/walnut-admin/deploy/seed-asset\n',
    })
    // 先清旧归档再上传：跨版本命名下服务器 seed-asset/ 只会有本次一个归档
    expect(stepIndex('Clear previous seed asset on server')).toBeLessThan(
      stepIndex('Upload seed asset to server'),
    )

    const upload = stepByName('Upload seed asset to server')
    expect(upload.uses).toMatch(/^appleboy\/scp-action@v\d+\.\d+\.\d+$/)
    expect(upload.with).toMatchObject({
      source: 'seed-asset/',
      target: '/home/ubuntu/walnut-admin/deploy/',
    })
    // Seed 步骤仍从 cd 后的 deploy/seed-asset/ 解包（上传发生在部署前、路径不变）
    const seedScript = stepScript('Seed reference data on server')
    expect(seedScript).toContain('tar xzf seed-asset/walnut-admin-seed-*.tar.gz -C seed-staging')
  })

  it.runIf(BASH !== null)(
    'registry 前置校验：三镜像一致才通过，n/a / 空值 / 取不到 actual / mismatch 都在改生产前 fail',
    () => {
      const passed = runRegistryDigestPreflight()
      expect(passed.status, passed.stderr).toBe(0)
      expect(passed.stdout).toContain(
        '上线前 registry digest 与发布记录一致（nginx/backend/frontend）',
      )
      expect(passed.dockerCalls).toHaveLength(3)

      const failures: Array<{
        label: string
        run: ScriptRunResult
        expected: string
      }> = [
        {
          label: 'n/a',
          run: runRegistryDigestPreflight({ expected: { backend: 'n/a' } }),
          expected: "缺少 backend 的有效 digest（当前值 'n/a'",
        },
        {
          label: '空值',
          run: runRegistryDigestPreflight({ expected: { frontend: '' } }),
          expected: "缺少 frontend 的有效 digest（当前值 '空'",
        },
        {
          label: 'actual 取不到',
          run: runRegistryDigestPreflight({ actual: { backend: '' } }),
          expected: 'registry 当前取不到 backend:v9.9.9 的 manifest digest',
        },
        {
          label: 'mismatch',
          run: runRegistryDigestPreflight({
            expected: { backend: `sha256:${'d'.repeat(64)}` },
          }),
          expected: 'backend:v9.9.9 的 registry digest 与发布记录不一致',
        },
      ]
      for (const { label, run, expected } of failures) {
        expect(run.status, `${label} 应以非零退出\n${run.stdout}\n${run.stderr}`).toBe(1)
        expect(run.stdout, label).toContain(expected)
        expect(run.stdout, label).toContain('生产未改动')
        expect(run.stdout, label).not.toContain(
          '上线前 registry digest 与发布记录一致（nginx/backend/frontend）',
        )
      }
    },
  )
})

describe('部署后服务器侧 digest 复核（纵深，fail-closed）', () => {
  it.runIf(BASH !== null)('三镜像都实际匹配才通过', () => {
    const passed = runServerDigestVerify()
    expect(passed.status, passed.stderr).toBe(0)
    expect(passed.stdout).toContain('三个镜像的 digest 与发布记录一致（均已实际核对）')
    expect(passed.dockerCalls).toHaveLength(6)
  })

  it.runIf(BASH !== null)(
    'n/a / 空值 / 取不到 image id / 无 RepoDigests / mismatch 均为失败，不再 skip 后打印一致',
    () => {
      const failures: Array<{
        label: string
        run: ScriptRunResult
        expected: string
      }> = [
        {
          label: 'n/a',
          run: runServerDigestVerify({ expected: { backend: 'n/a' } }),
          expected: '发布记录里的 digest 为空/n/a/非法',
        },
        {
          label: '空值',
          run: runServerDigestVerify({ expected: { nginx: '' } }),
          expected: "发布记录里的 digest 为空/n/a/非法：'空'",
        },
        {
          label: '取不到 image id',
          run: runServerDigestVerify({ imageIds: { backend: '' } }),
          expected: '拿不到容器 walnut-backend 的镜像 ID，无法核对；按失败处理',
        },
        {
          label: '无 RepoDigests',
          run: runServerDigestVerify({ repoDigests: { backend: '' } }),
          expected: '镜像 img-backend 没有 RepoDigests，无法核对；按失败处理',
        },
        {
          label: 'mismatch',
          run: runServerDigestVerify({ expected: { backend: `sha256:${'e'.repeat(64)}` } }),
          expected: 'MISMATCH backend',
        },
      ]
      for (const { label, run, expected } of failures) {
        expect(run.status, `${label} 应以非零退出\n${run.stdout}\n${run.stderr}`).toBe(1)
        expect(run.stdout, label).toContain(expected)
        expect(run.stdout, label).not.toContain('三个镜像的 digest 与发布记录一致（均已实际核对）')
      }
    },
  )
})

describe('失败注解 outcome 守卫（I-10）', () => {
  it('post-verify 日志只在本次 Post-deploy verification outcome=failure 时抓取/解析', () => {
    const postVerify = stepByName('Post-deploy verification')
    expect(postVerify.id).toBe('post_verify')
    expect(postVerify.uses).toMatch(/^appleboy\/ssh-action@v\d+\.\d+\.\d+$/)

    const fetch = stepByName('Fetch failure verdict (annotation)')
    expect(fetch.if).toBe('failure()')
    expect(fetch.env).toEqual({
      SSHPASS: ghExpr('secrets.PROD_SERVER_PASSWORD'),
      SUSER: ghExpr('secrets.PROD_SERVER_USERNAME'),
      SHOST: ghExpr('secrets.PROD_SERVER_HOST'),
      READINESS_OUTCOME: ghExpr('steps.verify_login_readiness.outcome'),
      POST_VERIFY_OUTCOME: ghExpr('steps.post_verify.outcome'),
    })
    const run = stepScript('Fetch failure verdict (annotation)')
    // 先初始化为空，只有本次 post-verify outcome=failure 才发 SSH 抓 /tmp/post-verify.log
    expect(run).toMatch(
      /out=""\n[ \t]*if \[ "\$\{POST_VERIFY_OUTCOME:-\}" = "failure" \]; then\n\s+out="\$\(sshpass -e ssh[\s\S]*?tail -40 \/tmp\/post-verify\.log[\s\S]*?\)"\n\s+echo "\$out"\n[ \t]*fi/,
    )
    // /tmp/post-verify.log 只能出现在该守卫分支里（不能有更早的无条件 tail）；
    // 行内两处分别是远端 tail 与「服务器上没有」回退文案。
    const postVerifyGuard = run.indexOf('POST_VERIFY_OUTCOME:-')
    const readinessGuard = run.indexOf('READINESS_OUTCOME')
    expect(postVerifyGuard).toBeGreaterThan(-1)
    expect(run.indexOf('/tmp/post-verify.log')).toBeGreaterThan(postVerifyGuard)
    expect(run.lastIndexOf('/tmp/post-verify.log')).toBeLessThan(readinessGuard)
    // readiness 守卫原样保留
    expect(run).toContain('READINESS_OUTCOME')
    expect(run).toMatch(
      /if \[ "\$\{READINESS_OUTCOME:-\}" = "failure" \]; then[\s\S]*?\/tmp\/auth-readiness\.log/,
    )
    // 容器/监听状态采集保留：即使本次失败在更早步骤（POST_VERIFY_OUTCOME 为空/非 failure）也会执行
    expect(run).toContain('docker ps -a --format')
    expect(run).toContain('docker compose config --services')
    expect(run).toContain('LISTEN:')
    expect(run).toContain('echo "::warning::容器与监听：')
    // 现有注解语义保留：从抓回的日志取 POST-VERIFY FAILED 与最后一轮快照
    expect(run).toContain("grep -m1 'POST-VERIFY FAILED'")
    expect(run).toContain("grep -m1 '就绪='")
    expect(run).toContain('::error::post-verify 判定：$reason')
  })
})
