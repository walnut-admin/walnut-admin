import { interpolateFallbackMessage, pickLocaleFallback } from '@/locales/fallback'

/**
 * 认证策略页面的 i18n key + 中英文兜底（唯一 fallback 数据源）。
 *
 * 正常运行时文案来自服务端 `sys_locale`（seed 已包含 `sys.authPolicy.*` 全部 key）；
 * 这里的 zh/en 只在语言包未加载 / key 缺失时兜底展示，避免出现裸 key 或英文界面回落中文。
 * 翻译调用统一走 `@/locales/fallback` 的共享 `tr`（见 `text.ts` 的 `usePolicyText`）。
 */
export const POLICY_TEXTS = {
  title: ['sys.authPolicy.title', '认证策略', 'Auth Policy'],
  description: [
    'sys.authPolicy.description',
    '按账号域（realm）与客户端类型（clientType）管理端级认证策略。继承字段由环境变量或内置默认决定；修改需要填写原因并写入审计日志。',
    'Manage client-level authentication policies by account realm and clientType. Inherited fields follow environment variables or built-in defaults; changes require a reason and are written to the audit log.',
  ],
  visitorReadonly: [
    'sys.authPolicy.visitorReadonly',
    '当前为访客账号（只读）。认证策略管理接口不对访客开放。',
    'You are signed in as a read-only visitor. Auth policy management APIs are not available to visitors.',
  ],
  noListPermission: [
    'sys.authPolicy.noListPermission',
    '当前账号缺少查看认证策略的权限（system:auth:policy:list）。',
    'This account lacks permission to view auth policies (system:auth:policy:list).',
  ],
  readOnly: ['sys.authPolicy.readOnly', '只读', 'Read-only'],
  refresh: ['sys.authPolicy.refresh', '刷新', 'Refresh'],
  loadError: ['sys.authPolicy.loadError', '加载认证策略失败', 'Failed to load auth policies'],
  retry: ['sys.authPolicy.retry', '重试', 'Retry'],
  empty: ['sys.authPolicy.empty', '暂无认证策略数据', 'No auth policy data'],
  conflictMessage: [
    'sys.authPolicy.conflictMessage',
    '策略已被其他管理员更新，已为你刷新最新数据，请核对后重新提交。',
    'The policy was updated by another administrator. The latest data has been refreshed; please review and submit again.',
  ],
  actionView: ['sys.authPolicy.action.view', '查看', 'View'],
  actionEdit: ['sys.authPolicy.action.edit', '编辑', 'Edit'],
  actionEnable: ['sys.authPolicy.action.enable', '启用', 'Enable'],
  actionDisable: ['sys.authPolicy.action.disable', '停用', 'Disable'],
  actionCancel: ['sys.authPolicy.action.cancel', '取消', 'Cancel'],
  actionSave: ['sys.authPolicy.action.save', '保存', 'Save'],
  actionClose: ['sys.authPolicy.action.close', '关闭', 'Close'],
  colRealm: ['sys.authPolicy.col.realm', '账号域', 'Realm'],
  colClientType: ['sys.authPolicy.col.clientType', '客户端类型', 'Client Type'],
  colStatus: ['sys.authPolicy.col.status', '状态', 'Status'],
  colAllowConcurrent: ['sys.authPolicy.col.allowConcurrent', '允许并发', 'Allow concurrent'],
  colShareToken: ['sys.authPolicy.col.shareToken', '共享 Token', 'Share token'],
  colMaxSessions: ['sys.authPolicy.col.maxSessions', '最大会话数', 'Max sessions'],
  colOnNewLogin: ['sys.authPolicy.col.onNewLogin', '新登录策略', 'On new login'],
  colReplaceScope: ['sys.authPolicy.col.replaceScope', '替换范围', 'Replace scope'],
  colAbsoluteTtlSeconds: ['sys.authPolicy.col.absoluteTtlSeconds', '绝对 TTL', 'Absolute TTL'],
  colAllowedLoginChannels: [
    'sys.authPolicy.col.allowedLoginChannels',
    '允许登录通道',
    'Allowed login channels',
  ],
  colRequireMfaSetup: ['sys.authPolicy.col.requireMfaSetup', '要求 MFA 绑定', 'Require MFA setup'],
  colSecurity: ['sys.authPolicy.col.security', '安全要求', 'Security requirements'],
  colVersion: ['sys.authPolicy.col.version', '版本', 'Version'],
  colUpdatedAt: ['sys.authPolicy.col.updatedAt', '更新时间', 'Updated at'],
  colActions: ['sys.authPolicy.col.actions', '操作', 'Actions'],
  sourceRow: ['sys.authPolicy.source.row', '显式', 'Explicit'],
  sourceRealmFloor: ['sys.authPolicy.source.realmFloor', '域下限', 'Realm floor'],
  sourceEnv: ['sys.authPolicy.source.env', '环境变量', 'Environment'],
  sourceDefault: ['sys.authPolicy.source.default', '默认', 'Default'],
  sourceInvalid: ['sys.authPolicy.source.invalid', '非法值', 'Invalid'],
  enabled: ['sys.authPolicy.enabled', '启用', 'Enabled'],
  disabled: ['sys.authPolicy.disabled', '停用', 'Disabled'],
  yes: ['sys.authPolicy.yes', '是', 'Yes'],
  no: ['sys.authPolicy.no', '否', 'No'],
  inherited: ['sys.authPolicy.inherited', '继承', 'Inherited'],
  configured: ['sys.authPolicy.configured', '已配置', 'Configured'],
  realmAdmin: ['sys.authPolicy.realm.admin', '管理域 admin', 'Admin realm'],
  realmApp: ['sys.authPolicy.realm.app', '应用域 app', 'App realm'],
  clientTypeAdminWeb: ['sys.authPolicy.clientType.adminWeb', '管理后台 Web', 'Admin Web'],
  clientTypeAdminDesktop: [
    'sys.authPolicy.clientType.adminDesktop',
    '管理后台桌面端',
    'Admin Desktop',
  ],
  clientTypeMiniapp: ['sys.authPolicy.clientType.miniapp', '微信小程序', 'Mini Program'],
  clientTypeMobileApp: ['sys.authPolicy.clientType.mobileApp', '移动 App', 'Mobile App'],
  onNewLoginReject: ['sys.authPolicy.onNewLogin.reject', '拒绝新登录', 'Reject new login'],
  onNewLoginReplace: ['sys.authPolicy.onNewLogin.replace', '替换旧会话', 'Replace old session'],
  onNewLoginAllow: ['sys.authPolicy.onNewLogin.allow', '允许并存', 'Allow multiple'],
  replaceScopeSameClient: ['sys.authPolicy.replaceScope.sameClient', '同客户端', 'Same client'],
  replaceScopeAllClients: ['sys.authPolicy.replaceScope.allClients', '全部客户端', 'All clients'],
  fieldAllowConcurrent: [
    'sys.authPolicy.field.allowConcurrent',
    '允许并发会话',
    'Allow concurrent sessions',
  ],
  fieldShareToken: [
    'sys.authPolicy.field.shareToken',
    '跨端共享 Token',
    'Share token across clients',
  ],
  fieldMaxSessions: ['sys.authPolicy.field.maxSessions', '最大会话数', 'Max sessions'],
  fieldOnNewLogin: ['sys.authPolicy.field.onNewLogin', '新登录策略', 'On new login'],
  fieldReplaceScope: ['sys.authPolicy.field.replaceScope', '替换范围', 'Replace scope'],
  fieldAbsoluteTtlSeconds: [
    'sys.authPolicy.field.absoluteTtlSeconds',
    '绝对会话 TTL（秒）',
    'Absolute session TTL (seconds)',
  ],
  fieldAllowedLoginChannels: [
    'sys.authPolicy.field.allowedLoginChannels',
    '允许的登录通道',
    'Allowed login channels',
  ],
  fieldRequireMfaSetup: [
    'sys.authPolicy.field.requireMfaSetup',
    '要求 MFA 绑定',
    'Require MFA setup',
  ],
  fieldRequireDevice: [
    'sys.authPolicy.field.requireDevice',
    '要求设备证明',
    'Require device proof',
  ],
  fieldRequireSign: [
    'sys.authPolicy.field.requireSign',
    '要求请求签名',
    'Require request signature',
  ],
  fieldRequireCap: ['sys.authPolicy.field.requireCap', '要求人机验证', 'Require CAP challenge'],
  fieldRequireMfa: ['sys.authPolicy.field.requireMfa', '要求 MFA', 'Require MFA'],
  channelOtp: ['sys.authPolicy.channel.otp', 'OTP 验证码', 'OTP'],
  channelOpaque: ['sys.authPolicy.channel.opaque', '口令登录', 'Password'],
  channelWechat: ['sys.authPolicy.channel.wechat', '微信登录', 'WeChat'],
  channelOauth: ['sys.authPolicy.channel.oauth', 'OAuth 登录', 'OAuth'],
  channelQr: ['sys.authPolicy.channel.qr', '扫码登录', 'QR code'],
  channelsEmpty: ['sys.authPolicy.channels.empty', '无（全部禁用）', 'None (all disabled)'],
  channelsHint: [
    'sys.authPolicy.channels.hint',
    '取消全部勾选表示禁用该端的全部登录通道；继承则按静态默认。',
    'Uncheck all to disable every login channel for this client; inherit follows the static defaults.',
  ],
  securityDevice: ['sys.authPolicy.security.device', '设备', 'Device'],
  securitySign: ['sys.authPolicy.security.sign', '签名', 'Sign'],
  securityCap: ['sys.authPolicy.security.cap', '人机', 'CAP'],
  securityMfa: ['sys.authPolicy.security.mfa', 'MFA', 'MFA'],
  versionValue: ['sys.authPolicy.versionValue', 'v{version}', 'v{version}'],
  editorTitleEdit: ['sys.authPolicy.editor.titleEdit', '编辑认证策略', 'Edit Auth Policy'],
  editorTitleRead: ['sys.authPolicy.editor.titleRead', '认证策略详情', 'Auth Policy Details'],
  editorReason: ['sys.authPolicy.editor.reason', '变更原因', 'Change reason'],
  editorReasonPlaceholder: [
    'sys.authPolicy.editor.reasonPlaceholder',
    '说明本次策略变更原因（4-200 字符，写入审计日志）',
    'Describe why this policy is changing (4-200 characters, written to the audit log)',
  ],
  editorExplicit: ['sys.authPolicy.editor.explicit', '显式配置', 'Explicitly configured'],
  editorInherit: ['sys.authPolicy.editor.inherit', '继承', 'Inherit'],
  editorInheritValue: [
    'sys.authPolicy.editor.inheritValue',
    '继承（当前生效：{value}）',
    'Inherited (effective: {value})',
  ],
  editorExplicitValue: [
    'sys.authPolicy.editor.explicitValue',
    '显式配置（{value}）',
    'Explicit (configured: {value})',
  ],
  editorVersion: ['sys.authPolicy.editor.version', '版本 v{version}', 'Version v{version}'],
  editorUpdatedAt: ['sys.authPolicy.editor.updatedAt', '最近更新：{time}', 'Last updated: {time}'],
  editorReadOnlyHint: [
    'sys.authPolicy.editor.readOnlyHint',
    '当前账号只有只读权限，不能修改策略。',
    'This account only has read-only permission and cannot modify policies.',
  ],
  editorConstraintsHint: [
    'sys.authPolicy.editor.constraintsHint',
    '注意：启用状态下必须要求设备证明与请求签名；admin 域原生端启用时还必须要求 MFA；onNewLogin=allow 时 maxSessions 必须大于 1。',
    'Note: enabled clients must require device proof and request signature; enabled admin native clients must also require MFA; when onNewLogin=allow, maxSessions must be greater than 1.',
  ],
  editorNoChanges: [
    'sys.authPolicy.editor.noChanges',
    '没有可提交的策略变更',
    'No policy changes to submit',
  ],
  statusModalTitleEnable: [
    'sys.authPolicy.statusModal.titleEnable',
    '启用认证策略',
    'Enable Auth Policy',
  ],
  statusModalTitleDisable: [
    'sys.authPolicy.statusModal.titleDisable',
    '停用认证策略',
    'Disable Auth Policy',
  ],
  statusModalHintEnable: [
    'sys.authPolicy.statusModal.hintEnable',
    '启用后该端将按当前生效策略承载会话。',
    'Once enabled, this client will serve sessions according to the effective policy.',
  ],
  statusModalHintDisable: [
    'sys.authPolicy.statusModal.hintDisable',
    '停用后该端将不再接受登录与会话；不能停用当前请求端，且 admin 域至少保留一个可用端。',
    'Once disabled, this client will no longer accept logins or sessions. You cannot disable the current requesting client, and the admin realm must keep at least one enabled client.',
  ],
  statusModalReason: ['sys.authPolicy.statusModal.reason', '变更原因', 'Change reason'],
  saveSuccess: ['sys.authPolicy.message.saveSuccess', '认证策略已更新', 'Auth policy updated'],
  statusSuccess: [
    'sys.authPolicy.message.statusSuccess',
    '策略状态已更新',
    'Policy status updated',
  ],
  requestError: ['sys.authPolicy.message.requestError', '操作失败', 'Operation failed'],
  detailError: [
    'sys.authPolicy.message.detailError',
    '读取策略详情失败',
    'Failed to load policy details',
  ],
  // 校验 / TTL 兜底（尚未入 seed 的 key，使用本地 zh/en 兜底）
  validationReasonMin: [
    'sys.authPolicy.validation.reasonMin',
    '变更原因至少需要 {min} 个非空白字符',
    'Change reason requires at least {min} non-whitespace characters',
  ],
  validationReasonMax: [
    'sys.authPolicy.validation.reasonMax',
    '变更原因不能超过 {max} 个字符',
    'Change reason cannot exceed {max} characters',
  ],
  validationVersionInvalid: [
    'sys.authPolicy.validation.versionInvalid',
    '策略版本号无效，请刷新后重试',
    'Invalid policy version; please refresh and try again',
  ],
  validationMaxSessionsRange: [
    'sys.authPolicy.validation.maxSessionsRange',
    '最大会话数必须是 {min}..{max} 的整数',
    'Max sessions must be an integer between {min} and {max}',
  ],
  validationAbsoluteTtlRange: [
    'sys.authPolicy.validation.absoluteTtlRange',
    '绝对会话 TTL 必须是 {min}..{max} 的整数秒',
    'Absolute session TTL must be an integer between {min} and {max} seconds',
  ],
  validationAllowedLoginChannelsInvalid: [
    'sys.authPolicy.validation.allowedLoginChannelsInvalid',
    '登录通道必须是有效值且不能重复',
    'Login channels must be valid and unique',
  ],
  validationStatusUnchanged: [
    'sys.authPolicy.validation.statusUnchanged',
    '策略状态未变化',
    'Policy status is unchanged',
  ],
  validationRequireDeviceSignLocked: [
    'sys.authPolicy.validation.requireDeviceSignLocked',
    '启用端必须保持设备证明与请求签名开启（不可关闭）；如需关闭请先停用该端。',
    'Enabled clients must keep device proof and request signature on; disable the client first to turn them off.',
  ],
  ttlDay: ['sys.authPolicy.ttl.day', '{count} 天', '{count} day(s)'],
  ttlHour: ['sys.authPolicy.ttl.hour', '{count} 小时', '{count} hour(s)'],
  ttlMinute: ['sys.authPolicy.ttl.minute', '{count} 分', '{count} minute(s)'],
  ttlSecond: ['sys.authPolicy.ttl.second', '{count} 秒', '{count} second(s)'],
  ttlRawSeconds: ['sys.authPolicy.ttl.rawSeconds', '{seconds} 秒', '{seconds} seconds'],
} as const satisfies Record<string, readonly [string, string, string]>

export type PolicyTextKey = keyof typeof POLICY_TEXTS

export type PolicyTranslator = (key: PolicyTextKey, params?: Record<string, unknown>) => string

/** 纯兜底翻译（无 Vue 依赖，可在 policy.ts 校验逻辑与单测中复用）。 */
export function translatePolicyFallback(
  key: PolicyTextKey,
  params?: Record<string, unknown>,
  locale: string | null | undefined = 'zh_CN',
): string {
  const [, zh_CN, en_US] = POLICY_TEXTS[key]
  return interpolateFallbackMessage(pickLocaleFallback(locale, zh_CN, en_US), params)
}

/** policy.ts 校验函数在未注入 UI translator 时的默认文案（保持既有中文默认口径）。 */
export const defaultPolicyTranslator: PolicyTranslator = (key, params) =>
  translatePolicyFallback(key, params, 'zh_CN')
