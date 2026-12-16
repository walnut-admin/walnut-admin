import type {
  IWalnutAdminDesktopLoopbackMode,
  IWalnutAdminDesktopPortAttempt,
  IWalnutAdminDesktopPortAttemptOutcome,
} from '@walnut/contract/desktop'
import type { DesktopLoopbackStatus } from '../shared/desktop-api'

/**
 * 兜底页 / 诊断视图的 loopback 文案格式化（纯函数，便于单测）。
 *
 * 这里只消费白名单状态快照；不拼接任何环境变量 / 上游地址 / 文件路径。
 */

const MODE_LABEL: Record<IWalnutAdminDesktopLoopbackMode, string> = {
  discovery: '固定发现端口（正常）',
  degraded: '降级：固定端口不可用，随机端口承载',
  disabled: '已关闭（DESKTOP_LOCAL_API=0）',
  unavailable: 'loopback 服务未启动',
}

const REASON_LABEL: Record<DesktopLoopbackStatus['degradedReason'], string> = {
  none: '无',
  'local-api-disabled': '本地发现面已主动关闭',
  'ports-unavailable': '固定发现端口整组不可用',
  'loopback-start-failed': 'loopback 服务启动失败',
}

const OUTCOME_LABEL: Record<IWalnutAdminDesktopPortAttemptOutcome, string> = {
  bound: '已绑定',
  'in-use': '被占用',
  'windows-excluded-range': 'Windows 排除段',
  'permission-denied': '无权限',
  error: '绑定失败',
}

export interface LoopbackStatusViewItem {
  id: string
  label: string
  value: string
}

export function formatPortAttempt(attempt: IWalnutAdminDesktopPortAttempt): string {
  return `${attempt.port}（${OUTCOME_LABEL[attempt.outcome]}）`
}

export function formatPortAttempts(status: DesktopLoopbackStatus): string {
  if (status.ports.attempted.length === 0) return '未尝试'
  return status.ports.attempted.map(formatPortAttempt).join('、')
}

/** 生成兜底页展示条目；顺序稳定，DOM 按 id 写入。 */
export function buildLoopbackStatusView(status: DesktopLoopbackStatus): LoopbackStatusViewItem[] {
  const discovery = status.discovery.available
    ? `已启用 · ${status.discovery.helloUrl ?? status.discovery.helloPath}`
    : `不可用${status.discovery.port === null ? '' : ` · 端口 ${status.discovery.port}`}`

  return [
    { id: 'mode', label: '运行模式', value: MODE_LABEL[status.mode] },
    { id: 'origin', label: '页面地址', value: status.origin ?? '未启动' },
    { id: 'discovery', label: '本地发现面', value: discovery },
    {
      id: 'ports',
      label: '固定端口',
      value: `候选 ${status.ports.configured.join(', ') || '空'}；已尝试 ${formatPortAttempts(status)}`,
    },
    { id: 'reason', label: '降级原因', value: REASON_LABEL[status.degradedReason] },
    {
      id: 'hints',
      label: '边界提示',
      value: `仅绑定 loopback=${status.hints.loopbackOnly}；壳内页面需要 LNA=${status.hints.lnaRequired ? '是' : '否'}；外部浏览器探测可能需要 LNA=${
        status.hints.browserProbeMayRequireLna ? '是' : '否'
      }`,
    },
  ]
}
