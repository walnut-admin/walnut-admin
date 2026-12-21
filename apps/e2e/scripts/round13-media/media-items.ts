/**
 * 影像策展清单（唯一手写来源）——`build-media-index.ts` 据此校验文件、算 hash、汇总覆盖矩阵。
 * 每个条目必须对应真实截图；未采集用 `status: 'not-captured'` 并在文档站「未采集清单」说明原因。
 * LINK: apps/docs/src/zh-CN/content/errors/evidence.md
 */

export type MediaSurface = 'web-desktop' | 'miniapp' | 'mobile'
export type MediaStatus = 'captured' | 'pending' | 'not-captured'
/**
 * 影像来源：真实触发 / 真实请求上注入 canonical 错误壳（UI 链路真实）/ 页面渲染直达 /
 * real-tampered（真实 v3 签名响应在传输中被测试代理篡改/去签 → 客户端真实验签 40099；不是 canonical 注入）。
 */
export type MediaSource = 'real' | 'injected-response' | 'page-render' | 'real-tampered'

export interface MediaItem {
  id: string
  surface: MediaSurface
  coversSurfaces: string[]
  kind: 'flow' | 'error' | 'drill' | 'not-applicable'
  code: number | null
  flow: string
  step: string
  evidenceType: 'screenshot' | 'video' | 'network' | 'console' | 'text'
  files: string[]
  video: string | null
  caption: string
  behavior: string
  redaction: string[]
  requiresUI: boolean
  status: MediaStatus
  source: MediaSource
  capturedAt: string
  sourceRun: string
}

const REDACTED = [
  '无 token/密码/验证码',
  '测试账号（root/admin）',
  '无完整 deviceId',
  '无真实邮箱手机',
]

function flow(
  id: string,
  surface: MediaSurface,
  flowName: string,
  step: string,
  files: string[],
  caption: string,
  options: {
    covers?: string[]
    capturedAt?: string
    sourceRun?: string
    behavior?: string
    code?: number | null
    kind?: 'flow' | 'error'
    source?: MediaSource
  } = {},
): MediaItem {
  const covers =
    options.covers ??
    (surface === 'web-desktop'
      ? ['admin', 'desktop']
      : surface === 'miniapp'
        ? ['miniapp']
        : ['mobile'])
  return {
    id,
    surface,
    coversSurfaces: covers,
    kind: options.kind ?? 'flow',
    code: options.code ?? null,
    flow: flowName,
    step,
    evidenceType: 'screenshot',
    files,
    video: null,
    caption,
    behavior: options.behavior ?? '真实运行端截图（登录认证流程）',
    redaction: REDACTED,
    requiresUI: true,
    status: 'captured',
    source: options.source ?? 'real',
    capturedAt: options.capturedAt ?? '2026-12-21T00:20:00+08:00',
    sourceRun: options.sourceRun ?? 'round12-v3-full',
  }
}

const R12 = '2026-12-21T00:20:00+08:00'
const EXPAND_AT = '2026-12-21T02:20:00+08:00'
const FINAL_AT = '2026-12-21T03:30:00+08:00'

/**
 * Web 全局 toast 批量注入（source=injected-response）。
 * 每个码对应同一个真实 `/system/user/list` 请求 + canonical 错误壳；UI 链路（request → error-presentation
 * → WMessage）是真实的，**不是**静态页面/测试替身。文案来自服务端 `zh_CN/response.json`。
 */
const TOAST_COPY: Array<[number, string]> = [
  [40000, '请求参数错误'],
  [40001, '数据已存在'],
  [40002, '无效的资源ID'],
  [40003, '配置已被他人修改，请刷新后重试'],
  [40099, '通用请求参数错误'],
  [40104, '账号被禁止登录'],
  [40105, '无访问权限'],
  [40106, '无角色权限'],
  [40107, '第三方认证失败'],
  [40108, '系统已禁止注册'],
  [40122, '当前登录入口不支持该客户端类型'],
  [40128, '签名登记校验失败，请重新获取挑战后重试'],
  [40131, '微信登录凭证无效或已过期，请重新登录'],
  [40132, '微信拒绝了本次登录，请稍后重试或联系客服'],
  [40133, '微信或手机号绑定冲突，请按提示换绑或联系客服'],
  [40134, '需要先完成手机号验证'],
  [40135, '登录票据已失效，请重新发起微信登录'],
  [40136, '该手机号已用于管理端账号，请使用管理端或联系管理员'],
  [40137, '该手机号或邮箱属于另一账号域，请在对应客户端登录，或联系管理员。'],
  [40300, '禁止访问'],
  [40400, '资源未找到'],
  [40401, '数据未找到'],
  [40609, '检测到可疑请求'],
  [40610, '路径被拒绝'],
  [40667, '风控服务不可用，请稍后重试'],
  [42901, '接口限流'],
  [50000, '服务器内部错误'],
  [50001, '数据库错误'],
  [50002, '缓存错误'],
  [50300, '服务不可用'],
  [50301, '接口不可用'],
  [50302, '依赖服务不可用'],
]

const TOAST_INJECTION_ITEMS: MediaItem[] = TOAST_COPY.map(([code, msg]) =>
  flow(
    `wd-toast-${code}`,
    'web-desktop',
    'toast-injected',
    `toast-${code}`,
    [`web-desktop/errors/toast-${code}.png`],
    `Web：${code} ${msg}（真实请求注入 canonical 错误壳 → 全局 toast）`,
    {
      kind: 'error',
      code,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-web',
      behavior: `injected-response：真实 POST /system/user/list → error-presentation → 全局 toast（${msg}）`,
      source: 'injected-response',
    },
  ),
)

const RAW_ITEMS: MediaItem[] = [
  // ── Round12 真实登录 / MFA / 首页 / 签名恢复（复用） ──────────────────────────────
  flow(
    'wd-flow-login-data',
    'web-desktop',
    'login',
    'data-page',
    ['web-desktop/flows/login/03-data-page.png'],
    'Web：登录后进入受保护数据页（Round12 v3-full，web/off）',
    { capturedAt: R12 },
  ),
  flow(
    'wd-flow-login-relogin',
    'web-desktop',
    'login',
    'after-relogin',
    ['web-desktop/flows/login/04-after-relogin.png'],
    'Web：登出后重登回首页（Round12 v3-full，web/off）',
    { capturedAt: R12 },
  ),
  flow(
    'wd-flow-login-desktop-home',
    'web-desktop',
    'login',
    'desktop-shell-home',
    ['web-desktop/flows/login/desktop-shell-home.png'],
    'Desktop 壳：真 Electron 内 UI 登录后首页（Round12，admin-desktop）',
    { capturedAt: R12 },
  ),
  flow(
    'wd-flow-login-desktop-data',
    'web-desktop',
    'login',
    'desktop-shell-data',
    ['web-desktop/flows/login/desktop-shell-data.png'],
    'Desktop 壳：壳内 /system/user 数据页（Round12，loopback 代理）',
    { capturedAt: R12 },
  ),
  flow(
    'mp-flow-login-page',
    'miniapp',
    'login',
    'login-page',
    ['miniapp/flows/login/01-login.png'],
    'miniapp：登录页（真 DevTools + 当前 HEAD 构建；验证码 / 密码登录）',
    { capturedAt: '2026-12-21T01:36:00+08:00', sourceRun: 'round13-media-miniapp' },
  ),
  flow(
    'mp-flow-login-mfa',
    'miniapp',
    'login',
    'mfa-step',
    ['miniapp/flows/login/02-mfa-step.png'],
    'miniapp：MFA 步骤（TOTP / 备用码；真 DevTools）',
    { capturedAt: '2026-12-21T01:36:00+08:00', sourceRun: 'round13-media-miniapp' },
  ),
  flow(
    'mp-flow-login-home',
    'miniapp',
    'login',
    'home',
    ['miniapp/flows/login/03-home.png'],
    'miniapp：登录成功后的首页（真 DevTools）',
    { capturedAt: '2026-12-21T01:36:00+08:00', sourceRun: 'round13-media-miniapp' },
  ),
  flow(
    'mp-flow-sign-recovery-mfa',
    'miniapp',
    'sign-recovery',
    'inline-mfa',
    ['miniapp/flows/login/04-sign-recovery-mfa.png'],
    'miniapp：旧签名密钥丢失 → pages/sign-recovery 内联 MFA（Round12 R2-B）',
    { capturedAt: R12 },
  ),
  flow(
    'mp-flow-sign-recovery-done',
    'miniapp',
    'sign-recovery',
    'done',
    ['miniapp/flows/login/05-sign-recovery-done.png'],
    'miniapp：安全重置并重新登记完成（Round12 R2-B）',
    { capturedAt: R12 },
  ),
  flow(
    'mb-flow-login-page',
    'mobile',
    'login',
    'login-page',
    ['mobile/flows/login/01-login-page.png'],
    'mobile：登录页（真 AVD；测试占位手机号已遮盖）',
    { capturedAt: '2026-12-21T01:15:00+08:00', sourceRun: 'round13-media-mobile' },
  ),
  flow(
    'mb-flow-login-mfa',
    'mobile',
    'login',
    'mfa-step',
    ['mobile/flows/login/02-mfa-step.png'],
    'mobile：MFA 步骤（真 AVD；TOTP 输入就绪态）',
    { capturedAt: '2026-12-21T01:15:00+08:00', sourceRun: 'round13-media-mobile' },
  ),
  flow(
    'mb-flow-login-home',
    'mobile',
    'login',
    'home',
    ['mobile/flows/login/03-home-after-login.png'],
    'mobile：登录成功后的首页（真 AVD）',
    { capturedAt: '2026-12-21T01:15:00+08:00', sourceRun: 'round13-media-mobile' },
  ),
  flow(
    'mb-flow-login-profile',
    'mobile',
    'login',
    'profile-loaded',
    ['mobile/flows/login/04-profile-loaded.png'],
    'mobile：登录态读取个人资料（Round12 真 AVD）',
    { capturedAt: R12 },
  ),
  flow(
    'mb-flow-sign-recovery-attempt',
    'mobile',
    'sign-recovery',
    'attempt',
    ['mobile/flows/login/05-sign-recovery-attempt.png'],
    'mobile：/sign-recovery 安全重置入口（Round12 真 AVD）',
    { capturedAt: R12 },
  ),
  flow(
    'mb-flow-sign-recovery-done',
    'mobile',
    'sign-recovery',
    'done',
    ['mobile/flows/login/06-sign-recovery-done.png'],
    'mobile：重置并重新登记完成（Round12 真 AVD）',
    { capturedAt: R12 },
  ),

  // ── 新采集 · Web+Desktop（round13-media-web：真实 stage 栈 3001/4173） ────────────────
  flow(
    'wd-flow-login-page',
    'web-desktop',
    'login',
    'login-page',
    ['web-desktop/flows/login/01-login-page.png'],
    'Web：登录页（真实 stage 栈；右上角演示凭据弹层已脱敏）',
    { capturedAt: '2026-12-21T00:54:00+08:00', sourceRun: 'round13-media-web' },
  ),
  flow(
    'wd-flow-login-home',
    'web-desktop',
    'login',
    'home-after-login',
    ['web-desktop/flows/login/02-home-after-login.png'],
    'Web：真实 OPAQUE + CAP + TOTP 登录成功后的首页',
    { capturedAt: '2026-12-21T00:54:00+08:00', sourceRun: 'round13-media-web' },
  ),
  flow(
    'wd-40607-device-blocked',
    'web-desktop',
    'device-banned',
    'blocked-page',
    ['web-desktop/flows/device-banned/01-device-blocked-page.png'],
    'Web：40607 设备封禁页 /device-blocked（真实 DeviceGuard；无重新检测，脱敏设备号）',
    {
      kind: 'error',
      code: 40607,
      capturedAt: '2026-12-21T01:00:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: 'page /device-blocked；退出登录 + 联系管理员',
    },
  ),
  flow(
    'wd-40607-blocked-login-notice',
    'web-desktop',
    'device-banned',
    'login-notice-banner',
    ['web-desktop/flows/device-banned/02-login-notice-banner.png'],
    'Web：设备页退出登录 → 登录页一次性原因 banner（演示凭据弹层已脱敏）',
    {
      kind: 'error',
      code: 40607,
      capturedAt: '2026-12-21T01:00:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: '登录页 login-notice（一次性原因）',
    },
  ),
  flow(
    'wd-40607-relogin-blocked',
    'web-desktop',
    'device-banned',
    'relogin-back-to-blocked',
    ['web-desktop/flows/device-banned/03-relogin-back-to-blocked.png'],
    'Web：封禁态重登 → 40607 → 回 /device-blocked（防登录循环）',
    {
      kind: 'error',
      code: 40607,
      capturedAt: '2026-12-21T01:00:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: '登录请求 40607 → 回设备页',
    },
  ),
  flow(
    'wd-40607-unbanned-relogin',
    'web-desktop',
    'device-banned',
    'unbanned-relogin-home',
    ['web-desktop/flows/device-banned/04-unbanned-relogin-home.png'],
    'Web：解禁后重新登录 → 首页（恢复）',
    {
      capturedAt: '2026-12-21T01:01:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: '解禁后真实登录恢复',
    },
  ),
  flow(
    'wd-40606-device-locked',
    'web-desktop',
    'device-locked',
    'locked-page',
    ['web-desktop/flows/device-locked/01-device-locked-page.png'],
    'Web：40606 设备锁定页 /device-locked（重新检测 + 退出登录 + 联系管理员）',
    {
      kind: 'error',
      code: 40606,
      capturedAt: '2026-12-21T01:05:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: 'page /device-locked；有重新检测',
    },
  ),
  flow(
    'wd-40606-retry-still-locked',
    'web-desktop',
    'device-locked',
    'retry-still-locked',
    ['web-desktop/flows/device-locked/02-retry-still-locked.png'],
    'Web：仍锁定时点「重新检测」→ 再次 40606 → 留在设备页（无自动重试 / 无死循环）',
    {
      kind: 'error',
      code: 40606,
      capturedAt: '2026-12-21T01:05:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: '重新检测 → 再次 40606 → 回设备页',
    },
  ),
  flow(
    'wd-40606-unlocked-recovered',
    'web-desktop',
    'device-locked',
    'unlocked-retry-recovered',
    ['web-desktop/flows/device-locked/03-unlocked-retry-recovered.png'],
    'Web：解锁后点「重新检测」→ 回被拦路由 /system/user（恢复）',
    {
      capturedAt: '2026-12-21T01:05:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: '解锁后重新检测 → 回原路由',
    },
  ),
  flow(
    'wd-40103-wrong-password',
    'web-desktop',
    'login',
    '40103-wrong-password',
    ['web-desktop/errors/40103-wrong-password.png'],
    'Web：40103 用户名或密码错误 → 登录页 toast',
    {
      kind: 'error',
      code: 40103,
      capturedAt: '2026-12-21T00:54:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: 'toast（服务端 msg）；随后正确口令可登录',
    },
  ),
  flow(
    'wd-40102-updatePass-banner',
    'web-desktop',
    'session-end',
    '40102-revoked-updatePass-banner',
    ['web-desktop/errors/40102-revoked-updatePass-banner.png'],
    'Web：40102 + meta.revokeReason=updatePass → 登录页一次性原因 banner（演示凭据弹层已脱敏）',
    {
      kind: 'error',
      code: 40102,
      capturedAt: '2026-12-21T00:57:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: 'refresh 40102+meta → 登录页 banner（credentialChanged）',
    },
  ),
  flow(
    'wd-40118-account-locked',
    'web-desktop',
    'account-locked',
    '40118-account-locked-lock-page',
    ['web-desktop/errors/40118-account-locked-lock-page.png'],
    'Web：40118 账号锁定 → 复用 /lock + AccountLockBanner（真实 LockGuard）',
    {
      kind: 'error',
      code: 40118,
      capturedAt: '2026-12-21T00:57:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: 'page /lock + AccountLockBanner',
    },
  ),
  flow(
    'wd-40119-step-up',
    'web-desktop',
    'step-up',
    '40119-step-up-verify-dialog',
    ['web-desktop/errors/40119-step-up-verify-dialog.png'],
    'Web：40119 敏感操作 → 全局 VerifyAuth 弹窗（TOTP；设备详情里的 deviceId / IP 已脱敏）',
    {
      kind: 'error',
      code: 40119,
      capturedAt: '2026-12-21T01:02:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: 'dialog VerifyAuth → verify → 带 ticket 重放 20000',
    },
  ),
  flow(
    'wd-40116-cap-modal',
    'web-desktop',
    'captcha',
    '40116-cap-interaction-modal',
    ['web-desktop/errors/40116-cap-interaction-modal.png'],
    'Web：40116 CAP 交互弹窗（cap-widget）→ 求解 → 同一请求重放 20000',
    {
      kind: 'error',
      code: 40116,
      capturedAt: '2026-12-21T00:58:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: 'dialog cap-widget → 重放 20000',
    },
  ),
  flow(
    'wd-40117-cap-refresh-fallback',
    'web-desktop',
    'captcha',
    '40117-cap-refresh-fallback',
    ['web-desktop/errors/40117-cap-refresh-fallback.png'],
    'Web：真实 40117 → 无感刷新失败（阻断 /security/cap）→ 回退交互 cap-widget → 求解重放',
    {
      kind: 'error',
      code: 40117,
      capturedAt: '2026-12-21T01:06:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: '40117 → 回退 dialog cap-widget（B2 reopen-cap）',
    },
  ),
  flow(
    'wd-not-allowed-tooManyRequests',
    'web-desktop',
    'not-allowed',
    'not-allowed-tooManyRequests',
    ['web-desktop/errors/not-allowed-tooManyRequests.png'],
    'Web：/not-allowed?type=tooManyRequests（42900 的 notAllowedType；页面渲染）',
    {
      kind: 'error',
      code: 42900,
      capturedAt: '2026-12-21T00:59:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: 'page /not-allowed?type=tooManyRequests（页面渲染直达，非触发链）',
      source: 'page-render',
    },
  ),
  flow(
    'wd-not-allowed-capjsTokenInvalid',
    'web-desktop',
    'not-allowed',
    'not-allowed-capjsTokenInvalid',
    ['web-desktop/errors/not-allowed-capjsTokenInvalid.png'],
    'Web：/not-allowed?type=capjsTokenInvalid（40111 的 notAllowedType；页面渲染）',
    {
      kind: 'error',
      code: 40111,
      capturedAt: '2026-12-21T00:59:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: 'page /not-allowed?type=capjsTokenInvalid（页面渲染直达）',
      source: 'page-render',
    },
  ),
  flow(
    'wd-not-allowed-userAgent',
    'web-desktop',
    'not-allowed',
    'not-allowed-userAgent',
    ['web-desktop/errors/not-allowed-userAgent.png'],
    'Web：/not-allowed?type=userAgent（40604 的 notAllowedType；页面渲染）',
    {
      kind: 'error',
      code: 40604,
      capturedAt: '2026-12-21T00:59:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: 'page /not-allowed?type=userAgent（页面渲染直达）',
      source: 'page-render',
    },
  ),
  flow(
    'wd-not-allowed-riskTooHigh',
    'web-desktop',
    'not-allowed',
    'not-allowed-riskTooHigh',
    ['web-desktop/errors/not-allowed-riskTooHigh.png'],
    'Web：/not-allowed?type=riskTooHigh（补齐文案 key；页面渲染；集中表暂无默认码映射到此 type）',
    {
      kind: 'error',
      code: null,
      capturedAt: '2026-12-21T00:59:00+08:00',
      sourceRun: 'round13-media-web',
      behavior: 'page /not-allowed?type=riskTooHigh（页面渲染直达）',
      source: 'page-render',
    },
  ),

  // ── 新采集 · miniapp（round13-media-miniapp：真 WeChat DevTools 9421） ────────────────
  flow(
    'mp-40607-device-blocked',
    'miniapp',
    'device-banned',
    'blocked-page',
    ['miniapp/flows/device-banned/01-device-blocked-page.png'],
    'miniapp：40607 设备封禁页 pages/device-blocked（退出登录 + 联系管理员 + 复制编号；脱敏编号）',
    {
      kind: 'error',
      code: 40607,
      capturedAt: '2026-12-21T01:36:00+08:00',
      sourceRun: 'round13-media-miniapp',
      behavior: 'reLaunch pages/device-blocked；无重新检测',
    },
  ),
  flow(
    'mp-40607-blocked-login-notice',
    'miniapp',
    'device-banned',
    'login-notice-banner',
    ['miniapp/flows/device-banned/02-login-notice-banner.png'],
    'miniapp：设备页退出登录 → 登录页一次性原因 banner',
    {
      kind: 'error',
      code: 40607,
      capturedAt: '2026-12-21T01:36:00+08:00',
      sourceRun: 'round13-media-miniapp',
      behavior: 'deviceLoginNotice=blocked → 登录页 banner',
    },
  ),
  flow(
    'mp-40607-relogin-blocked',
    'miniapp',
    'device-banned',
    'relogin-back-to-blocked',
    ['miniapp/flows/device-banned/03-relogin-back-to-blocked.png'],
    'miniapp：封禁态重登 → 40607 → 回 pages/device-blocked（防登录循环）',
    {
      kind: 'error',
      code: 40607,
      capturedAt: '2026-12-21T01:36:00+08:00',
      sourceRun: 'round13-media-miniapp',
      behavior: '登录请求 40607 → 回设备页',
    },
  ),
  flow(
    'mp-40607-unbanned-relogin',
    'miniapp',
    'device-banned',
    'unbanned-relogin-home',
    ['miniapp/flows/device-banned/04-unbanned-relogin-home.png'],
    'miniapp：解禁后重新登录 → 首页',
    {
      capturedAt: '2026-12-21T01:36:00+08:00',
      sourceRun: 'round13-media-miniapp',
      behavior: '解禁后真实登录恢复',
    },
  ),
  flow(
    'mp-40606-device-locked',
    'miniapp',
    'device-locked',
    'locked-page',
    ['miniapp/flows/device-locked/01-device-locked-page.png'],
    'miniapp：40606 设备锁定页 pages/device-locked（重新检测 + 退出登录 + 联系管理员）',
    {
      kind: 'error',
      code: 40606,
      capturedAt: '2026-12-21T01:36:00+08:00',
      sourceRun: 'round13-media-miniapp',
      behavior: 'reLaunch pages/device-locked；有重新检测',
    },
  ),
  flow(
    'mp-40606-retry-still-locked',
    'miniapp',
    'device-locked',
    'retry-still-locked',
    ['miniapp/flows/device-locked/02-retry-still-locked.png'],
    'miniapp：仍锁定时点「重新检测」→ 仍留锁定页（无自动重试）',
    {
      kind: 'error',
      code: 40606,
      capturedAt: '2026-12-21T01:36:00+08:00',
      sourceRun: 'round13-media-miniapp',
      behavior: '重新检测 → 仍 40606 → 留锁定页',
    },
  ),
  flow(
    'mp-40606-unlocked-recovered',
    'miniapp',
    'device-locked',
    'unlocked-retry-recovered',
    ['miniapp/flows/device-locked/03-unlocked-retry-recovered.png'],
    'miniapp：解锁后重新检测 → 回首页（恢复）',
    {
      capturedAt: '2026-12-21T01:36:00+08:00',
      sourceRun: 'round13-media-miniapp',
      behavior: '解锁后重新检测 → reLaunch 首页',
    },
  ),
  flow(
    'mp-40102-userKickOther-banner',
    'miniapp',
    'errors',
    '40102-revoked-userKickOther-banner',
    ['miniapp/errors/40102-revoked-userKickOther-banner.png'],
    'miniapp：40102 + meta.revokeReason=userKickOther → 登录页一次性原因 banner（真 DevTools；revoked RT refresh）',
    {
      kind: 'error',
      code: 40102,
      capturedAt: '2026-12-21T01:36:00+08:00',
      sourceRun: 'round13-media-miniapp',
      behavior: 'refresh 40102+meta.userKickOther → 登录页 banner（force-quit / 已在其他设备登录）',
    },
  ),

  // ── 新采集 · mobile（round13-media-mobile：真 AVD emulator-5554 + WebView CDP） ─────────
  flow(
    'mb-40607-device-blocked',
    'mobile',
    'device-banned',
    'blocked-page',
    ['mobile/flows/device-banned/01-device-blocked-page.png'],
    'mobile：40607 设备封禁页 /device-blocked（退出登录 + 联系管理员 + 复制编号；脱敏编号）',
    {
      kind: 'error',
      code: 40607,
      capturedAt: '2026-12-21T01:15:00+08:00',
      sourceRun: 'round13-media-mobile',
      behavior: 'router.replace /device-blocked；无重新检测',
    },
  ),
  flow(
    'mb-40607-blocked-login-notice',
    'mobile',
    'device-banned',
    'login-notice-banner',
    ['mobile/flows/device-banned/02-login-notice-banner.png'],
    'mobile：设备页退出登录 → 登录页一次性原因 banner',
    {
      kind: 'error',
      code: 40607,
      capturedAt: '2026-12-21T01:15:00+08:00',
      sourceRun: 'round13-media-mobile',
      behavior: '登录页 login-notice banner',
    },
  ),
  flow(
    'mb-40607-relogin-blocked',
    'mobile',
    'device-banned',
    'relogin-back-to-blocked',
    ['mobile/flows/device-banned/03-relogin-back-to-blocked.png'],
    'mobile：封禁态重登 → 40607 → 回 /device-blocked（防登录循环）',
    {
      kind: 'error',
      code: 40607,
      capturedAt: '2026-12-21T01:15:00+08:00',
      sourceRun: 'round13-media-mobile',
      behavior: '登录请求 40607 → 回设备页',
    },
  ),
  flow(
    'mb-40607-unbanned-relogin',
    'mobile',
    'device-banned',
    'unbanned-relogin-home',
    ['mobile/flows/device-banned/04-unbanned-relogin-home.png'],
    'mobile：解禁后重新登录 → 首页',
    {
      capturedAt: '2026-12-21T01:15:00+08:00',
      sourceRun: 'round13-media-mobile',
      behavior: '解禁后真实登录恢复',
    },
  ),
  flow(
    'mb-40606-device-locked',
    'mobile',
    'device-locked',
    'locked-page',
    ['mobile/flows/device-locked/01-device-locked-page.png'],
    'mobile：40606 设备锁定页 /device-locked（重新检测 + 退出登录 + 联系管理员）',
    {
      kind: 'error',
      code: 40606,
      capturedAt: '2026-12-21T01:15:00+08:00',
      sourceRun: 'round13-media-mobile',
      behavior: 'router.replace /device-locked；有重新检测',
    },
  ),
  flow(
    'mb-40606-retry-still-locked',
    'mobile',
    'device-locked',
    'retry-still-locked',
    ['mobile/flows/device-locked/02-retry-still-locked.png'],
    'mobile：仍锁定时点「重新检测」→ 仍留锁定页（无自动重试）',
    {
      kind: 'error',
      code: 40606,
      capturedAt: '2026-12-21T01:15:00+08:00',
      sourceRun: 'round13-media-mobile',
      behavior: '重新检测 → 仍 40606 → 留锁定页',
    },
  ),
  flow(
    'mb-40606-unlocked-recovered',
    'mobile',
    'device-locked',
    'unlocked-retry-recovered',
    ['mobile/flows/device-locked/03-unlocked-retry-recovered.png'],
    'mobile：解锁后重新检测 → 回首页（恢复）',
    {
      capturedAt: '2026-12-21T01:15:00+08:00',
      sourceRun: 'round13-media-mobile',
      behavior: '解锁后重新检测 → replace 首页',
    },
  ),
  flow(
    'mb-40102-userKickOther-banner',
    'mobile',
    'session-end',
    '40102-revoked-userKickOther-banner',
    ['mobile/errors/40102-revoked-userKickOther-banner.png'],
    'mobile：40102 + meta.revokeReason=userKickOther → 登录页一次性原因 banner（测试占位号码已脱敏）',
    {
      kind: 'error',
      code: 40102,
      capturedAt: '2026-12-21T01:15:00+08:00',
      sourceRun: 'round13-media-mobile',
      behavior: '40101 → refresh 40102+meta → 登录页 banner（用户被踢）',
    },
  ),
  // ── 新采集 · Web+Desktop 扩覆盖（round13-media-expansion-web）────────────────────────────
  // 1) toast 批量注入：真实列表请求 + canonical 错误壳（source=injected-response），真实 request →
  //    error-presentation → 全局 WMessage toast。文案为服务端 zh_CN canonical msg。
  ...TOAST_INJECTION_ITEMS,
  // 2) not-allowed 触发链：同一注入方式，应用自己 onForbidden → /not-allowed?type=（非页面直达）
  flow(
    'wd-not-allowed-chain-os',
    'web-desktop',
    'not-allowed',
    'not-allowed-chain-os',
    ['web-desktop/errors/not-allowed-chain-os.png'],
    'Web：真实列表请求注入 40601 → onForbidden → /not-allowed?type=os',
    {
      kind: 'error',
      code: 40601,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-web',
      behavior:
        'injected-response：真实 POST /system/user/list → error-presentation → 路由 /not-allowed?type=os',
      source: 'injected-response',
    },
  ),
  flow(
    'wd-not-allowed-chain-browser',
    'web-desktop',
    'not-allowed',
    'not-allowed-chain-browser',
    ['web-desktop/errors/not-allowed-chain-browser.png'],
    'Web：真实列表请求注入 40602 → onForbidden → /not-allowed?type=browser',
    {
      kind: 'error',
      code: 40602,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-web',
      behavior:
        'injected-response：真实 POST /system/user/list → error-presentation → 路由 /not-allowed?type=browser',
      source: 'injected-response',
    },
  ),
  flow(
    'wd-not-allowed-chain-ip',
    'web-desktop',
    'not-allowed',
    'not-allowed-chain-ip',
    ['web-desktop/errors/not-allowed-chain-ip.png'],
    'Web：真实列表请求注入 40603 → onForbidden → /not-allowed?type=ip',
    {
      kind: 'error',
      code: 40603,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-web',
      behavior:
        'injected-response：真实 POST /system/user/list → error-presentation → 路由 /not-allowed?type=ip',
      source: 'injected-response',
    },
  ),
  flow(
    'wd-not-allowed-chain-userAgent',
    'web-desktop',
    'not-allowed',
    'not-allowed-chain-userAgent',
    ['web-desktop/errors/not-allowed-chain-userAgent.png'],
    'Web：真实列表请求注入 40604 → onForbidden → /not-allowed?type=userAgent（触发链）',
    {
      kind: 'error',
      code: 40604,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-web',
      behavior:
        'injected-response：真实 POST /system/user/list → error-presentation → 路由 /not-allowed?type=userAgent',
      source: 'injected-response',
    },
  ),
  flow(
    'wd-not-allowed-chain-notAllowed',
    'web-desktop',
    'not-allowed',
    'not-allowed-chain-notAllowed',
    ['web-desktop/errors/not-allowed-chain-notAllowed.png'],
    'Web：真实列表请求注入 40608 → onForbidden → /not-allowed?type=notAllowed',
    {
      kind: 'error',
      code: 40608,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-web',
      behavior:
        'injected-response：真实 POST /system/user/list → error-presentation → 路由 /not-allowed?type=notAllowed',
      source: 'injected-response',
    },
  ),
  // 3) MFA 落点（真实服务端守卫触发）
  flow(
    'wd-40114-mfa-required',
    'web-desktop',
    'mfa',
    'mfa-required-setup-page',
    ['web-desktop/errors/mfa-required-setup-page.png'],
    'Web：真实无 MFA 用户登录 → 受保护请求真实 40114 → /mfa-required「启用双因素认证」页',
    {
      kind: 'error',
      code: 40114,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-web',
      behavior:
        'real：OPAQUE 登录无 MFA 用户 → GET /system/user/me/profile 真实 40114 → onMfaRequired → /mfa-required 启用双因素认证页',
    },
  ),
  flow(
    'wd-40115-mfa-verified',
    'web-desktop',
    'mfa',
    'mfa-verified-route',
    ['web-desktop/errors/40115-mfa-verified-route.png'],
    'Web：清 MFA 已验证缓存 → 受保护请求真实 40115 → /mfa-verified',
    {
      kind: 'error',
      code: 40115,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-web',
      behavior:
        'real：清 AUTH:MFA:VERIFIED 缓存 → 真实 MFA 守卫 40115 → onMfaVerifyFailed → /mfa-verified',
    },
  ),
  // 4) 登录认证入口（真实 /auth 页面；不提交验证码）
  flow(
    'wd-flow-otp-sms-tab',
    'web-desktop',
    'login',
    'otp-sms-tab',
    ['web-desktop/flows/login/otp-sms-tab.png'],
    'Web：/auth 短信 OTP 登录入口（真实验证码登录 tab；未提交验证码）',
    {
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-web',
      behavior: '真实 /auth 页切到短信登录 tab',
    },
  ),
  flow(
    'wd-flow-otp-email-tab',
    'web-desktop',
    'login',
    'otp-email-tab',
    ['web-desktop/flows/login/otp-email-tab.png'],
    'Web：/auth 邮箱 OTP 登录入口（真实验证码登录 tab；未提交验证码）',
    {
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-web',
      behavior: '真实 /auth 页切到邮箱登录 tab',
    },
  ),
  flow(
    'wd-flow-forgot-password-dialog',
    'web-desktop',
    'login',
    'forgot-password-dialog',
    ['web-desktop/flows/login/forgot-password-dialog.png'],
    'Web：/auth 「忘记密码？」弹窗（匿名 OTP → OPAQUE 重置入口；未发送验证码 / 未重置）',
    {
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-web',
      behavior: '真实 /auth 页点「忘记密码？」打开 AuthForgetPassword 弹窗',
    },
  ),

  // ── 新采集 · miniapp 扩覆盖（round13-media-expansion-miniapp：真 DevTools 9421）──────────
  flow(
    'mp-40118-account-locked',
    'miniapp',
    'account-locked',
    'account-locked-page',
    ['miniapp/errors/40118-account-locked-page.png'],
    'miniapp：DB 锁定 + 清锁屏缓存 → 真实 LockGuard 40118 → pages/account-locked（仅「返回登录」）',
    {
      kind: 'error',
      code: 40118,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-miniapp',
      behavior:
        'real：sys_user_device.locked=true + 清锁屏缓存 → 真实 40118 → reLaunch pages/account-locked',
    },
  ),
  flow(
    'mp-40115-mfa-reverify',
    'miniapp',
    'mfa',
    'mfa-reverify-page',
    ['miniapp/errors/40115-mfa-reverify-page.png'],
    'miniapp：清 MFA 已验证缓存 → 非登录页请求真实 40115 → reLaunch pages/mfa（再验证落点）',
    {
      kind: 'error',
      code: 40115,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-miniapp',
      behavior: 'real：清 AUTH:MFA:VERIFIED → 真实 MFA 守卫 40115 → reLaunch pages/mfa?redirect=…',
    },
  ),
  flow(
    'mp-40119-step-up',
    'miniapp',
    'step-up',
    'step-up-page',
    ['miniapp/errors/40119-step-up-page.png'],
    'miniapp：真实改密申请被 sensitive 守卫 40119 → navigateTo pages/step-up（未完成改密）',
    {
      kind: 'error',
      code: 40119,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-miniapp',
      behavior:
        'real：pages/password 提交旧口令改密 → change-password/finish 40119 → pages/step-up',
    },
  ),

  // ── 新采集 · mobile 扩覆盖（round13-media-expansion-mobile：真 AVD + WebView CDP）────────
  flow(
    'mb-40118-account-locked',
    'mobile',
    'account-locked',
    'account-locked-page',
    ['mobile/errors/40118-account-locked-page.png'],
    'mobile：DB 锁定 + 清锁屏缓存 → 真实 LockGuard 40118 → #/account-locked（仅「返回登录」）',
    {
      kind: 'error',
      code: 40118,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-mobile',
      behavior: 'real：sys_user_device.locked=true + 清锁屏缓存 → 真实 40118 → /account-locked',
    },
  ),
  flow(
    'mb-40115-mfa-reverify',
    'mobile',
    'mfa',
    'mfa-reverify-step',
    ['mobile/errors/40115-mfa-reverify-step.png'],
    'mobile：清 MFA 已验证缓存 → profile 请求真实 40115 → login?step=mfa（再验证落点）',
    {
      kind: 'error',
      code: 40115,
      capturedAt: EXPAND_AT,
      sourceRun: 'round13-media-expansion-mobile',
      behavior: 'real：清 AUTH:MFA:VERIFIED → 真实 MFA 守卫 40115 → router.replace login?step=mfa',
    },
  ),

  // ── 新采集 · 后续③（round13-media-final-web）：QR / 设备登录 inline + 会话终态 banner + 40605 ──
  flow(
    'wd-flow-qr-login-ready',
    'web-desktop',
    'qr-login',
    'qr-tab-ready',
    ['web-desktop/flows/qr-login/01-qr-tab-ready.png'],
    'Web：真实开启 app.auth.qrcode=1 → /auth 出现「扫码登录」tab + 真实二维码（真实 ticket，二维码内容不入日志）',
    {
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      behavior:
        'real：Policy Center PATCH 临时开启 app.auth.qrcode=1 → /auth 扫码 tab → 真实 POST /auth/qr/ticket（首次 v3 40129 v3_disabled → 自动回退 v2 成功，页面渲染二维码）',
    },
  ),
  flow(
    'wd-40050-qr-login-invalid',
    'web-desktop',
    'qr-login-error',
    '40050',
    ['web-desktop/errors/40050-qr-login-invalid.png'],
    'Web：40050 → QR 登录状态轮询注入 → 终端态「二维码已过期」+ inline「二维码无效，请刷新」',
    {
      kind: 'error',
      code: 40050,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior:
        'injected-response：真实 POST /auth/qr/status 返回 canonical 40050 → 控制器终端态 + errorKey',
    },
  ),
  flow(
    'wd-40051-qr-login-expired',
    'web-desktop',
    'qr-login-error',
    '40051',
    ['web-desktop/errors/40051-qr-login-expired.png'],
    'Web：40051 → QR 登录状态轮询注入 → 终端态「二维码已过期」',
    {
      kind: 'error',
      code: 40051,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior: 'injected-response：真实 POST /auth/qr/status 返回 canonical 40051 → 控制器终端态',
    },
  ),
  flow(
    'wd-40052-qr-login-state-conflict',
    'web-desktop',
    'qr-login-error',
    '40052',
    ['web-desktop/errors/40052-qr-login-state-conflict.png'],
    'Web：40052 → QR 登录状态轮询注入 → 终端态 + inline「二维码状态已变化，请刷新」',
    {
      kind: 'error',
      code: 40052,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior:
        'injected-response：真实 POST /auth/qr/status 返回 canonical 40052 → 控制器终端态 + errorKey',
    },
  ),
  flow(
    'wd-qr-confirm-40050',
    'web-desktop',
    'qr-confirm-error',
    '40050',
    ['web-desktop/errors/40050-qr-confirm-invalid.png'],
    'Web 已登录确认页：40050 → scan 注入 → error alert「票据无效或已过期，请重新扫码」',
    {
      kind: 'error',
      code: 40050,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior:
        'injected-response：/qr/confirm#t=<ticket> → POST /auth/qr/scan 返回 canonical 40050 → 页内 error alert',
    },
  ),
  flow(
    'wd-qr-confirm-40051',
    'web-desktop',
    'qr-confirm-error',
    '40051',
    ['web-desktop/errors/40051-qr-confirm-expired.png'],
    'Web 已登录确认页：40051 → scan 注入 → error alert「票据已过期，请重新扫码」',
    {
      kind: 'error',
      code: 40051,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior: 'injected-response：POST /auth/qr/scan 返回 canonical 40051 → 页内 error alert',
    },
  ),
  flow(
    'wd-qr-confirm-40052',
    'web-desktop',
    'qr-confirm-error',
    '40052',
    ['web-desktop/errors/40052-qr-confirm-state-conflict.png'],
    'Web 已登录确认页：40052 → scan 注入 → error alert「票据状态已变化，请重新扫码」',
    {
      kind: 'error',
      code: 40052,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior: 'injected-response：POST /auth/qr/scan 返回 canonical 40052 → 页内 error alert',
    },
  ),
  flow(
    'wd-qr-confirm-40053',
    'web-desktop',
    'qr-confirm-error',
    '40053',
    ['web-desktop/errors/40053-qr-confirm-already-scanned.png'],
    'Web 已登录确认页：40053 → scan 注入 → error alert「票据状态已变化，请重新扫码」',
    {
      kind: 'error',
      code: 40053,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior: 'injected-response：POST /auth/qr/scan 返回 canonical 40053 → 页内 error alert',
    },
  ),
  flow(
    'wd-qr-confirm-40054',
    'web-desktop',
    'qr-confirm-error',
    '40054',
    ['web-desktop/errors/40054-qr-confirm-scanner-mismatch.png'],
    'Web 已登录确认页：40054 → scan 注入 → error alert「当前账号与扫码账号不一致，请重新扫码」',
    {
      kind: 'error',
      code: 40054,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior: 'injected-response：POST /auth/qr/scan 返回 canonical 40054 → 页内 error alert',
    },
  ),
  flow(
    'wd-qr-confirm-40055',
    'web-desktop',
    'qr-confirm-error',
    '40055',
    ['web-desktop/errors/40055-qr-confirm-exchange-invalid.png'],
    'Web 已登录确认页：40055 → scan 注入 → error alert「票据无效或已过期，请重新扫码」',
    {
      kind: 'error',
      code: 40055,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior: 'injected-response：POST /auth/qr/scan 返回 canonical 40055 → 页内 error alert',
    },
  ),
  flow(
    'wd-qr-confirm-40056',
    'web-desktop',
    'qr-confirm-error',
    '40056',
    ['web-desktop/errors/40056-qr-confirm-device-mismatch.png'],
    'Web 已登录确认页：40056 → scan 注入 → error alert「票据无效或已过期，请重新扫码」',
    {
      kind: 'error',
      code: 40056,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior: 'injected-response：POST /auth/qr/scan 返回 canonical 40056 → 页内 error alert',
    },
  ),
  flow(
    'wd-qr-confirm-40057',
    'web-desktop',
    'qr-confirm-error',
    '40057',
    ['web-desktop/errors/40057-qr-confirm-rate-limited.png'],
    'Web 已登录确认页：40057 → scan 注入 → error alert「操作过于频繁，请稍后再试」',
    {
      kind: 'error',
      code: 40057,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior: 'injected-response：POST /auth/qr/scan 返回 canonical 40057 → 页内 error alert',
    },
  ),
  flow(
    'wd-flow-desktop-login-entry',
    'web-desktop',
    'desktop-login',
    'entry',
    ['web-desktop/flows/desktop-login/01-entry.png'],
    'Web：真实开启 app.auth.deviceLogin=1 → /auth 出现「使用本机桌面端登录」入口',
    {
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      behavior:
        'real：Policy Center PATCH 临时开启 app.auth.deviceLogin=1 → 登录页入口可见（非桌面壳）',
    },
  ),
  flow(
    'wd-flow-desktop-login-waiting',
    'web-desktop',
    'desktop-login',
    'waiting',
    ['web-desktop/flows/desktop-login/02-waiting.png'],
    'Web：点击「使用本机桌面端登录」→ 真实 device intent 创建 → 等待桌面端确认（matchCode / 倒计时）',
    {
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      behavior:
        'real：真实 POST /auth/device/intent（首次 v3 40129 v3_disabled → 自动回退 v2 成功）→ 深链探查/唤起 + 轮询 claim；未记 intent/verifier',
    },
  ),
  flow(
    'wd-40060-device-login-invalid',
    'web-desktop',
    'device-login-error',
    '40060',
    ['web-desktop/errors/40060-device-login-invalid.png'],
    'Web：40060 → 真实 create 后 claim 注入 → 页内 alert「登录请求无效，请重新发起」',
    {
      kind: 'error',
      code: 40060,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior:
        'injected-response：真实 POST /auth/device/intent 后，POST .../claim 返回 canonical 40060 → 终端态',
    },
  ),
  flow(
    'wd-40061-device-login-expired',
    'web-desktop',
    'device-login-error',
    '40061',
    ['web-desktop/errors/40061-device-login-expired.png'],
    'Web：40061 → 真实 create 后 claim 注入 → 页内 alert「登录请求已过期，请重新发起」',
    {
      kind: 'error',
      code: 40061,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior: 'injected-response：POST .../claim 返回 canonical 40061 → 终端态',
    },
  ),
  flow(
    'wd-40062-device-login-state-conflict',
    'web-desktop',
    'device-login-error',
    '40062',
    ['web-desktop/errors/40062-device-login-state-conflict.png'],
    'Web：40062 → 真实 create 后 claim 注入 → 页内 alert「桌面端已拒绝，或登录请求已失效，请重新发起」',
    {
      kind: 'error',
      code: 40062,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior: 'injected-response：POST .../claim 返回 canonical 40062 → 终端态',
    },
  ),
  flow(
    'wd-40063-device-login-already-attached',
    'web-desktop',
    'device-login-error',
    '40063',
    ['web-desktop/errors/40063-device-login-already-attached.png'],
    'Web：40063 → 真实 create 后 claim 注入 → 页内 alert「该请求已被其它桌面端处理」',
    {
      kind: 'error',
      code: 40063,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior: 'injected-response：POST .../claim 返回 canonical 40063 → 终端态',
    },
  ),
  flow(
    'wd-40064-device-login-signature-invalid',
    'web-desktop',
    'device-login-error',
    '40064',
    ['web-desktop/errors/40064-device-login-signature-invalid.png'],
    'Web：40064 → 真实 create 请求注入 → 页内 alert「桌面端确认签名无效，请重新确认」',
    {
      kind: 'error',
      code: 40064,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior:
        'injected-response：真实 POST /auth/device/intent 返回 canonical 40064 → 同一 getDeviceLoginErrorMessageKey 页内 alert（自然产生方为桌面端确认签名）',
    },
  ),
  flow(
    'wd-40065-device-login-key-invalid',
    'web-desktop',
    'device-login-error',
    '40065',
    ['web-desktop/errors/40065-device-login-key-invalid.png'],
    'Web：40065 → 真实 create 请求注入 → 页内 alert「桌面端设备密钥无效，请重新登录桌面端」',
    {
      kind: 'error',
      code: 40065,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior:
        'injected-response：真实 POST /auth/device/intent 返回 canonical 40065 → 页内 alert（自然产生方为桌面端密钥登记）',
    },
  ),
  flow(
    'wd-40066-device-login-key-conflict',
    'web-desktop',
    'device-login-error',
    '40066',
    ['web-desktop/errors/40066-device-login-key-conflict.png'],
    'Web：40066 → 真实 create 请求注入 → 页内 alert「桌面端设备密钥需要重新登记」',
    {
      kind: 'error',
      code: 40066,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior:
        'injected-response：真实 POST /auth/device/intent 返回 canonical 40066 → 页内 alert（自然产生方为桌面端密钥注册对账）',
    },
  ),
  flow(
    'wd-40109-device-login-duplicate-auth',
    'web-desktop',
    'device-login-error',
    '40109',
    ['web-desktop/errors/40109-device-login-duplicate-auth.png'],
    'Web：40109 → 真实 create 后 claim 注入 → 页内 alert「该设备已有登录会话，请先退出或换账号」+ 退出当前会话出口',
    {
      kind: 'error',
      code: 40109,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior:
        'injected-response：POST .../claim 返回 canonical 40109 → 终端态 + 退出当前会话并重试 / 改用其它账号',
    },
  ),
  flow(
    'wd-40109-duplicate-auth-login-notice',
    'web-desktop',
    'session-end',
    '40109-login-notice',
    ['web-desktop/errors/40109-duplicate-auth-login-notice.png'],
    'Web：40109 → 登录页一次性原因 banner「会话已结束 / 已结束本设备旧会话，请重新登录。」',
    {
      kind: 'error',
      code: 40109,
      capturedAt: '2026-12-21T05:46:00+08:00',
      sourceRun: 'round13-media-final2-web',
      source: 'injected-response',
      behavior:
        'injected-response（socket 真实、无 stub/阻断）：POST /system/user/list 返回 canonical 40109 → revoke 前预记原因 → 真实 socket.io 收到 FORCE_QUIT（FORCE_IMMEDIATE_SIGNOUT）后 code-specific login-notice 不被覆盖（F5 修复后重采）',
    },
  ),
  flow(
    'wd-40121-client-mismatch-login-notice',
    'web-desktop',
    'session-end',
    '40121-login-notice',
    ['web-desktop/errors/40121-client-mismatch-login-notice.png'],
    'Web：40121 → 登录页一次性原因 banner「会话已结束 / 登录端与会话不匹配，请使用正确的客户端重新登录。」',
    {
      kind: 'error',
      code: 40121,
      capturedAt: '2026-12-21T05:46:00+08:00',
      sourceRun: 'round13-media-final2-web',
      source: 'injected-response',
      behavior:
        'injected-response（socket 真实、无 stub/阻断）：POST /system/user/list 返回 canonical 40121 → revoke 前预记原因 → 真实 socket.io 收到 FORCE_QUIT（FORCE_IMMEDIATE_SIGNOUT）后 code-specific login-notice 不被覆盖（F5 修复后重采）',
    },
  ),
  flow(
    'wd-40123-absolute-expired-login-notice',
    'web-desktop',
    'session-end',
    '40123-login-notice',
    ['web-desktop/errors/40123-absolute-expired-login-notice.png'],
    'Web：40123 → 登录页一次性原因 banner「会话已结束 / 会话已达到最长有效期，请重新登录。」',
    {
      kind: 'error',
      code: 40123,
      capturedAt: '2026-12-21T05:46:00+08:00',
      sourceRun: 'round13-media-final2-web',
      source: 'injected-response',
      behavior:
        'injected-response（socket 真实、无 stub/阻断）：POST /system/user/list 返回 canonical 40123（revoke=false，无 FORCE_QUIT）→ 终态清态 → onSessionExpired(absoluteExpired) → login-notice；复核不受 F5 修复影响',
    },
  ),
  flow(
    'wd-40124-rt-reuse-login-notice',
    'web-desktop',
    'session-end',
    '40124-login-notice',
    ['web-desktop/errors/40124-rt-reuse-login-notice.png'],
    'Web：40124 → 登录页一次性原因 banner「会话已结束 / 检测到旧令牌重放，本会话已失效，请重新登录。」',
    {
      kind: 'error',
      code: 40124,
      capturedAt: '2026-12-21T05:46:00+08:00',
      sourceRun: 'round13-media-final2-web',
      source: 'injected-response',
      behavior:
        'injected-response（socket 真实、无 stub/阻断）：POST /system/user/list 返回 canonical 40124（revoke=false，无 FORCE_QUIT）→ 终态清态 → onSessionExpired(rtReuse) → login-notice；复核不受 F5 修复影响',
    },
  ),
  flow(
    'wd-40127-sign-key-revoked-login-notice',
    'web-desktop',
    'session-end',
    '40127-login-notice',
    ['web-desktop/errors/40127-sign-key-revoked-login-notice.png'],
    'Web：40127（meta.reason=key_state_revoked）→ 登录页一次性原因 banner「会话已结束 / 会话签名密钥已失效，请重新登录。」',
    {
      kind: 'error',
      code: 40127,
      capturedAt: '2026-12-21T05:46:00+08:00',
      sourceRun: 'round13-media-final2-web',
      source: 'injected-response',
      behavior:
        'injected-response（socket 真实、无 stub/阻断）：POST /system/user/list 返回 canonical 40127 + meta.reason=key_state_revoked（revoke=false，无 FORCE_QUIT）→ 终态 → login-notice；复核不受 F5 修复影响（rotation_in_progress 非终态由单测覆盖）',
    },
  ),
  flow(
    'wd-40605-not-allowed-device-self-heal-failed',
    'web-desktop',
    'not-allowed',
    '40605-self-heal-failed',
    ['web-desktop/errors/40605-not-allowed-device-self-heal-failed.png'],
    'Web：40605 → deviceReset 自愈失败回落 → /not-allowed?type=device「禁止访问系统 / 禁止访问原因：设备」',
    {
      kind: 'error',
      code: 40605,
      capturedAt: FINAL_AT,
      sourceRun: 'round13-media-final-web',
      source: 'injected-response',
      behavior:
        'injected-response：POST /system/user/list 返回 40605 → 应用 deviceReset 重打 /system/device/initial（注入 50301 失败）→ 自愈失败回落 onForbidden → /not-allowed?type=device',
    },
  ),
  // ── 后续⑤ · 剩余认证流程（round13-media-auth-web：真实 3001/4173 admin 构建；全链路无注入）────
  flow(
    'wd-flow-webauthn-required',
    'web-desktop',
    'webauthn',
    'mfa-required-method',
    ['web-desktop/flows/webauthn/01-mfa-required-method.png'],
    'Web：无 MFA 新用户登录落 /mfa-required → 选择 WebAuthn 方法（CDP 虚拟认证器）',
    {
      capturedAt: '2026-12-21T04:50:00+08:00',
      sourceRun: 'round13-media-auth-web',
      source: 'real',
      behavior:
        'real：OPAQUE 登录无 MFA 用户 → 40114 → /mfa-required；点 WebAuthn 卡片进入首次绑定（虚拟认证器，非真实硬件）',
    },
  ),
  flow(
    'wd-flow-webauthn-enroll-dialog',
    'web-desktop',
    'webauthn',
    'enroll-dialog',
    ['web-desktop/flows/webauthn/02-enroll-dialog.png'],
    'Web：WebAuthn 首次绑定弹窗（确认设备名 → register/options → 虚拟认证器 create）',
    {
      capturedAt: '2026-12-21T04:50:00+08:00',
      sourceRun: 'round13-media-auth-web',
      source: 'real',
      behavior:
        'real：真实 reauth（口令）→ 弹窗；浏览器 navigator.credentials.create 由 CDP 虚拟认证器响应；RP ID=localhost',
    },
  ),
  flow(
    'wd-flow-webauthn-enroll-success',
    'web-desktop',
    'webauthn',
    'enroll-success',
    ['web-desktop/flows/webauthn/03-enroll-success.png'],
    'Web：WebAuthn 注册成功 → register/verify 20000；PG sys_user_mfa 启用凭据与虚拟认证器一致',
    {
      capturedAt: '2026-12-21T04:50:00+08:00',
      sourceRun: 'round13-media-auth-web',
      source: 'real',
      behavior:
        'real：真实 POST .../webauthn/register/options + register/verify 均 20000；断言 credentialId / status / mfa_setup',
    },
  ),
  flow(
    'wd-flow-webauthn-mfa-verified',
    'web-desktop',
    'webauthn',
    'mfa-verified',
    ['web-desktop/flows/webauthn/04-mfa-verified-webauthn.png'],
    'Web：登出重登落 /mfa-verified → 唯一 WebAuthn 卡片；allowCredentials 只含已注册凭据',
    {
      capturedAt: '2026-12-21T04:50:00+08:00',
      sourceRun: 'round13-media-auth-web',
      source: 'real',
      behavior:
        'real：密码登录 → /mfa-verified；真实 authenticate/options 的 allowCredentials = [已注册凭据 base64url]',
    },
  ),
  flow(
    'wd-flow-webauthn-home',
    'web-desktop',
    'webauthn',
    'home-after-login',
    ['web-desktop/flows/webauthn/05-home-after-webauthn-login.png'],
    'Web：同一虚拟凭据验证通过 → 首页（DB counter / last_used_at / 认证器 signCount 均递增）',
    {
      capturedAt: '2026-12-21T04:50:00+08:00',
      sourceRun: 'round13-media-auth-web',
      source: 'real',
      behavior:
        'real：虚拟认证器 get → authenticate/verify 20000 → 首页；服务端防重放 counter 递增 + last_used_at 落库',
    },
  ),
  flow(
    'wd-flow-qr-login-initiator-pending',
    'web-desktop',
    'qr-login',
    '02-initiator-pending',
    ['web-desktop/flows/qr-login/02-initiator-qr-pending.png'],
    'Web 发起端：真实开启 app.auth.qrcode=1 → 真实 POST /auth/qr/ticket → 等待确认（真票不入日志/截图）',
    {
      capturedAt: '2026-12-21T04:52:00+08:00',
      sourceRun: 'round13-media-auth-web',
      source: 'real',
      behavior:
        'real：Policy Center 临时开关（PATCH + TOTP step-up，finally 恢复原值）→ QR tab → 真实一次性票 → 渲染二维码',
    },
  ),
  flow(
    'wd-flow-qr-login-confirm-page',
    'web-desktop',
    'qr-login',
    '03-confirm-page',
    ['web-desktop/flows/qr-login/03-confirm-page.png'],
    'QR 确认端（第二设备上下文的已登录 root Web 会话）：/qr/confirm#t=<真实票> → 命中 scan → 展示站点/匹配码',
    {
      capturedAt: '2026-12-21T04:52:00+08:00',
      sourceRun: 'round13-media-auth-web',
      source: 'real',
      behavior:
        'real：第二设备上下文真实登录 root → /qr/confirm#t=<真实票> → 真实 POST /auth/qr/scan；确认页展示发起端 UA/站点/匹配码',
    },
  ),
  flow(
    'wd-flow-qr-login-confirm-approved',
    'web-desktop',
    'qr-login',
    '04-confirm-approved',
    ['web-desktop/flows/qr-login/04-confirm-approved.png'],
    'QR 确认端：点「确认登录」→ 真实 confirm 20000 → 页内「已确认登录，请回到发起端继续」',
    {
      capturedAt: '2026-12-21T04:52:00+08:00',
      sourceRun: 'round13-media-auth-web',
      source: 'real',
      behavior:
        'real：显式点击「确认登录」→ 真实 POST /auth/qr/confirm → approved 成功态（无注入）',
    },
  ),
  flow(
    'wd-flow-qr-login-initiator-approved',
    'web-desktop',
    'qr-login',
    '05-initiator-approved',
    ['web-desktop/flows/qr-login/05-initiator-approved.png'],
    'QR 发起端：真实 status 轮询到 APPROVED → 「已确认：<account>」+ 显式「进入管理后台」按钮（不自动登录）',
    {
      capturedAt: '2026-12-21T04:52:00+08:00',
      sourceRun: 'round13-media-auth-web',
      source: 'real',
      behavior:
        'real：发起端轮询 /auth/qr/status 看到 approved → 页面展示已确认账号 + 进入管理后台按钮（控制器不自动 exchange）',
    },
  ),
  flow(
    'wd-flow-qr-login-initiator-mfa',
    'web-desktop',
    'qr-login',
    '06-initiator-mfa-verified',
    ['web-desktop/flows/qr-login/06-initiator-mfa-verified.png'],
    'QR 发起端：exchange 拿到会话后新设备仍要求 MFA → 真实 40115 → /mfa-verified（真实 TOTP）',
    {
      capturedAt: '2026-12-21T04:52:00+08:00',
      sourceRun: 'round13-media-auth-web',
      source: 'real',
      behavior:
        'real：QR exchange 20000 后新设备受保护请求真实 40115 → /mfa-verified；输入真实 TOTP 后进首页',
    },
  ),
  flow(
    'wd-flow-qr-login-initiator-home',
    'web-desktop',
    'qr-login',
    '07-initiator-home',
    ['web-desktop/flows/qr-login/07-initiator-home.png'],
    'QR 发起端：TOTP 通过 → 首页（QR 跨端成功登录闭环；全链路无注入）',
    {
      capturedAt: '2026-12-21T04:52:00+08:00',
      sourceRun: 'round13-media-auth-web',
      source: 'real',
      behavior:
        'real：TOTP 通过 → 首页 sidebar 可见；QR ticket/scan/confirm/status/exchange/MFA 全真',
    },
  ),
  flow(
    'wd-flow-otp-login-code-sent',
    'web-desktop',
    'otp-login',
    'email-code-sent',
    ['web-desktop/flows/otp-login/01-email-code-sent.png'],
    'Web：新 admin 测试账号绑定邮箱登录 identity → 邮箱 OTP 登录 tab 真实发码（验证码不入日志/截图）',
    {
      capturedAt: '2026-12-21T05:49:00+08:00',
      sourceRun: 'round13-media-auth2-web',
      source: 'real',
      behavior:
        'real：真实身份绑定（check+bind，验证码从测试库 Redis 读）→ /auth 邮箱 tab → POST /auth/otp/send 20000 → 已发送态；EMAIL_HOST 指向本地不可达端口，未外发真实邮件',
    },
  ),
  flow(
    'wd-flow-otp-login-mfa-verified',
    'web-desktop',
    'otp-login',
    'mfa-verified',
    ['web-desktop/flows/otp-login/02-mfa-verified.png'],
    'Web：真实验证码 → POST /auth/otp/verify 20000 → /mfa-verified（真实 TOTP）',
    {
      capturedAt: '2026-12-21T05:49:00+08:00',
      sourceRun: 'round13-media-auth2-web',
      source: 'real',
      behavior: 'real：6 位真实验证码（Redis 读入内存）→ otp/verify 20000 → /mfa-verified 卡片',
    },
  ),
  flow(
    'wd-flow-otp-login-home',
    'web-desktop',
    'otp-login',
    'home-after-login',
    ['web-desktop/flows/otp-login/03-home-after-otp-login.png'],
    'Web：OTP 登录 + TOTP 通过 → 首页（新 admin 测试账号；用后清理）',
    {
      capturedAt: '2026-12-21T05:49:00+08:00',
      sourceRun: 'round13-media-auth2-web',
      source: 'real',
      behavior:
        'real：OTP verify → /mfa-verified → 真实 TOTP → 首页 sidebar；测试账号 finally 删除',
    },
  ),
  // ── 后续⑦ · 忘记密码完整重置（round13-media-auth2-web：独立匿名上下文；真实 OTP + OPAQUE）───
  flow(
    'wd-flow-forgot-password-entry',
    'web-desktop',
    'forgot-password',
    '01-entry-dialog',
    ['web-desktop/flows/forgot-password/01-entry-dialog.png'],
    'Web：匿名 /auth → 「忘记密码？」→ 邮箱 OTP + OPAQUE 重置弹窗（入口，未登录）',
    {
      capturedAt: '2026-12-21T05:50:00+08:00',
      sourceRun: 'round13-media-auth2-web',
      source: 'real',
      behavior:
        'real：匿名上下文（未登录）在 /auth 点「忘记密码？」打开 AuthForgetPassword 弹窗；无注入、无本地会话',
    },
  ),
  flow(
    'wd-flow-forgot-password-code-sent',
    'web-desktop',
    'forgot-password',
    '02-code-sent',
    ['web-desktop/flows/forgot-password/02-code-sent.png'],
    'Web：忘记密码弹窗填邮箱 → 真实 POST .../password/forget/send 20000 → 60s 倒计时（验证码不入日志/截图）',
    {
      capturedAt: '2026-12-21T05:50:00+08:00',
      sourceRun: 'round13-media-auth2-web',
      source: 'real',
      behavior:
        'real：等满 60s OTP 冷却（未绕过限流）后真实发送；EMAIL_HOST=127.0.0.1:1 不发真实邮件；验证码只从测试库 Redis 读入内存，不落日志/截图',
    },
  ),
  flow(
    'wd-flow-forgot-password-new-password',
    'web-desktop',
    'forgot-password',
    '03-new-password-filled',
    ['web-desktop/flows/forgot-password/03-new-password-filled.png'],
    'Web：忘记密码弹窗填新口令 + 确认（password 类型；验证码框此时为空 → 截图不含码/口令明文）',
    {
      capturedAt: '2026-12-21T05:50:00+08:00',
      sourceRun: 'round13-media-auth2-web',
      source: 'real',
      behavior: 'real：新口令两框已填（圆点遮罩）；验证码框留空截图，随后才填 Redis 真码并提交',
    },
  ),
  flow(
    'wd-flow-forgot-password-reset-success',
    'web-desktop',
    'forgot-password',
    '04-reset-success',
    ['web-desktop/flows/forgot-password/04-reset-success.png'],
    'Web：真实 OPAQUE password/forget/start → finish 均 20000 → 弹窗关闭回登录页（成功 toast）',
    {
      capturedAt: '2026-12-21T05:50:00+08:00',
      sourceRun: 'round13-media-auth2-web',
      source: 'real',
      behavior:
        'real：forget/start（OTP 验码 + OPAQUE registration start）20000 → forget/finish（registration record 落库）20000 → 弹窗关闭，登录页显示成功 toast',
    },
  ),
  flow(
    'wd-flow-forgot-password-login-new-password',
    'web-desktop',
    'forgot-password',
    '05-login-new-password',
    ['web-desktop/flows/forgot-password/05-login-new-password.png'],
    'Web：重置后回 /auth，填测试账号 + 新口令（password 类型遮罩）→ 准备提交',
    {
      capturedAt: '2026-12-21T05:50:00+08:00',
      sourceRun: 'round13-media-auth2-web',
      source: 'real',
      behavior:
        'real：因重置已登出，匿名登录页填新口令；随后 Enter 提交（旧 OPAQUE 凭据已被 forget/finish 覆盖）',
    },
  ),
  flow(
    'wd-flow-forgot-password-mfa-verified',
    'web-desktop',
    'forgot-password',
    '06-mfa-verified',
    ['web-desktop/flows/forgot-password/06-mfa-verified-after-reset.png'],
    'Web：新口令登录 → 真实 /mfa-verified（TOTP 身份认证器卡片）',
    {
      capturedAt: '2026-12-21T05:50:00+08:00',
      sourceRun: 'round13-media-auth2-web',
      source: 'real',
      behavior: 'real：新口令通过 OPAQUE 校验 → 账号 MFA 仍生效 → /mfa-verified（真实 TOTP 卡片）',
    },
  ),
  flow(
    'wd-flow-forgot-password-home',
    'web-desktop',
    'forgot-password',
    '07-home-after-new-password',
    ['web-desktop/flows/forgot-password/07-home-after-new-password.png'],
    'Web：真实 TOTP 通过 → 首页（匿名忘记密码 → OPAQUE 重置 → 新口令登录闭环）',
    {
      capturedAt: '2026-12-21T05:50:00+08:00',
      sourceRun: 'round13-media-auth2-web',
      source: 'real',
      behavior:
        'real：真实 TOTP → 首页 sidebar；旧 OPAQUE 凭据已被 forget/finish 覆盖；测试账号 finally 删除（未单独断言旧口令失败）',
    },
  ),
]

/* -------------------------------------------------------------------------- */
/* 后续⑧：v3-only 真端验证 + 缺失错误码证据（round14-v3-web）                    */
/* -------------------------------------------------------------------------- */

const V3_AT = '2026-12-21T10:55:00+08:00'
const V3_RUN = 'round14-v3-web'
const V3_NET_REDACTION = [
  '请求头只记 X-Sign-Version/X-Sign/X-Nonce/X-Timestamp（无 token/cookie）',
  '响应只记 code/msg/meta.reason + X-Response-Sign',
  '无完整 deviceId',
]

function v3Net(
  id: string,
  code: number | null,
  step: string,
  files: string[],
  caption: string,
  behavior: string,
  source: MediaSource = 'real',
): MediaItem {
  return {
    id,
    surface: 'web-desktop',
    coversSurfaces: ['admin', 'desktop'],
    kind: 'error',
    code,
    flow: 'v3-error-network',
    step,
    evidenceType: 'network',
    files,
    video: null,
    caption,
    behavior,
    redaction: V3_NET_REDACTION,
    requiresUI: false,
    status: 'captured',
    source,
    capturedAt: V3_AT,
    sourceRun: V3_RUN,
  }
}

/**
 * v3-only 真端证据（`round14-media-v3.spec.ts` + `probe-v3-errors.ts`）：
 * `real` = 真实 server 响应（请求头 / 会话状态由测试 harness 受控构造）；
 * `real-tampered` = 真实 v3 签名响应在传输中被测试代理改 body / 去签 → 客户端真实验签 40099。
 */
const V3_ITEMS: MediaItem[] = [
  flow(
    'wd-v3-flow-login-page',
    'web-desktop',
    'login-v3',
    '01-login-page',
    ['web-desktop/flows/login-v3/01-login-page.png'],
    'Web（v3-only）：真实 /auth 登录页（登录前）',
    {
      capturedAt: V3_AT,
      sourceRun: V3_RUN,
      behavior:
        'real：v3-only 构建真实 /auth；同一次运行捕获 boot / 登录期间 v3-pre / v3 / 响应签头（web-desktop/captures/v3-login-network.json）',
    },
  ),
  flow(
    'wd-v3-flow-mfa',
    'web-desktop',
    'login-v3',
    '02-mfa-verified',
    ['web-desktop/flows/login-v3/02-mfa-verified.png'],
    'Web（v3-only）：真实 /mfa-verified（MFA-pending 阶段；请求用 pk1 v3-pre）',
    {
      capturedAt: V3_AT,
      sourceRun: V3_RUN,
      behavior:
        'real：OPAQUE 登录后真实 40115 → /mfa-verified；该阶段请求带 v3.pk1-…（v3-pre），响应无响应签',
    },
  ),
  flow(
    'wd-v3-flow-home',
    'web-desktop',
    'login-v3',
    '03-home-after-login',
    ['web-desktop/flows/login-v3/03-home-after-login.png'],
    'Web（v3-only）：真实 TOTP 通过 → sk1 登记 → 首页（sk1 v3 请求）',
    {
      capturedAt: V3_AT,
      sourceRun: V3_RUN,
      behavior:
        'real：TOTP 通过 → /auth/session-key/challenge+register → 之后请求 v3.sk1-…；/system/user/lock/read 响应带 X-Response-Sign: v3.…',
    },
  ),
  flow(
    'wd-v3-flow-healed',
    'web-desktop',
    'login-v3',
    '04-healed-system-user',
    ['web-desktop/flows/login-v3/04-healed-system-user.png'],
    'Web（v3-only）：40126 / 40113 真实自愈后 /system/user 正常',
    {
      capturedAt: V3_AT,
      sourceRun: V3_RUN,
      behavior:
        'real：篡改 X-Sign → 40126 重签；X-Timestamp 越窗 → 40113 重签 → 重放 20000；无弹窗/无登出（40101 / 40120 由 probe 真触发并经 refresh 自愈）',
    },
  ),
  flow(
    'wd-v3-flow-40125-healed',
    'web-desktop',
    'login-v3',
    '06-40125-self-healed',
    ['web-desktop/flows/login-v3/06-40125-self-healed.png'],
    'Web（v3-only）：F-V3-1 修复后 40125 no_session_key → reconcile → 重新登记 → 重放 20000（/system/user 正常）',
    {
      capturedAt: V3_AT,
      sourceRun: V3_RUN,
      behavior:
        'real（F-V3-1 复验，ee441cac1）：删会话 sessionKeys → 40125 no_session_key → heal 先 reconcile（status）→ 重新 challenge + register 20000 → 重放 /system/user/list 20000；无 toast / 无登出（capture-log-v3-heal.json）',
    },
  ),
  flow(
    'wd-v3-flow-preauth-heal',
    'web-desktop',
    'login-v3',
    '05-preauth-key-heal',
    ['web-desktop/flows/login-v3/05-preauth-key-heal.png'],
    'Web（v3-only）：v3-pre 40125 preauth_key_required 自愈后登录成功 → 首页',
    {
      capturedAt: V3_AT,
      sourceRun: V3_RUN,
      behavior:
        'real：删设备 pk1 后提交登录 → /auth/opaque/login/start 40125 → ensurePreAuthKeyRegistered（/security/sign/initial 20000）→ 新 pk1 重放登录 20000 → MFA → 首页',
    },
  ),
  flow(
    'wd-v3-40099-response-signature-tampered',
    'web-desktop',
    'v3-response-signature',
    '40099-tampered',
    ['web-desktop/errors/40099-response-signature-tampered.png'],
    'Web：40099 response-signature（真实 v3 响应被改 body）→ toast「响应完整性校验失败，请重试」',
    {
      capturedAt: V3_AT,
      sourceRun: V3_RUN,
      source: 'real-tampered',
      kind: 'error',
      code: 40099,
      behavior:
        'real-tampered：真实 /system/user/lock/read 20000 带 X-Response-Sign v3，测试代理改 body 并保留原签名 → 客户端验签失败 → 40099 stage=response-signature → toast；启动请求被阻断，页面未完成渲染（截图仅 toast + 空白）',
    },
  ),
  flow(
    'wd-v3-40099-response-signature-missing',
    'web-desktop',
    'v3-response-signature',
    '40099-missing',
    ['web-desktop/errors/40099-response-signature-missing.png'],
    'Web：40099 response-signature（真实 v3 响应去 X-Response-Sign 头）→ toast「响应完整性校验失败，请重试」',
    {
      capturedAt: V3_AT,
      sourceRun: V3_RUN,
      source: 'real-tampered',
      kind: 'error',
      code: 40099,
      behavior:
        'real-tampered：真实 /system/user/lock/read 20000 去 X-Response-Sign 头（保留 body）→ 会话白名单强制层 missing → 40099 stage=response-signature → toast',
    },
  ),
  flow(
    'wd-v3-40127-real-revoked',
    'web-desktop',
    'v3-session-key-revoked',
    '40127-real',
    ['web-desktop/errors/40127-key-state-revoked-real.png'],
    'Web：真实 40127（key_state_revoked）→ /auth login-notice「会话已结束 / 会话签名密钥已失效，请重新登录。」',
    {
      capturedAt: V3_AT,
      sourceRun: V3_RUN,
      kind: 'error',
      code: 40127,
      behavior:
        'real：把本会话 sessionKeys.state 置 revoked（Redis 受控服务端状态，保留会话记录）→ 下一次请求由真实 SignGuard 返回 40127 meta.reason=key_state_revoked → 客户端终态清态 → /auth 一次性 banner；区别于既有 canonical 注入图',
    },
  ),
  flow(
    'wd-v3-40128-real',
    'web-desktop',
    'v3-register-40128',
    '40128-real',
    ['web-desktop/errors/40128-challenge-invalid-real.png'],
    'Web：40128 challenge_invalid（真实）→ toast「签名登记校验失败，请重新获取挑战后重试」',
    {
      capturedAt: V3_AT,
      sourceRun: V3_RUN,
      kind: 'error',
      code: 40128,
      behavior:
        'real（F-V3-1 修复后可达）：删 sessionKeys → 40125 → heal 发起真实 challenge/register；测试代理把 register.challengeId 改为不存在形态合法值 sc_0…0（2 次）→ 服务端 40128 challenge_invalid → UI toast「签名登记校验失败，请重新获取挑战后重试」；旧 injected-response toast 图保留',
    },
  ),
  flow(
    'wd-v3-40125-divergence',
    'web-desktop',
    'v3-session-key-required',
    '40125-no-session-key-divergence',
    ['web-desktop/errors/40125-no-session-key-not-healed.png'],
    'Web（F-V3-1 修复前证据）：40125 no_session_key → 未自愈 toast「当前会话需要启用新的请求签名密钥，请重试或重新登录」',
    {
      capturedAt: V3_AT,
      sourceRun: V3_RUN,
      kind: 'error',
      code: 40125,
      behavior:
        'real（F-V3-1 修复前，ee441cac1 已修）：删 sessionKeys → 40125 no_session_key（2 次）→ 当时 sessionKeyHeal 复用本地 active key（不查 status / 不重新登记）→ 重放仍 40125 → toast；修复后真验见 wd-v3-flow-40125-healed（06-40125-self-healed.png）+ capture-log-v3-heal.json',
    },
  ),
  v3Net(
    'wd-v3-net-40112',
    40112,
    '40112',
    ['web-desktop/captures/v3-probe-errors.json'],
    'Web 网络证据：40112（X-Sign-Version 缺失 / 2 / 未知）→ 40112；旧版本头不回退 v2、不产生 40129',
    'real（API 探针）：真实 v3 签名 + 受控版本头（缺 / 2 / 4）→ 40112；另 40112 的 v3-pre 场景。浏览器侧自愈（失效材料重签）本轮未单独复采（静默无 UI）',
  ),
  v3Net(
    'wd-v3-net-40113',
    40113,
    '40113',
    ['web-desktop/captures/v3-heal-network.json'],
    'Web 网络证据：X-Timestamp 越窗 → 40113 → 客户端重签重放 20000',
    'real：浏览器真实请求把 X-Timestamp 改到 20 分钟前 → 服务端 40113 → 客户端 sign 重放（新 timestamp + nonce）→ 20000；无 UI 变化',
  ),
  v3Net(
    'wd-v3-net-40125',
    40125,
    '40125',
    [
      'web-desktop/captures/v3-heal-network.json',
      'web-desktop/captures/v3-preauth-heal-network.json',
      'web-desktop/captures/v3-probe-errors.json',
    ],
    'Web 网络证据：40125 no_session_key（F-V3-1 已修：reconcile → 重新登记 → 20000）/ preauth_key_required（重登记 pk1 自愈）',
    'real：F-V3-1 修复（ee441cac1）复验——删 sessionKeys → 40125 no_session_key → heal 先 reconcile（status）→ 重新 challenge + register 20000 → 重放 20000（无 toast/无登出）；另：删设备 pk1 后登录 → 40125 preauth_key_required → /security/sign/initial 20000 → 登录重放 20000 → 首页；probe 另含 40125 两 reason + 修复前对照记录',
  ),
  v3Net(
    'wd-v3-net-40126',
    40126,
    '40126',
    ['web-desktop/captures/v3-heal-network.json', 'web-desktop/captures/v3-probe-errors.json'],
    'Web 网络证据：篡改 X-Sign → 40126 signature_invalid → 重签 20000；probe 覆盖 9 个 reason',
    'real：浏览器首请求篡改 X-Sign → 40126 signature_invalid → 客户端 resign（新 nonce）→ 20000；probe 另覆盖 envelope_invalid / unknown_kid / nonce_invalid / timestamp_invalid / nonce_replay / preauth_envelope_invalid / preauth_signature_invalid / preauth_key_unknown / preauth_nonce_replay',
  ),
  v3Net(
    'wd-v3-net-40127',
    40127,
    '40127',
    ['web-desktop/captures/v3-failure-network.json', 'web-desktop/captures/v3-probe-errors.json'],
    'Web 网络证据：真实 40127 key_state_revoked → 终态 → /auth banner；probe 覆盖 already_registered',
    'real：sessionKeys.state=revoked → 40127 key_state_revoked → /auth login-notice；probe：已有 active 时 challenge(register) → 40127 already_registered；revoke 后旧 key → 40127 key_state_revoked',
  ),
  v3Net(
    'wd-v3-net-40128',
    40128,
    '40128',
    ['web-desktop/captures/v3-40128-network.json', 'web-desktop/captures/v3-probe-errors.json'],
    'Web 网络证据：40128 challenge_invalid（真实浏览器：40125 heal 的 register challengeId 被改）+ probe pop_invalid / challenge_invalid',
    'real：F-V3-1 修复后 40125 heal 真实发起 challenge/register；测试代理把 register.challengeId 改为不存在的 sc_0…0（2 次）→ 40128 challenge_invalid → toast「签名登记校验失败，请重新获取挑战后重试」；probe 另覆盖 pop_invalid / challenge_invalid（已用 challenge）',
  ),
  v3Net(
    'wd-v3-net-40099',
    40099,
    '40099',
    ['web-desktop/captures/v3-failure-network.json'],
    'Web 网络证据：40099 response-signature（真实响应被改 body / 去签 → 客户端 40099 → toast）',
    'real-tampered：真实 /system/user/lock/read 20000 带 X-Response-Sign v3；测试代理改 body 保留签名 或 去掉响应签头 → 客户端验签失败合成 40099 stage=response-signature → toast「响应完整性校验失败，请重试」',
    'real-tampered',
  ),
  v3Net(
    'wd-v3-net-40101',
    40101,
    '40101',
    ['web-desktop/captures/v3-probe-errors.json'],
    'Web 网络证据：无效 AT → 40101 → refresh → 重放 20000',
    'real（probe）：v3 签名合法但 Authorization 为无效 AT → 40101 → client.refresh() 换新 AT → 原 v3 请求重放 20000；浏览器侧 refresh 轮换与 boot 竞态（40102 rotate）不稳定，未纳入 UI 用例',
  ),
  v3Net(
    'wd-v3-net-40120',
    40120,
    '40120',
    ['web-desktop/captures/v3-probe-errors.json'],
    'Web 网络证据：INCR authzVersion → 40120 → refresh（新 AT av=1）→ 重放 20000',
    'real（probe）：Redis 真实 INCR AUTH:USER:VERSION:<userId> → 旧 AT av 落后 → 40120 → client.refresh() → 新 AT av=1 → 原 v3 请求重放 20000；浏览器侧 SPA 并发 40120 会触发 refresh 竞态（40102 rotate），未在 UI 用例重复',
  ),
  v3Net(
    'wd-v3-net-40111',
    40111,
    '40111',
    ['web-desktop/captures/v3-probe-errors.json'],
    'Web 网络证据：伪造签名 CAP cookie → 40111 → 换真 CAP 重放 20000',
    'real（API 探针）：真实 sk1 v3 签名 + 用 cookie secret 签的畸形 CAPJS_TOKEN（非 cap.js 形态）→ 40111 → refreshCapToken 换真凭据 → 20000；既有 not-allowed 页面渲染图保留',
  ),
  v3Net(
    'wd-v3-net-42900',
    42900,
    '42900',
    ['web-desktop/captures/v3-probe-errors.json'],
    'Web 网络证据：同 realIp 60s 内第 5 次 POST /system/device/initial → 42900',
    'real（API 探针）：同一 X-Forwarded-For 连续 5 次 device/initial，前 4 次 20000、第 5 次 42900（真实限流桶）；既有 not-allowed 页面渲染图保留',
  ),
  v3Net(
    'wd-v3-net-probe-all',
    null,
    'probe-all',
    ['web-desktop/captures/v3-probe-errors.json'],
    'Web 网络证据：v3-only 错误码 API 探针 35 场景全匹配（含 40129 reserved 不产生）',
    'real（API 探针，probe-v3-errors.ts）：真实 backend + 真实 v3(sk1)/v3-pre(pk1) 签名，35 场景 matched=35；覆盖 40112 / 40125 / 40126 / 40127 / 40128 / 40113 / 40111 / 42900 / 40120 与响应签 v3（lock/read）；40129 仅枚举证据（无 emit）',
  ),
]

/** 后续⑤ 重采（角色数 seed / native 40118 文案修复生效后）与认证流程的时间 / run 机器口径 */
const RECAPTURE_WEB_AT = '2026-12-21T04:28:00+08:00'
const RECAPTURE_MINI_AT = '2026-12-21T04:45:00+08:00'
const RECAPTURE_MOBILE_AT = '2026-12-21T04:47:00+08:00'

const ITEMS_MAPPED: MediaItem[] = RAW_ITEMS.map((item) => {
  if (item.sourceRun === 'round13-media-expansion-web') {
    return {
      ...item,
      capturedAt: RECAPTURE_WEB_AT,
      sourceRun: 'round13-media-recapture-web',
    }
  }
  if (item.sourceRun === 'round13-media-expansion-miniapp') {
    return {
      ...item,
      capturedAt: RECAPTURE_MINI_AT,
      sourceRun: 'round13-media-recapture-miniapp',
    }
  }
  if (item.sourceRun === 'round13-media-expansion-mobile') {
    return {
      ...item,
      capturedAt: RECAPTURE_MOBILE_AT,
      sourceRun: 'round13-media-recapture-mobile',
    }
  }
  return item
})

/** 既有 146 items（后续①–⑦） + 后续⑧ v3-only 真端证据（V3_ITEMS）。 */
export const ITEMS: MediaItem[] = [...ITEMS_MAPPED, ...V3_ITEMS]

/** 关键「未采集」项（不入 files；覆盖矩阵之外，文档站未采集清单说明原因） */
export const NOT_CAPTURED: Array<{
  id: string
  surface: string
  area: string
  reason: string
  alternative: string
}> = [
  {
    id: 'nc-cap-40116-40117-native',
    surface: 'miniapp+mobile',
    area: '40116 / 40117 CAP 交互',
    reason: 'native 是静默自动求解（WASM PoW / 隐藏 widget），无可见弹层；本轮未单独录网络序列',
    alternative: '单测 / API spec；Web 有 40116 / 40117 真实弹窗截图',
  },
  {
    id: 'nc-40119-mobile',
    surface: 'mobile',
    area: '40119 step-up 页（mobile）',
    reason:
      'mobile 当前没有会调用 sensitive 守卫的真实 UI 入口（views 无改密 / 安全身份操作；api/sensitive.ts 只被 step-up 页自身消费）；未用注入冒充真实触发',
    alternative:
      'Web VerifyAuth 弹窗 + miniapp pages/step-up 已真采；mobile 由单测 / error-presentation 覆盖',
  },
  {
    id: 'nc-native-40114',
    surface: 'miniapp+mobile',
    area: '40114「MFA 未开启」native 落点',
    reason:
      'miniapp/mobile 对无 MFA 会话有 post-login 拦截（留登录页提示去绑定），未形成非登录页 40114 落点；本轮未构造/绕过该守卫',
    alternative:
      'Web 已真采无 MFA 用户 40114 → /mfa-required 设置页；native 40115 落点已真采（miniapp pages/mfa、mobile login?step=mfa）',
  },
  {
    id: 'nc-qr-cross-device-success',
    surface: 'web-desktop+desktop',
    area: 'Desktop loopback 真握手 / Electron 原生确认框 / 深链实际唤起（QR 跨端成功已由后续⑤真采）',
    reason:
      '后续⑤ `round13-media-auth-web` 已真采 QR 跨端成功（发起端 Web 拿真票 + 第二设备上下文的已登录 Web 确认端点「确认登录」→ 发起端 exchange 到首页，无注入）；Desktop Electron 原生确认框 / loopback 真握手需真 Electron 壳 + 第二端握手，本轮未重跑（不伪造）',
    alternative:
      'Round12 `v3-e2e-full` 真 Electron 壳登录证据（desktop-shell-home/data）+ journey/device-login.spec.ts 真 E2E；Web 发起端 / 等待态已采',
  },
  {
    id: 'nc-oauth-full-flow',
    surface: 'all',
    area: 'OAuth（Google/GitHub/Gitee）成功回调、OTP 自动注册（app realm 新用户）、MFA 首次绑定（native）',
    reason:
      'OAuth 成功回调需真实外部 provider 账号 + 可达回调地址（本栈回调不属于 4173，且为外部真实账号，不伪造）；OTP 自动注册需 `app.auth.*.newUserSignup=1` 的 app realm（miniapp/mobile）入口，本轮已真采 admin 测试账号的邮箱 OTP 登录，未采 app realm 新用户自动注册；MFA 首次绑定由 journey E2E 覆盖。**忘记密码 → OPAQUE 重置** 已由后续⑦ `round13-media-auth2-web` 真实采齐（见 `wd-flow-forgot-password-*`），不在此列',
    alternative:
      '后续⑤ `round13-media-auth-web`（WebAuthn / QR 成功 / 邮箱 OTP 登录）；后续⑦ `round13-media-auth2-web`（忘记密码完整重置 7 张）；journey/mfa-totp-bind；OAuth 仅入口 / 40107 错误码由 error-presentation 单测与 API spec 覆盖',
  },
  {
    id: 'nc-v3-residual',
    surface: 'web-desktop',
    area: '40011·40012 换钥重签 / 40101·40120 浏览器 UI 路径 / 40129 reserved',
    reason:
      'v3-only 已真采 40112/40113/40125/40126/40127/40128/40099/40111/42900/40101/40120；F-V3-1 已修（ee441cac1）并真验：40125 no_session_key → reconcile → 重新登记 → 20000；40128 真实 challenge_invalid → toast 已真采。未采：40011/40012 换钥重签需构造 RSA 信封；40101/40120 由 probe 真实 API + refresh 自愈覆盖（浏览器侧 refresh 轮换竞态 40102 rotate，未纳入 UI 用例）；40129 仅保留枚举、不产生（`X-Sign-Version: 2` → 40112）',
    alternative:
      '后续⑧ `probe-v3-errors.json`（35 场景全匹配）+ `capture-log-v3-*.json` + `06-40125-self-healed.png` / `40128-challenge-invalid-real.png`；40011/40012 由单测 / API spec 覆盖',
  },
  {
    id: 'nc-v3-native',
    surface: 'miniapp+mobile',
    area: 'v3-only 真端回归（WeChat DevTools / Android AVD）',
    reason:
      '本轮 WeChat DevTools 9421 与 AVD emulator-5554 均未启动；未跑 miniapp DevTools v3 smoke 与 mobile `test:e2e:android:flow`。Web 真端 + 真实协议（v3/v3-pre）已验',
    alternative:
      '`round14-v3-web` 真端（v3 登录 / MFA / 自愈 / 40099 / 40127）+ `probe-v3-errors.ts` + `risk/cap`·`risk/sensitive-verify`·`risk/auth-matrix`；native 沿用既有 Round13 影像与单测',
  },
  {
    id: 'nc-revoke-reasons',
    surface: 'web-desktop',
    area: 'socket force:quit 的登录页 banner（40102 forceQuitOnline）',
    reason:
      '后续⑦ 已在 `57c853cb` 重建的 admin 构建上去掉 WebSocket addInitScript / `/socket/**` 阻断重采 5 码：40109/40121 真实 socket.io 收到 FORCE_QUIT（FORCE_IMMEDIATE_SIGNOUT）但 code-specific banner 未被覆盖，40123/40124/40127 不受影响（capture-log 记录 `socket.connected=true` + force:quit 帧）。真正由服务端主动发起的 40102 forceQuitOnline 登录页 banner 仍未单独截图，由既有 journey E2E 覆盖',
    alternative:
      'session-end 单测 + force-quit journey E2E；后续⑦ `round13-media-final2-web` real-socket 重采',
  },
  {
    id: 'nc-video',
    surface: 'all',
    area: '关键流程视频 / GIF',
    reason:
      '可选项目；后续⑦ 优先忘记密码完整重置 + F5 去 stub 重采 + 文档收口，未录视频（不伪造动图；Playwright recordVideo 未启用）',
    alternative: '逐步骤截图 + capture-log / 网络 envelope 序列',
  },
]
