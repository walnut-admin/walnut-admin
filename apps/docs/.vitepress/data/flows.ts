/**
 * 错误码 → 流程归属（WErrorCode popover 的「它属于哪个流程」）。
 *
 * 每个码恰好归一个主流程；流程链接只指向仓库里真实存在的页面 / 锚点
 * （由 `plugins/__tests__/doc-interactions.test.ts` 逐条校验，避免组件里的死链）。
 * 语义来源：errors/index.md、backend/permissions/error-codes.md、flows/*、shared/sign.md。
 * 90 码全集与名称 / 文案由 `sync-error-catalog.ts` 从 `@walnut/error-presentation` 生成，不在此手抄。
 */

export interface ErrorFlowLink {
  label: string
  href: string
}

export interface ErrorFlow {
  id: string
  name: string
  href: string
  /** 主流程页之外的补充入口（仍须真实存在） */
  links: readonly ErrorFlowLink[]
}

/** error-presentation `group` 的展示名（原值见 ERROR_PRESENTATION_BASE） */
export const ERROR_GROUP_LABELS: Readonly<Record<string, string>> = {
  success: '成功响应',
  'request-invalid': '请求参数',
  crypto: '字段加密与换钥',
  'login-intent-qr': '扫码登录',
  'login-intent-device': '设备一键登录',
  'auth-session': '会话与终态',
  'auth-refresh': '令牌刷新',
  'auth-credential': '登录凭据',
  forbidden: '访问拒绝 / 权限',
  captcha: 'CAP 人机验证',
  'auth-signature': '请求签名 / 会话密钥',
  mfa: 'MFA 多因素认证',
  'account-lock': '账号锁定',
  'step-up': '敏感操作二次验证',
  capability: '端能力 / 账号域准入',
  'auth-wechat': '微信小程序登录（legacy）',
  'not-found': '资源 / 路由未找到',
  timeout: '超时',
  'rate-limit': '限流与退避',
  'server-error': '服务端异常',
  'service-unavailable': '服务暂不可用',
  device: '设备状态',
}

export const ERROR_FLOWS: Readonly<Record<string, ErrorFlow>> = {
  success: {
    id: 'success',
    name: '成功响应',
    href: '/content/errors/',
    links: [],
  },
  request: {
    id: 'request',
    name: '请求参数与错误壳',
    href: '/content/errors/matrix',
    links: [{ label: '请求安全与字段校验', href: '/content/backend/permissions/request-security' }],
  },
  crypto: {
    id: 'crypto',
    name: '字段加密与换钥',
    href: '/content/shared/sign',
    links: [
      { label: '请求安全 · 字段信封', href: '/content/backend/permissions/request-security' },
    ],
  },
  qr: {
    id: 'qr',
    name: '扫码登录（login intent）',
    href: '/content/flows/auth-login#web-auth-flows',
    links: [
      {
        label: 'QR / device intent 逐码目录',
        href: '/content/backend/permissions/error-codes#login-intent-codes',
      },
    ],
  },
  'device-intent': {
    id: 'device-intent',
    name: '设备一键登录（desktop loopback）',
    href: '/content/flows/auth-login#web-auth-flows',
    links: [
      {
        label: 'QR / device intent 逐码目录',
        href: '/content/backend/permissions/error-codes#login-intent-codes',
      },
    ],
  },
  login: {
    id: 'login',
    name: '登录与账号准入',
    href: '/content/flows/auth-login',
    links: [{ label: '登录与账号域', href: '/content/backend/permissions/login-account' }],
  },
  session: {
    id: 'session',
    name: '会话与刷新',
    href: '/content/backend/permissions/token-session',
    links: [{ label: '会话终态原因', href: '/content/flows/auth-interactions#session-end' }],
  },
  mfa: {
    id: 'mfa',
    name: 'MFA 多因素认证',
    href: '/content/flows/auth-interactions#mfa',
    links: [{ label: 'MFA 因子与证明链', href: '/content/backend/permissions/mfa' }],
  },
  cap: {
    id: 'cap',
    name: 'CAP 人机验证',
    href: '/content/shared/capjs',
    links: [
      { label: '40117 CAP 刷新失败回退', href: '/content/flows/auth-interactions#cap-40117' },
    ],
  },
  'step-up': {
    id: 'step-up',
    name: '敏感操作二次验证（step-up）',
    href: '/content/flows/auth-interactions#step-up',
    links: [
      {
        label: '请求安全 · sensitive verify',
        href: '/content/backend/permissions/request-security',
      },
    ],
  },
  sign: {
    id: 'sign',
    name: '请求签名（v3 / v3-pre）',
    href: '/content/shared/sign',
    links: [
      {
        label: '签名 / 会话密钥逐码语义',
        href: '/content/backend/permissions/error-codes#catalog',
      },
      { label: '设备与请求安全', href: '/content/backend/permissions/request-security' },
    ],
  },
  permissions: {
    id: 'permissions',
    name: '权限与角色',
    href: '/content/backend/permissions/authorization',
    links: [
      {
        label: '易混码辨析：40105 / 40106',
        href: '/content/backend/permissions/error-codes#no-permission-vs-no-role',
      },
    ],
  },
  admission: {
    id: 'admission',
    name: '账号域与端准入',
    href: '/content/backend/permissions/error-codes#disambiguation',
    links: [
      {
        label: '40121 / 40122 易混辨析',
        href: '/content/backend/permissions/error-codes#client-mismatch-vs-not-allowed',
      },
    ],
  },
  access: {
    id: 'access',
    name: '访问守卫与风控',
    href: '/content/backend/modules/security',
    links: [
      {
        label: '请求安全 · 风控与 guard 链',
        href: '/content/backend/permissions/request-security',
      },
    ],
  },
  device: {
    id: 'device',
    name: '设备禁用 / 锁定',
    href: '/content/flows/device-banned',
    links: [{ label: '设备身份与设备锁', href: '/content/shared/device' }],
  },
  'account-lock': {
    id: 'account-lock',
    name: '账号锁定',
    href: '/content/flows/auth-interactions#account-lock',
    links: [{ label: '登录与账号域', href: '/content/backend/permissions/login-account' }],
  },
  wechat: {
    id: 'wechat',
    name: '微信小程序登录（legacy）',
    href: '/content/backend/permissions/error-codes#wechat-codes',
    links: [],
  },
  'rate-limit': {
    id: 'rate-limit',
    name: '限流与退避',
    href: '/content/errors/matrix',
    links: [
      { label: '42901 触发维度与 meta', href: '/content/backend/permissions/error-codes#catalog' },
    ],
  },
  server: {
    id: 'server',
    name: '服务端异常与可用性',
    href: '/content/errors/matrix',
    links: [],
  },
  'not-found': {
    id: 'not-found',
    name: '资源与路由未找到',
    href: '/content/errors/matrix',
    links: [],
  },
}

/** 主流程归属；顺序即生成器输出顺序（按码值升序） */
const FLOW_CODES: Readonly<Record<string, readonly string[]>> = {
  success: ['20000'],
  request: ['40000', '40001', '40002', '40003', '40099'],
  crypto: ['40011', '40012'],
  qr: ['40050', '40051', '40052', '40053', '40054', '40055', '40056', '40057'],
  'device-intent': ['40060', '40061', '40062', '40063', '40064', '40065', '40066'],
  login: ['40103', '40104', '40107', '40108'],
  session: ['40100', '40101', '40102', '40109', '40110', '40120', '40121', '40123', '40124'],
  mfa: ['40114', '40115'],
  cap: ['40111', '40116', '40117'],
  'step-up': ['40119'],
  sign: ['40112', '40113', '40125', '40126', '40127', '40128', '40129'],
  permissions: ['40105', '40106', '40300'],
  admission: ['40122', '40137'],
  access: [
    '40600',
    '40601',
    '40602',
    '40603',
    '40604',
    '40608',
    '40609',
    '40610',
    '40666',
    '40667',
  ],
  device: ['40605', '40606', '40607'],
  'account-lock': ['40118'],
  wechat: ['40131', '40132', '40133', '40134', '40135', '40136'],
  'rate-limit': ['42900', '42901'],
  server: [
    '40800',
    '50000',
    '50001',
    '50002',
    '50003',
    '50300',
    '50301',
    '50302',
    '50303',
    '50400',
    '50500',
  ],
  'not-found': ['40400', '40401', '40402'],
}

export const CODE_FLOW: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(FLOW_CODES).flatMap(([flowId, codes]) => codes.map((code) => [code, flowId])),
)

export function getErrorFlow(flowId: string): ErrorFlow | undefined {
  return ERROR_FLOWS[flowId]
}
