/**
 * 专业术语字典（WTerm popover）。
 *
 * 口径：从 shared/sign.md、shared/opaque.md、shared/capjs.md、shared/device.md、
 * backend/permissions/{mfa,token-session,data-scope}.md、flows/* 与 monorepo/glossary.md 提炼；
 * 只写现行事实，不外推。`auto: true` 的词参与 markdown 自动增强（长词优先），
 * `auto: false` 的高频泛词（realm / ticket / AT / RT）只支持手动 `<WTerm id="..." />`，避免通篇下划线。
 * 链接由 `plugins/__tests__/doc-interactions.test.ts` 逐条校验存在。
 */

export interface TermLink {
  label: string
  href: string
}

export interface TermEntry {
  id: string
  /** 规范名（popover 标题；手动使用时的触发文字） */
  label: string
  /** 自动匹配的别名（大小写敏感；命中哪段就显示哪段原文） */
  aliases: readonly string[]
  summary: string
  links: readonly TermLink[]
  auto: boolean
}

export const TERMS: readonly TermEntry[] = [
  {
    id: 'aes-key',
    label: 'AES key',
    aliases: ['aesKey', 'AES key', 'aes-key'],
    summary:
      '设备因子密钥：服务端用设备 RSA 公钥以 RSA-OAEP 包裹下发，客户端设备私钥解出、仅存内存；只用于响应签 `kResp` / `kRespDevice` 的 HKDF 派生，不是业务加密 key。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'session-key',
    label: 'session key',
    aliases: ['sessionKey', 'session key', '会话 key'],
    summary:
      '登录时由客户端与服务端共同得到的会话密钥（服务端只存 SHA-256 哈希）；只作响应签 `kResp` 的 HKDF ikm，不参与请求签名，refresh / MFA 不重发。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'export-key',
    label: 'exportKey',
    aliases: ['exportKey'],
    summary:
      '客户端独占的加密根：OPAQUE 来自 `finishOpaqueLogin().exportKey`，其他登录方式本地 CSPRNG；预留本地加密 / vault，不参与任何签名，服务端不知道。',
    links: [
      { label: '签名与加密体系', href: '/content/shared/sign' },
      { label: 'OPAQUE 认证', href: '/content/shared/opaque' },
    ],
    auto: true,
  },
  {
    id: 'sk1',
    label: 'sk1-（会话 P-256）',
    aliases: ['sk1-'],
    summary:
      '会话 P-256 请求签名密钥：登录（含 MFA）完成后客户端生成，每 `sid` 一把，私钥只在客户端、服务端只存 SPKI；用于 v3 已登录请求签名（ES256）。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'pk1',
    label: 'pk1-（pre-auth P-256）',
    aliases: ['pk1-'],
    summary:
      '设备级 pre-auth P-256 密钥：admin-web / admin-desktop 生成，用于 v3-pre（未登录 / MFA-pending）请求签名；未登录的 miniapp / mobile 没有它。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'cap',
    label: 'CAP',
    aliases: ['CAP'],
    summary:
      'cap.js 人机验证闸门：Web 交互弹窗；miniapp / mobile 静默自动求解（WASM PoW）；token 走签名 cookie 或 `X-Cap-Token`，由 CapGuard 校验。',
    links: [
      { label: 'Cap.js 人机验证', href: '/content/shared/capjs' },
      { label: '40117 CAP 刷新失败回退', href: '/content/flows/auth-interactions#cap-40117' },
    ],
    auto: true,
  },
  {
    id: 'opaque',
    label: 'OPAQUE',
    aliases: ['OPAQUE'],
    summary:
      'PAKE 密码认证协议（RFC 9807）：口令不出客户端，经 start / finish 握手完成认证；本仓统一 `opaque-v1`，覆盖四端（miniapp 经 WXWebAssembly）。',
    links: [{ label: 'OPAQUE 认证', href: '/content/shared/opaque' }],
    auto: true,
  },
  {
    id: 'mfa',
    label: 'MFA',
    aliases: ['MFA'],
    summary:
      '多因素认证：在 AT 之外再验 TOTP / 备用码 / WebAuthn；40114 = 尚未配置，40115 = 尚未证明；已登录非 visitor 默认强制。',
    links: [
      { label: 'MFA 因子与证明链', href: '/content/backend/permissions/mfa' },
      { label: '40114 / 40115 落点', href: '/content/flows/auth-interactions#mfa' },
    ],
    auto: true,
  },
  {
    id: 'totp',
    label: 'TOTP',
    aliases: ['TOTP'],
    summary:
      '基于时间的一次性 6 位码（30s 步长）；服务端保存加密 secret 与备用码，验证带时间步防重放，备用码不能授予 trusted device。',
    links: [{ label: 'MFA 因子与证明链', href: '/content/backend/permissions/mfa' }],
    auto: true,
  },
  {
    id: 'webauthn',
    label: 'WebAuthn',
    aliases: ['WebAuthn'],
    summary: '基于公钥凭证的第二因子：注册保存凭证公钥，验证校验断言（origin / rpID / counter）。',
    links: [{ label: 'MFA 因子与证明链', href: '/content/backend/permissions/mfa' }],
    auto: true,
  },
  {
    id: 'device-identity',
    label: 'device identity（设备身份）',
    aliases: ['device identity', 'deviceIdentity', '设备身份'],
    summary:
      '服务端随机签发的设备身份（`d1_` + 32 位小写 hex）；浏览器经签名 `DEVICE_ID` cookie，原生端经 `x-device-id`；浏览器指纹只作风控特征，不参与身份派生。',
    links: [
      { label: '设备身份与设备锁', href: '/content/shared/device' },
      { label: '设备与请求安全', href: '/content/backend/permissions/request-security' },
    ],
    auto: true,
  },
  {
    id: 'replay',
    label: 'replay（重放）',
    aliases: ['replay'],
    summary:
      '重放：同一 nonce / RT jti / ticket 被再次提交；服务端用 nonce 缓存、RT reuse detection（40124）、一次性 ticket 原子消费来拒绝。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'pop',
    label: 'PoP（Proof of Possession）',
    aliases: ['PoP'],
    summary:
      '用设备私钥对 challenge 签名，证明持有对应私钥；用于设备公钥登记、pre-auth P-256 登记与换钥时的旧钥 proof。',
    links: [
      { label: '签名与加密体系', href: '/content/shared/sign' },
      { label: '设备身份与设备锁', href: '/content/shared/device' },
    ],
    auto: true,
  },
  {
    id: 'nonce',
    label: 'nonce',
    aliases: ['nonce'],
    summary:
      '一次性随机数：进入 v3 / v3-pre 请求 canonical 防重放；响应签 raw 也绑定 request nonce；缺失时由 runtime 补发。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'canonical',
    label: 'canonical（签名原文）',
    aliases: ['canonical'],
    summary:
      '服务端按固定字段顺序重建的待签字符串（v3 为 11 字段，v3-pre 首行改 `v3-pre`、用 deviceId 代 sid）；客户端与服务端必须逐字一致，否则 40126。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'hkdf',
    label: 'HKDF',
    aliases: ['HKDF'],
    summary:
      'HKDF 密钥派生：`kResp` = HKDF(SHA256(sessionKey), aesKey, 域串)，`kRespDevice` 由 aesKey 派生；域字符串分域，不得混用。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'kresp',
    label: 'kResp / kRespDevice',
    aliases: ['kRespDevice', 'kResp'],
    summary:
      '响应签 HMAC 密钥：`kResp` 由 sessionKey + aesKey 经 HKDF 派生（v3 会话）；`kRespDevice` 由 aesKey 派生（v3-pre / sign-free 白名单）。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'resp-v3',
    label: 'resp-v3',
    aliases: ['resp-v3'],
    summary:
      '唯一响应签信封：`X-Response-Sign: v3.<e-epoch>.<64hex>`；HMAC 绑定 METHOD + 归一化 path + request nonce + status + 响应体 SHA-256；验签失败 fail-closed 40099。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'v3-pre',
    label: 'v3-pre',
    aliases: ['v3-pre'],
    summary:
      '未登录 / MFA-pending 的 admin·desktop 请求签路径：`X-Sign: v3.<pk1-kid>.<sig>`，canonical 首行 `v3-pre`、用 deviceId 代 sid。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'device-rsa',
    label: '设备 RSA',
    aliases: ['设备 RSA', 'device RSA'],
    summary:
      '设备级 RSA 密钥：客户端生成、私钥留本地（约 30 天）；用于 PoP、RSA-OAEP 包裹 `aesKey`、解少量字段密文，不用于请求签名。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'step-up',
    label: 'step-up',
    aliases: ['step-up'],
    summary:
      '敏感操作二次验证：40119 → VerifyAuth 弹窗 / step-up 页 → 换一次性约 45s 的 `X-Sign-Ticket` → 携带它重放原请求一次。',
    links: [{ label: '40119 关键交互', href: '/content/flows/auth-interactions#step-up' }],
    auto: true,
  },
  {
    id: 'mfa-pending',
    label: 'MFA-pending',
    aliases: ['MFA-pending'],
    summary:
      '已发 AT、MFA 未完成且尚无 `sk1-` 的会话状态；admin / desktop 可凭服务端状态用 `pk1-` 的 v3-pre 完成 MFA 收尾（窗口有界且不信任 claim）。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: true,
  },
  {
    id: 'otp',
    label: 'OTP',
    aliases: ['OTP'],
    summary:
      '一次性验证码（邮箱 / 手机）：app realm 的主要登录通道之一；带冷却、标识 / IP / 设备维度限流与失败锁。',
    links: [{ label: '登录认证全流程', href: '/content/flows/auth-login' }],
    auto: true,
  },
  {
    id: 'jwt',
    label: 'JWT',
    aliases: ['JWT'],
    summary:
      'JSON Web Token：AT / RT 都是 JWT；AT 带 `sid` / `realm` / `ct` / `av` 且每请求查会话键，RT payload 只含 `jti` / `sid`。',
    links: [{ label: 'Token 与会话', href: '/content/backend/permissions/token-session' }],
    auto: true,
  },
  {
    id: 'rls',
    label: 'RLS（行级安全）',
    aliases: ['RLS'],
    summary:
      'PostgreSQL Row-Level Security：数据权限的第二层硬上限 —— 同一事务内把数据范围描述符写进 PG GUC，RLS 策略按 mode 放行或拒绝；应用层谓词与 RLS 双保险、都 fail-closed。',
    links: [{ label: '数据权限', href: '/content/backend/permissions/data-scope' }],
    auto: true,
  },
  {
    id: 'sign-recovery',
    label: 'sign recovery（签名自愈）',
    aliases: ['sign recovery', '签名自愈'],
    summary:
      '签名材料失效（40112 / 40113 / 40125 / 40126 / 40128 等）时由 `@walnut/request` 按预算重新握手 / 重签后重放；通常静默无 UI。',
    links: [
      { label: 'v3 真实错误码补充', href: '/content/flows/auth-interactions#v3-errors' },
      { label: '签名与加密体系', href: '/content/shared/sign' },
    ],
    auto: true,
  },
  {
    id: 'boundary-tag',
    label: 'boundary tag',
    aliases: ['boundary tag'],
    summary:
      '各包 workspace 级 `turbo.json` 声明的三轴标签（kind-* / platform-* / layer-*），由 `turbo boundaries` 按 allow / deny 矩阵强制依赖方向。',
    links: [{ label: '术语表', href: '/content/monorepo/glossary' }],
    auto: true,
  },
  {
    id: 'frozen-corpus',
    label: '冻结语料',
    aliases: ['冻结语料'],
    summary:
      'content/archive/ 与 content/industry-research/：有意保留当时样子的历史文档，不参与死链、路径引用、代码块校验。',
    links: [{ label: '术语表', href: '/content/monorepo/glossary' }],
    auto: true,
  },
  {
    id: 'realm',
    label: 'realm（账号域）',
    aliases: ['realm'],
    summary:
      '账号域：`admin`（管理端）或 `app`（移动端 / 小程序）；由账号 `user.realm` 决定，登录不再带 realm；跨域冲突走 40137，策略收窄 / 端不允许走 40122。',
    links: [
      {
        label: '40121 / 40122 易混辨析',
        href: '/content/backend/permissions/error-codes#client-mismatch-vs-not-allowed',
      },
    ],
    auto: false,
  },
  {
    id: 'ticket',
    label: 'ticket（一次性票据）',
    aliases: ['ticket'],
    summary:
      '一次性票据：`X-Sign-Ticket`（step-up，约 45s）或 MFA 收尾 ticket（120s）；消费即焚，不是密钥。',
    links: [{ label: '签名与加密体系', href: '/content/shared/sign' }],
    auto: false,
  },
  {
    id: 'access-token',
    label: 'AT（Access Token）',
    aliases: ['AT', 'Access Token', 'access token'],
    summary:
      '短时 JWT，走 `Authorization: Bearer`；带 `sid` / `av` / `realm` / `ct`，每次请求查会话键，查无 → 40101。',
    links: [{ label: 'Token 与会话', href: '/content/backend/permissions/token-session' }],
    auto: false,
  },
  {
    id: 'refresh-token',
    label: 'RT（Refresh Token）',
    aliases: ['RT', 'Refresh Token', 'refresh token'],
    summary:
      '长时 JWT，payload 只含 `{ jti, sid }`；每次刷新 revoke-and-insert 轮换，宽限期外重放旧 jti 触发 40124。',
    links: [{ label: 'Token 与会话', href: '/content/backend/permissions/token-session' }],
    auto: false,
  },
]

const BY_ID = new Map(TERMS.map((entry) => [entry.id, entry]))

export function getTerm(id: string | null | undefined): TermEntry | undefined {
  if (!id) return undefined
  return BY_ID.get(id.trim())
}

export function getAutoTerms(): readonly TermEntry[] {
  return TERMS.filter((entry) => entry.auto)
}

/** 自动匹配用：所有别名 + 所属 term；按别名长度降序（长词优先）。 */
export function getAutoTermAliases(): readonly { alias: string; term: TermEntry }[] {
  const rows: { alias: string; term: TermEntry }[] = []
  for (const term of TERMS) {
    if (!term.auto) continue
    for (const alias of term.aliases) rows.push({ alias, term })
  }
  return rows.sort((a, b) => b.alias.length - a.alias.length)
}
