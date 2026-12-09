/**
 * `pnpm walnut osv:scan` —— 第二审计源 osv-scanner 的本地入口（计划 D5）。
 *
 * ## 定位
 *
 * `pnpm audit` 查 npm registry 的 bulk advisories（只有 GHSA），`osv-scanner` 查 OSV.dev
 * （带 CVE / GHSA 别名与跨生态数据）。两者是**独立数据源**，互相校验；它不是 `audit:check`
 * 的替代品 —— OSV 没有「只减不增」的快照棘轮，接受项靠根目录 `osv-scanner.toml` 的
 * `[[IgnoredVulns]]`（由 `security:reconcile --emit-osv-config` 从登记簿 + 快照投影生成）。
 *
 * ## 安装通道（2026-12-08 调研结论）
 *
 * - **本地**：官方 GitHub release 二进制，钉 `v2.7.1`（Windows `osv-scanner_windows_amd64.exe`、
 *   Linux `osv-scanner_linux_amd64`；同页 `osv-scanner_SHA256SUMS` 校验）。包管理器
 *   （winget / scoop / brew）版本可能滞后，只作便捷通道；`go install` 需要 Go 1.26.2+。
 *   社区 npm 包装**不用**（非 Google 发布，供应链面多一层）。
 * - **CI**：官方 `google/osv-scanner-action/.github/workflows/osv-scanner-reusable.yml@v2.7.1`
 *   （内部 action 与 Docker 镜像都钉 v2.7.1），权威闸门在 `.github/workflows/osv-scanner.yml`。
 *
 * ## 缺失工具时
 *
 * 照 `contract:diff` 的先例：本机 PATH 上没有 osv-scanner ⇒ `SkippedError`（退出码 3，
 * 显示「跳过未验证」、不判红）并打印安装指引；CI（`GITHUB_ACTIONS=true`）缺失则是
 * `PreconditionError`（红）—— 那说明 workflow 的接线坏了，不能把「没装上」读成「没有漏洞」。
 *
 * ## 只扫根锁
 *
 * 当前只扫根 `pnpm-lock.yaml`；若未来再出现独立锁根（例如工具链自带 lockfile），per-root 扫描
 * 要把每个锁根都接进来。在那之前不要用 `-r ./` 递归（会把 node_modules / 生成物里的锁文件也扫进来）。
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { PreconditionError, SkippedError, ViolationError } from '../lib/errors.ts'
import { err, line, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 配置投影文件（根目录；由 `security:reconcile --emit-osv-config` 生成） */
export const OSV_CONFIG_FILE = 'osv-scanner.toml'

/** 被扫描的锁文件（根目录；D8 之前只有这一本锁） */
export const OSV_LOCKFILE = 'pnpm-lock.yaml'

/**
 * 钉住的 osv-scanner 版本。
 *
 * 本地安装指引与 CI workflow 必须同值：两处漂移时 CI 会先暴露（新版本可能改配置 schema /
 * 退出码），但那已经是合并之后；改版本时把本常量、workflow 的 `@vX.Y.Z` 与文档一起改。
 */
export const OSV_SCANNER_VERSION = 'v2.7.1'

/** 纯函数：扫描 argv（`--config` 显式指定投影，不依赖 osv 的目录发现规则） */
export function osvScanArgs(lockfile = OSV_LOCKFILE, config = OSV_CONFIG_FILE): string[] {
  return ['scan', 'source', '-L', lockfile, '--config', config]
}

/** 本机安装指引（缺失时打印；版本与 {@link OSV_SCANNER_VERSION} 同源） */
export function osvInstallHint(): string {
  return [
    `本机没有 osv-scanner（PATH 上 \`osv-scanner --version\` 探测失败）。安装方式（钉 ${OSV_SCANNER_VERSION}）：`,
    `  · 官方 release 二进制：https://github.com/google/osv-scanner/releases/tag/${OSV_SCANNER_VERSION}`,
    '    Windows: osv-scanner_windows_amd64.exe 改名为 osv-scanner.exe 放进 PATH；',
    '    Linux:   osv-scanner_linux_amd64（chmod +x 后放进 PATH）。',
    '    同页 osv-scanner_SHA256SUMS 可校验下载物。',
    '  · 包管理器（版本可能滞后，只作便捷通道）：winget install Google.OSVScanner / ' +
      'scoop install osv-scanner / brew install osv-scanner。',
    `  · go install github.com/google/osv-scanner/v2/cmd/osv-scanner@${OSV_SCANNER_VERSION}` +
      '（需要 Go 1.26.2+）。',
    '  · 社区 npm 包装不用：非 Google 发布，多一层供应链面。',
    'CI 的 .github/workflows/osv-scanner.yml 用官方 action（钉同版本），是权威闸门。',
  ].join('\n')
}

/** 本进程是否在 GitHub Actions 里（决定「工具缺失」是红还是跳过） */
export function isCi(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.GITHUB_ACTIONS ?? '').toLowerCase() === 'true'
}

/** PATH 上的 osv-scanner 真的能启动（`--version` 退出码为 0） */
export function hasOsvScanner(command = 'osv-scanner'): boolean {
  try {
    const result = spawnSync(command, ['--version'], {
      stdio: 'ignore',
      // 30s：Windows 上 60MB 的 Go 二进制在杀软扫描 / 满载时启动可能超过 10s（同 contract:diff 实测）
      timeout: 30_000,
      windowsHide: true,
      shell: false,
    })
    return result.status === 0
  } catch {
    return false
  }
}

export function main(): void {
  if (!fs.existsSync(path.join(REPO_ROOT, OSV_CONFIG_FILE))) {
    throw new PreconditionError(
      `${OSV_CONFIG_FILE} 不存在：先跑 \`pnpm walnut security:reconcile --emit-osv-config\` ` +
        '生成投影并提交（真源是 pnpm-workspace.yaml#audit.ignore + audit 快照）。',
    )
  }
  if (!hasOsvScanner()) {
    const hint = osvInstallHint()
    if (isCi()) throw new PreconditionError(`${hint}\nCI 必须可用（GITHUB_ACTIONS=true）。`)
    throw new SkippedError(`${hint}\n（本地按可用性跳过；CI 的 osv-scanner workflow 是权威闸门）`)
  }

  const result = spawnSync('osv-scanner', osvScanArgs(), {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.error !== undefined) {
    throw new PreconditionError(`osv-scanner 启动失败：${result.error.message}`)
  }
  if (result.stdout.trim() !== '') out(result.stdout.trimEnd())
  if (result.stderr.trim() !== '') err(result.stderr.trimEnd())

  if (result.status === 0) {
    line(
      'ok',
      'osv-scanner：根锁文件里没有 osv-scanner.toml 未覆盖的漏洞（投影到期后会重新报红）。',
    )
    return
  }
  if (result.status === 1) {
    throw new ViolationError(
      'osv-scanner 报告了 osv-scanner.toml 未覆盖的漏洞（退出码 1）：' +
        '按治理页三档处置；确认不可达才登记进 audit.ignore（并重跑 --emit-osv-config），' +
        '真实可达走残余注释 + 快照，不许为看板干净而 ignore。',
    )
  }
  throw new PreconditionError(
    `osv-scanner 没有完成扫描（退出码 ${String(result.status)}）：看上方 stderr。` +
      '常见原因是网络到 OSV.dev 不通；CI 的 workflow 在正常网络上跑。',
  )
}
