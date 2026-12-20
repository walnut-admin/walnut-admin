/**
 * 影像策展清单（唯一手写来源）——`build-media-index.ts` 据此校验文件、算 hash、汇总覆盖矩阵。
 * 每个条目必须对应真实截图；未采集用 `status: 'not-captured'` 并在文档站「未采集清单」说明原因。
 * LINK: apps/docs/src/zh-CN/content/errors/evidence.md
 */

export type MediaSurface = 'web-desktop' | 'miniapp' | 'mobile'
export type MediaStatus = 'captured' | 'pending' | 'not-captured'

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
    capturedAt: options.capturedAt ?? '2026-12-21T00:20:00+08:00',
    sourceRun: options.sourceRun ?? 'round12-v3-full',
  }
}

const R12 = '2026-12-21T00:20:00+08:00'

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
    id: 'nc-40118-native',
    surface: 'miniapp+mobile',
    area: '40118 账号锁定页',
    reason: '时间窗优先给了设备封禁 / 锁定与 40102；未在 DevTools / AVD 触发 LockGuard',
    alternative: '端单测 / 构建；Web 有真实 /lock + AccountLockBanner 截图',
  },
  {
    id: 'nc-40119-native',
    surface: 'miniapp+mobile',
    area: '40119 step-up 页',
    reason: '未在 native 真机触发敏感接口 40119',
    alternative: '单测（error-p2 / error-presentation）；Web 有 VerifyAuth 弹窗截图',
  },
  {
    id: 'nc-oauth-qr-loopback-webauthn',
    surface: 'all',
    area: 'OAuth / QR 跨端 / 桌面 loopback / WebAuthn / OTP 登录',
    reason: '本轮影像聚焦登录主链与 B2 新 UI；这些流程需外部 OAuth / 第二设备 / 真实身份验证器',
    alternative: 'Round12 报告与既有 journey E2E（device-login / webauthn / mfa-totp-bind）',
  },
  {
    id: 'nc-v3-self-heal',
    surface: 'all',
    area: '40125–40129 自愈 / 40099 response-signature / 40122',
    reason: 'v3 默认 SIGN_V3_MODE=off；需指定环境或触发注入，本轮未录网络序列',
    alternative: '单测 / API spec / Round12 v3-full 报告',
  },
  {
    id: 'nc-revoke-reasons',
    surface: 'web-desktop',
    area: '40109 / 40121 / 40123 / 40124 / 40127 原因',
    reason: '未逐个触发（改密 40102 updatePass 已采）；socket force:quit 由既有 E2E 覆盖',
    alternative: 'session-end 单测 + force-quit journey E2E',
  },
]
