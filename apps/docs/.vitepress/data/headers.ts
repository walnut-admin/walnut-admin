/**
 * 请求头 / 响应头字典（WHeader popover）。
 *
 * 口径：只收现行稳定文档（backend/frontend/shared/flows/errors/testing/monorepo/start）里实际出现的头；
 * 语义取自 shared/sign.md、backend/modules/security.md、backend/permissions/request-security.md、
 * token-session.md、shared/device.md、shared/capjs.md。legacy / archive 专属头（X-Sign-Mode、X-Sign-Key-Id 等）不收。
 * 新增 / 改协议头时同步本表；链接由 `plugins/__tests__/doc-interactions.test.ts` 逐条校验存在。
 */

export type HeaderDirection = 'request' | 'response' | 'both'

export interface HeaderLink {
  label: string
  href: string
}

export interface HeaderEntry {
  /** 规范大小写名称（匹配大小写不敏感） */
  name: string
  direction: HeaderDirection
  summary: string
  /** 补充边界 / 常见误区（可选） */
  detail?: string
  links: readonly HeaderLink[]
}

export const HEADER_DIRECTION_LABELS: Readonly<Record<HeaderDirection, string>> = {
  request: '请求头',
  response: '响应头',
  both: '请求 / 响应',
}

export const HEADERS: readonly HeaderEntry[] = [
  {
    name: 'X-Sign-Version',
    direction: 'request',
    summary:
      '请求签名版本门：只接受 `3`；缺失、`2`、`1`、`4`、`02` 或未知值 → 40112（先判版本，不消费 nonce）。',
    detail: '没有 v2 / v1 请求验签、没有版本模式开关，也没有 v2 回退；40129 只是 reserved。',
    links: [
      { label: '签名与加密体系', href: '/content/shared/sign' },
      { label: '签名逐码语义', href: '/content/backend/permissions/error-codes#catalog' },
    ],
  },
  {
    name: 'X-Sign',
    direction: 'request',
    summary:
      'v3 / v3-pre 请求签信封：`v3.<kid>.<sig>`（ES256）；已认证用 `sk1-` 会话 key，未登录 / MFA-pending 的 admin·desktop 用 `pk1-` pre-auth key。',
    detail:
      'canonical 11 字段：method / path / query / contentType / bodySha256Hex / timestamp / nonce / kid / sid / ticketId / ua（v3-pre 用 deviceId 代 sid）。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
  },
  {
    name: 'X-Sign-Ticket',
    direction: 'request',
    summary:
      '一次性 step-up ticket（约 45s，`st_…`）：40119 → 敏感验证 → 重放原请求时携带；`ticketId` 进入 canonical，Sensitive 守卫原子消费。',
    detail: '它是授权凭证、不是密钥；不存在设备级 `SIGN_TICKET` cookie。',
    links: [
      { label: '40119 关键交互', href: '/content/flows/auth-interactions#step-up' },
      { label: '签名与加密体系', href: '/content/shared/sign' },
    ],
  },
  {
    name: 'X-Timestamp',
    direction: 'request',
    summary:
      '请求签名时间戳（毫秒）：进入 v3 / v3-pre canonical；时间窗越界（past 120s / future 60s）→ 40113。',
    links: [
      { label: '签名与加密体系', href: '/content/shared/sign' },
      { label: '设备与请求安全', href: '/content/backend/permissions/request-security' },
    ],
  },
  {
    name: 'X-Nonce',
    direction: 'request',
    summary:
      '一次性随机数（32 hex）：进入请求 canonical 防重放，也被响应签 raw 绑定；缺失时由 runtime 补发（sign-free 也补）。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
  },
  {
    name: 'X-Response-Sign-Version',
    direction: 'request',
    summary: '客户端恒发的响应签版本头：固定 `3`；没有客户端响应签模式或 accept 参数。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
  },
  {
    name: 'X-Response-Sign',
    direction: 'response',
    summary:
      '唯一响应签信封 `resp-v3`：`v3.<e-epoch>.<64hex>`；HMAC 绑定 METHOD + 归一化 path + request nonce + status + 响应体 SHA-256。',
    detail: '强制层缺头或任何验签失败一律 40099（fail-closed，不 refresh / 不清态 / 不重试）。',
    links: [
      { label: '签名与加密体系', href: '/content/shared/sign' },
      { label: '设备与请求安全', href: '/content/backend/permissions/request-security' },
    ],
  },
  {
    name: 'X-Cap-Token',
    direction: 'request',
    summary:
      'CAP token 的 header 传输通道：cookie 优先 → `X-Cap-Token` 回落（仅具备 CAP 能力 / 声明端有效且设备可信的载体）；token 一次性。',
    links: [
      { label: 'Cap.js 人机验证', href: '/content/shared/capjs' },
      { label: '设备与请求安全', href: '/content/backend/permissions/request-security' },
    ],
  },
  {
    name: 'X-Device-Id',
    direction: 'request',
    summary:
      '原生端（miniapp / mobile-app）回落传递设备 id 的 header；浏览器 / 桌面壳读签名 `DEVICE_ID` cookie。',
    detail: '形态必须是 `d1_` + 32 位小写 hex；缺失或非法 → 40605。',
    links: [
      { label: '设备身份与设备锁', href: '/content/shared/device' },
      { label: '设备与请求安全', href: '/content/backend/permissions/request-security' },
    ],
  },
  {
    name: 'X-Client-Type',
    direction: 'request',
    summary:
      '客户端类型声明（admin-web / admin-desktop / mobile-app / miniapp）：header → body.clientType → query → 默认 admin-web。',
    detail: '自报只能更严格、不能放宽；Desktop 壳会把自报纠正为 admin-desktop。',
    links: [{ label: 'Token 与会话', href: '/content/backend/permissions/token-session' }],
  },
  {
    name: 'X-Refresh-Token',
    direction: 'request',
    summary:
      '原生端（miniapp / mobile-app）用 header 传 RT；也可走 body.refreshToken。浏览器 / 桌面壳只用 HttpOnly `RT_JTI` cookie。',
    links: [{ label: 'Token 与会话', href: '/content/backend/permissions/token-session' }],
  },
  {
    name: 'X-Language',
    direction: 'request',
    summary:
      '语言覆盖头：优先于 `Accept-Language` 的 BCP47 归一（`X-Language` / `?xl=` 仍优先）；邮件等残余路径仍读原始头。',
    links: [{ label: 'Auth 模块', href: '/content/backend/modules/auth' }],
  },
  {
    name: 'X-Forwarded-For',
    direction: 'request',
    summary:
      '真实客户端 IP 来源（`realIp` 首 header 优先）。部署强约束：生产 nginx 必须用 `$remote_addr` 覆盖而非追加，只信任受控代理。',
    links: [
      { label: '后端配置', href: '/content/backend/configuration' },
      { label: '安全 guard 链与风控', href: '/content/backend/modules/security' },
    ],
  },
  {
    name: 'X-Real-IP',
    direction: 'request',
    summary:
      '反向代理转发的客户端 IP；与 `X-Forwarded-For` 一起由 nginx 以 `$remote_addr` 覆盖写入，用于 IP 风控 / 限流。',
    links: [
      { label: '后端配置', href: '/content/backend/configuration' },
      { label: '安全 guard 链与风控', href: '/content/backend/modules/security' },
    ],
  },
  {
    name: 'X-Fingerprint',
    direction: 'request',
    summary:
      '客户端自报的浏览器指纹头；只作风控特征，不参与设备身份派生（设备 id 由服务端随机签发）。',
    links: [
      { label: '设备身份与设备锁', href: '/content/shared/device' },
      { label: '安全 guard 链与风控', href: '/content/backend/modules/security' },
    ],
  },
  {
    name: 'X-IP',
    direction: 'response',
    summary:
      '`IpMiddleware` 写出的真实 IP 头；所有 IP 维度风控（黑名单、throttle tracker）都信任它。',
    links: [{ label: '安全 guard 链与风控', href: '/content/backend/modules/security' }],
  },
  {
    name: 'X-Content-Type-Options',
    direction: 'response',
    summary: '安全响应头（nginx / 部署门禁要求存在）；CI 只校头名存在、不逐字比较取值。',
    links: [{ label: 'CI/CD 与部署后校验', href: '/content/monorepo/ci-cd' }],
  },
  {
    name: 'X-Frame-Options',
    direction: 'response',
    summary: '安全响应头（nginx / 部署门禁要求存在）；用于防点击劫持，CI 同样只校头名存在。',
    links: [{ label: 'CI/CD 与部署后校验', href: '/content/monorepo/ci-cd' }],
  },
  {
    name: 'Authorization',
    direction: 'request',
    summary:
      '访问令牌：`Authorization: Bearer <AT>`。AT 是携带 sid / realm / ct / av 的短时 JWT，每请求查 `AUTH:SESSIONS` 会话键。',
    detail: '查无会话 / 过期 → 40101；av 落后 → 40120；三端与端点声明不一致 → 40121。',
    links: [
      { label: 'Token 与会话', href: '/content/backend/permissions/token-session' },
      { label: '安全 guard 链与风控', href: '/content/backend/modules/security' },
    ],
  },
  {
    name: 'Content-Type',
    direction: 'both',
    summary:
      '请求体 / 响应的 media type。请求签 canonical 绑定请求的 contentType（归一化后），响应体按端点返回 JSON / 文本等类型。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
  },
  {
    name: 'Cache-Control',
    direction: 'response',
    summary:
      '响应缓存指令：签名响应带 `no-store`；验证码、备用码、审计等敏感响应同样要求 `no-store`。',
    links: [
      { label: '签名与加密体系', href: '/content/shared/sign' },
      { label: 'MFA 因子与证明链', href: '/content/backend/permissions/mfa' },
    ],
  },
  {
    name: 'User-Agent',
    direction: 'request',
    summary:
      'v3 / v3-pre canonical 的 `ua` 字段：签名原文里的 UA 必须与实际请求头逐字一致；也用于设备类型推导与风控。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
  },
  {
    name: 'Cookie',
    direction: 'request',
    summary:
      'Cookie 通道：`DEVICE_ID`（签名设备身份）、`RT_JTI`（HttpOnly 刷新令牌）、`CAPJS_TOKEN`（CAP token，cookie 优先）。',
    links: [
      { label: '设备身份与设备锁', href: '/content/shared/device' },
      { label: 'Token 与会话', href: '/content/backend/permissions/token-session' },
      { label: 'Cap.js 人机验证', href: '/content/shared/capjs' },
    ],
  },
  {
    name: 'Set-Cookie',
    direction: 'response',
    summary:
      '服务端下发 / 续期 cookie：`DEVICE_ID`（30 天 + 80% 窗口滑动续期）、`RT_JTI`、`CAPJS_TOKEN` 等。',
    links: [
      { label: '设备身份与设备锁', href: '/content/shared/device' },
      { label: 'Token 与会话', href: '/content/backend/permissions/token-session' },
    ],
  },
]

const BY_NAME = new Map(HEADERS.map((entry) => [entry.name.toLowerCase(), entry]))

/** 大小写不敏感；未知头返回 undefined（组件降级为普通 code）。 */
export function getHeader(name: string | null | undefined): HeaderEntry | undefined {
  if (!name) return undefined
  return BY_NAME.get(name.trim().toLowerCase())
}

export function isKnownHeader(name: string | null | undefined): boolean {
  return getHeader(name) !== undefined
}
