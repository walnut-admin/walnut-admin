/**
 * 影像策展清单（唯一手写来源）——`build-media-index.ts` 据此校验文件、算 hash、汇总覆盖矩阵。
 * 每个条目必须对应真实截图；未采集用 `status: 'not-captured'` 并在文档站「未采集清单」说明原因。
 * LINK: apps/docs/src/zh-CN/content/errors/evidence.md
 */

export type MediaSurface = 'web-desktop' | 'miniapp' | 'mobile'
export type MediaStatus = 'captured' | 'pending' | 'not-captured'
/** 影像来源：真实触发 / 真实请求上注入 canonical 错误壳（UI 链路真实）/ 页面渲染直达。 */
export type MediaSource = 'real' | 'injected-response' | 'page-render'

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

export const ITEMS: MediaItem[] = [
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
]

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
    id: 'nc-qr-device-inline-codes',
    surface: 'web-desktop',
    area: '40050–40057 QR / 40060–40066 设备一键登录 inline 状态码',
    reason:
      '本轮只采登录页入口（短信 / 邮箱 / 忘记密码弹窗）；default 栈能力探测未启用扫码登录 tab（登录页仅 账号/短信/邮箱 3 tab）；逐码需 QR 状态机多端推进或 Desktop loopback 真实握手',
    alternative: 'QR 状态机单测 / 既有 journey/device-login.spec.ts；页面入口已真采',
  },
  {
    id: 'nc-oauth-full-flow',
    surface: 'all',
    area: 'OAuth（Google/GitHub/Gitee）、QR 跨端确认、Desktop loopback 一键登录、WebAuthn、OTP 发送+验证、注册/忘记完整重置',
    reason:
      '需真实外部 OAuth、第二设备、真实身份验证器 / 邮件短信通道；本轮只采登录入口 UI（真实 /auth tab + 忘记密码弹窗），不伪造成功态',
    alternative:
      'Round12 报告与既有 journey E2E（device-login / webauthn / mfa-totp-bind）；登录入口截图见 evidence',
  },
  {
    id: 'nc-v3-self-heal',
    surface: 'all',
    area: '40125–40129 自愈网络序列 / 40099+response-signature / 40111、42900 触发链 / 40605 自愈失败',
    reason:
      'v3 默认 SIGN_V3_MODE=off；40099/40111/42900 的触发需构造签名/限流状态；本轮只做 canonical 注入与页面渲染，不伪造自愈序列',
    alternative: '单测 / API spec / Round12 v3-full 报告',
  },
  {
    id: 'nc-revoke-reasons',
    surface: 'web-desktop',
    area: '40109 / 40121 / 40123 / 40124 / 40127 原因 banner（及 socket force:quit）',
    reason: '未逐个触发（改密 40102 updatePass 已真采）；force:quit 由既有 journey E2E 覆盖',
    alternative: 'session-end 单测 + force-quit journey E2E',
  },
  {
    id: 'nc-video',
    surface: 'all',
    area: '关键流程视频 / GIF',
    reason: '可选项目；本轮优先截图扩覆盖与 native 页面真采，未录音视频（不伪造动图）',
    alternative: '逐步骤截图 + capture-log / 网络 envelope 序列',
  },
]
