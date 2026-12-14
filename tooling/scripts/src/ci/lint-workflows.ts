import { spawnSync } from 'node:child_process'
import { SkippedError, ViolationError } from '../lib/errors.ts'
import { out } from '../lib/log.ts'

/**
 * 校验 .github/workflows/*.yml 与本地 composite action。
 *
 * 为什么需要这道闸：非法的 workflow 文件自己不会运行 —— GitHub 判定
 * "Invalid workflow file" 后直接启动即失败、0 个 job，表现为一个看起来只是
 */
export function main(): void {
  const probe = spawnSync('actionlint', ['--version'], { encoding: 'utf8', shell: true })

  if (probe.error || probe.status !== 0) {
    throw new SkippedError(
      '未检测到 actionlint：workflow **未验证**（跳过不等于通过）。权威闸门是 CI 的 ' +
        '.github/workflows/workflow-lint.yml；安装方式见 https://github.com/rhysd/actionlint#download',
    )
  }

  out(`actionlint: ${(probe.stdout || '').trim()}`)

  // 输出直接 `inherit` 给 actionlint（它自己往 stderr 写结构化诊断，中间隔一层只会丢信息）
  const result = spawnSync('actionlint', ['-color'], { stdio: 'inherit', shell: true })

  if (result.status !== 0) throw new ViolationError('actionlint 校验未通过（明细见上）')
}
