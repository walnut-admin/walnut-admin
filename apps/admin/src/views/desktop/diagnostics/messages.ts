/**
 * 桌面端诊断页文案（D4b / AU-17）。
 *
 * 使用 `useAppFallbackI18n().tr`：key 已入库则用服务端字典，否则按当前语言展示本地中英文兜底；
 * 不要求 seed 同步即可工作（key 统一以 `desktop.diagnostics.` 前缀便于后续入库）。
 */
export const DESKTOP_DIAGNOSTICS_TEXTS = {
  title: ['desktop.diagnostics.title', '本机桌面端诊断', 'Desktop diagnostics'],
  subtitle: [
    'desktop.diagnostics.subtitle',
    '查看 loopback 固定端口、发现面与浏览器本机网络权限状态；不会自动探测页面加载前的网络。',
    'Inspect loopback fixed ports, discovery availability, and browser local-network permission; nothing is probed until you click.',
  ],
  shellSection: [
    'desktop.diagnostics.shellSection',
    '桌面壳 loopback 状态',
    'Desktop shell loopback status',
  ],
  shellUnavailable: [
    'desktop.diagnostics.shellUnavailable',
    '当前不在桌面壳内（或 preload 未暴露 getLoopbackStatus）；可继续使用下方浏览器探测。',
    'Not running in the desktop shell (or preload lacks getLoopbackStatus); use the browser checks below.',
  ],
  refresh: ['desktop.diagnostics.refresh', '刷新状态', 'Refresh status'],
  loading: ['desktop.diagnostics.loading', '读取中…', 'Loading…'],
  readFailed: [
    'desktop.diagnostics.readFailed',
    '读取 loopback 状态失败',
    'Failed to read loopback status',
  ],
  browserSection: [
    'desktop.diagnostics.browserSection',
    '浏览器探测与 LNA 权限',
    'Browser probe and LNA permission',
  ],
  lnaQuery: ['desktop.diagnostics.lnaQuery', '查询本机网络权限', 'Check local-network permission'],
  lnaLabel: ['desktop.diagnostics.lnaLabel', 'LNA / loopback 权限态', 'LNA / loopback permission'],
  lnaNotQueried: [
    'desktop.diagnostics.lnaNotQueried',
    '尚未查询（点击按钮）',
    'Not checked yet (click the button)',
  ],
  lnaGranted: ['desktop.diagnostics.lnaGranted', '已授权', 'Granted'],
  lnaPrompt: [
    'desktop.diagnostics.lnaPrompt',
    '待授权（点击探测会弹权限框）',
    'Prompt (probe will ask)',
  ],
  lnaDenied: [
    'desktop.diagnostics.lnaDenied',
    '已拒绝（不自动探测，改走深链）',
    'Denied (no auto probe; use deep link)',
  ],
  lnaUnsupported: [
    'desktop.diagnostics.lnaUnsupported',
    '浏览器不支持 LNA 权限查询（仍可尝试 loopback，失败走深链）',
    'Browser does not expose LNA permission (loopback may still work; fallback to deep link)',
  ],
  lnaUnknown: [
    'desktop.diagnostics.lnaUnknown',
    '无法确认（按可尝试处理）',
    'Unknown (treated as probe-able)',
  ],
  probeButton: [
    'desktop.diagnostics.probeButton',
    '只读探测固定端口',
    'Read-only probe fixed ports',
  ],
  probing: ['desktop.diagnostics.probing', '探测中…', 'Probing…'],
  probeNotRun: ['desktop.diagnostics.probeNotRun', '尚未探测', 'Not probed yet'],
  probeFound: ['desktop.diagnostics.probeFound', '发现本机桌面端', 'Desktop app found'],
  probeFoundDetail: [
    'desktop.diagnostics.probeFoundDetail',
    '端口 {port} 的 hello 协议匹配（instanceId 一致）',
    'hello protocol matched on port {port} (single instanceId)',
  ],
  probeNotFound: ['desktop.diagnostics.probeNotFound', '未发现本机桌面端', 'Desktop app not found'],
  probeConflict: [
    'desktop.diagnostics.probeConflict',
    '多个端口响应但 instanceId 不一致，视为不可信（不发送 intent）',
    'Multiple ports responded with different instanceIds; treated as untrusted (no intent sent)',
  ],
  probeConflictPorts: [
    'desktop.diagnostics.probeConflictPorts',
    '冲突端口：{ports}',
    'Conflicting ports: {ports}',
  ],
  attempts: ['desktop.diagnostics.attempts', '端口尝试', 'Port attempts'],
  attemptsEmpty: ['desktop.diagnostics.attemptsEmpty', '无', 'None'],
  outcomeFound: ['desktop.diagnostics.outcomeFound', '协议匹配', 'protocol match'],
  outcomeUnreachable: ['desktop.diagnostics.outcomeUnreachable', '不可达', 'unreachable'],
  outcomeTimeout: ['desktop.diagnostics.outcomeTimeout', '超时', 'timeout'],
  outcomeHttpError: ['desktop.diagnostics.outcomeHttpError', 'HTTP 错误', 'HTTP error'],
  outcomeWrongProtocol: [
    'desktop.diagnostics.outcomeWrongProtocol',
    '不是 Walnut 桌面端',
    'not a Walnut desktop',
  ],
  outcomeInvalidResponse: [
    'desktop.diagnostics.outcomeInvalidResponse',
    '响应无效',
    'invalid response',
  ],
  hint: [
    'desktop.diagnostics.hint',
    '壳内页面与 loopback 同源，不需要 LNA 权限；外部浏览器（Chromium 142+）访问 127.0.0.1 可能需要 LNA 授权，Firefox / Safari 不支持时失败会降级深链。',
    'The shell page is same-origin with loopback and needs no LNA permission. External browsers (Chromium 142+) may require LNA for 127.0.0.1; Firefox / Safari fall back to the deep link.',
  ],
  back: ['desktop.diagnostics.back', '返回登录', 'Back to sign in'],
  fieldMode: ['desktop.diagnostics.fieldMode', '运行模式', 'Mode'],
  fieldOrigin: ['desktop.diagnostics.fieldOrigin', '页面地址', 'Page origin'],
  fieldLocalApi: ['desktop.diagnostics.fieldLocalApi', '本地发现面', 'Local discovery API'],
  fieldDiscovery: [
    'desktop.diagnostics.fieldDiscovery',
    '发现端口 / hello',
    'Discovery port / hello',
  ],
  fieldPorts: [
    'desktop.diagnostics.fieldPorts',
    '固定端口候选 / 尝试',
    'Configured / attempted ports',
  ],
  fieldReason: ['desktop.diagnostics.fieldReason', '降级状态', 'Degraded state'],
  fieldHints: ['desktop.diagnostics.fieldHints', '边界提示', 'Boundary hints'],
  enabled: ['desktop.diagnostics.enabled', '已启用', 'Enabled'],
  disabled: ['desktop.diagnostics.disabled', '未启用', 'Disabled'],
  healthy: ['desktop.diagnostics.healthy', '正常', 'Healthy'],
  degraded: ['desktop.diagnostics.degraded', '降级', 'Degraded'],
  modeDiscovery: [
    'desktop.diagnostics.modeDiscovery',
    '固定发现端口（正常）',
    'Fixed discovery port (normal)',
  ],
  modeDegraded: [
    'desktop.diagnostics.modeDegraded',
    '降级：固定端口不可用，随机端口承载',
    'Degraded: fixed ports unavailable, random port in use',
  ],
  modeDisabled: [
    'desktop.diagnostics.modeDisabled',
    '已关闭（DESKTOP_LOCAL_API=0）',
    'Disabled (DESKTOP_LOCAL_API=0)',
  ],
  modeUnavailable: [
    'desktop.diagnostics.modeUnavailable',
    'loopback 服务未启动',
    'Loopback service not started',
  ],
  reasonNone: ['desktop.diagnostics.reasonNone', '无', 'None'],
  reasonLocalApiDisabled: [
    'desktop.diagnostics.reasonLocalApiDisabled',
    '本地发现面已主动关闭',
    'Local discovery API disabled',
  ],
  reasonPortsUnavailable: [
    'desktop.diagnostics.reasonPortsUnavailable',
    '固定发现端口整组不可用',
    'All fixed discovery ports unavailable',
  ],
  reasonLoopbackStartFailed: [
    'desktop.diagnostics.reasonLoopbackStartFailed',
    'loopback 服务启动失败',
    'Loopback service failed to start',
  ],
  reasonUnknown: ['desktop.diagnostics.reasonUnknown', '未知降级原因', 'Unknown degraded reason'],
  portOutcomeBound: ['desktop.diagnostics.portOutcomeBound', '已绑定', 'Bound'],
  portOutcomeInUse: ['desktop.diagnostics.portOutcomeInUse', '被占用', 'In use'],
  portOutcomeWindowsExcludedRange: [
    'desktop.diagnostics.portOutcomeWindowsExcludedRange',
    'Windows 排除段',
    'Windows excluded range',
  ],
  portOutcomePermissionDenied: [
    'desktop.diagnostics.portOutcomePermissionDenied',
    '无权限',
    'Permission denied',
  ],
  portOutcomeError: ['desktop.diagnostics.portOutcomeError', '绑定失败', 'Bind failed'],
  loopbackOnly: ['desktop.diagnostics.loopbackOnly', '仅绑定 127.0.0.1', 'Bound to 127.0.0.1 only'],
  lnaNotNeededShell: [
    'desktop.diagnostics.lnaNotNeededShell',
    '壳内页面不需要 LNA',
    'No LNA needed inside the shell',
  ],
  lnaMayNeededBrowser: [
    'desktop.diagnostics.lnaMayNeededBrowser',
    '外部浏览器探测可能需要 LNA',
    'External browser probe may need LNA',
  ],
} as const

export type DesktopDiagnosticsTextKey = keyof typeof DESKTOP_DIAGNOSTICS_TEXTS
