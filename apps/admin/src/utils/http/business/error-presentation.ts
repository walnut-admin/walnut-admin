import type {
  ErrorAction,
  ErrorNotAllowedReason,
  ErrorPresentationCopy,
  ErrorResolution,
  ErrorSeverity,
  ErrorStage,
  ErrorTag,
  SessionEndNotice,
} from '@walnut/error-presentation'
import type { LoginNotice } from './error-flow-state'
import {
  ALL_ERROR_CODES,
  describeSessionEndNotice,
  resolveErrorPresentation,
} from '@walnut/error-presentation'

/**
 * admin（Web + Desktop 共用同一构建）对 `@walnut/error-presentation` 的**唯一适配层**。
 *
 * 分工（L2/L3 边界，见 `packages/business/error-presentation/README.md`）：
 * - `@walnut/error-presentation` 决定「码 + 端 + meta/stage → 用户看到什么 / 去哪 / 什么语气」；
 * - 本文件只做**机械翻译**：web surface 固定、copy key→i18n→中文 fallback、page 槽位→admin 路由
 *   的受控集合判定；不复制 90 码表、不写业务动作（refresh / retry 预算仍归 `@walnut/request`）。
 * - 路由跳转 / toast / 弹窗 / 状态记录在 `effects.ts` / `device-page.ts` / 各页面里。
 */

/** 三套端口径里的 Web + Desktop：共用 admin 构建，surface 固定 `web`。 */
export const ADMIN_ERROR_SURFACE = 'web' as const

export interface AdminErrorContext {
  meta?: Record<string, unknown>
  stage?: ErrorStage
}

/** 解析一个码在 admin（web surface）下的表现。`context.meta` 是未信任 wire 输入，只读。 */
export function resolveAdminError(code: number, context: AdminErrorContext = {}): ErrorResolution {
  const hasContext = context.meta !== undefined || context.stage !== undefined
  return resolveErrorPresentation({
    code,
    surface: ADMIN_ERROR_SURFACE,
    ...(hasContext
      ? {
          context: {
            ...(context.meta === undefined ? {} : { meta: context.meta }),
            ...(context.stage === undefined ? {} : { stage: context.stage }),
          },
        }
      : {}),
  })
}

/**
 * 40117 无感刷新失败（空 token / 刷新抛错）时应展示的表现。
 * Web 的 `stage:'cap-refresh-failed'` variant → `dialog + reopen-cap`；由 `createAdminCapPort` 消费。
 */
export function resolveCapRefreshFailure(): ErrorResolution {
  return resolveAdminError(40117, { stage: 'cap-refresh-failed' })
}

export type ErrorCopyPart = 'title' | 'message'

/**
 * resolver copy key → i18n，缺词条回落中文 fallback。
 * `translate` 缺省只用 fallback；vue-i18n 缺词条返回 key 本身 → 据此判定「未翻译」。
 */
export function errorCopyText(
  copy: ErrorPresentationCopy,
  part: ErrorCopyPart,
  translate?: (key: string) => string,
): string {
  const key = part === 'title' ? copy.titleKey : copy.messageKey
  const fallback = (part === 'title' ? copy.fallbackTitle : copy.fallbackMessage) ?? ''
  if (key !== undefined && key !== '' && translate !== undefined) {
    const translated = translate(key)
    if (translated !== '' && translated !== key) return translated
  }
  return fallback
}

/** `onForbidden` 可处理的页面槽位（其余 page 有各自流程：login/account-locked/MFA/step-up…）。 */
export type AdminForbiddenPage = 'not-allowed' | 'device-blocked' | 'device-locked'

export interface AdminForbiddenTarget {
  page: AdminForbiddenPage
  notAllowedType?: ErrorNotAllowedReason
  severity: ErrorSeverity
  tags: readonly ErrorTag[]
  actions: readonly ErrorAction[]
  /** 集中表的语义锁定标记（设备页 = true；adapter 不得把 locked 页降级成 toast）。 */
  locked: boolean
}

/**
 * forbidden 的 UI 落点（只认 resolver 解析到「路由页」的码）：
 * `not-allowed` → `notAllowedType`（替代旧手写 map）；40606/40607 → 设备页；
 * 其余（toast / log-only / 非页面 forbidden）→ `null`，由 runtime 的 notify 兜底。
 */
export function resolveForbiddenTarget(
  code: number,
  meta?: Record<string, unknown>,
): AdminForbiddenTarget | null {
  const resolution = resolveAdminError(code, meta === undefined ? {} : { meta })
  if (!resolution.actions.includes('route')) return null

  if (resolution.page === 'not-allowed') {
    if (resolution.notAllowedType === undefined) return null
    return {
      page: 'not-allowed',
      notAllowedType: resolution.notAllowedType,
      severity: resolution.severity,
      tags: resolution.tags,
      actions: resolution.actions,
      locked: resolution.locked,
    }
  }

  if (resolution.page === 'device-blocked' || resolution.page === 'device-locked') {
    return {
      page: resolution.page,
      severity: resolution.severity,
      tags: resolution.tags,
      actions: resolution.actions,
      locked: resolution.locked,
    }
  }

  return null
}

/**
 * `/not-allowed?type=…` → 对应码的解析结果。
 *
 * 反向查表**由集中表现算**（遍历 `ALL_ERROR_CODES` 找 `not-allowed ⇔ notAllowedType` 命中项），
 * 不在 admin 复制一份 type→码映射。未知 / 缺省 type 回落到 `notAllowed`（40600）。
 */
export function findNotAllowedPresentationByType(
  type: string | null | undefined,
): { type: ErrorNotAllowedReason; resolution: ErrorResolution } | null {
  const wanted = typeof type === 'string' && type !== '' ? type : 'notAllowed'
  for (const code of ALL_ERROR_CODES) {
    const resolution = resolveAdminError(code)
    if (resolution.page === 'not-allowed' && resolution.notAllowedType === wanted) {
      return { type: resolution.notAllowedType, resolution }
    }
  }
  return null
}

/** 旧 `/not-allowed?type=deviceLocked|deviceBanned` 链接（兼容）→ 专用设备页。 */
export function legacyDevicePageForNotAllowedType(
  type: string | null | undefined,
): 'device-blocked' | 'device-locked' | null {
  if (type === 'deviceBanned') return 'device-blocked'
  if (type === 'deviceLocked') return 'device-locked'
  return null
}

/** 会话结束（`onSessionExpired`）的 UI 走向：设备页 / 登录页一次性 notice / 不展示。 */
export type AdminSessionEndPresentation =
  | { kind: 'device'; page: 'device-blocked' | 'device-locked'; code: number }
  | { kind: 'login'; notice: SessionEndNotice }
  | { kind: 'none' }

/**
 * 终态码 + meta → 端表现：resolver 判设备页（40102+`deviceBanned`）→ 设备页；
 * 其余 `describeSessionEndNotice`（`present:false` 不展示；40109/40121/40123/40124/40127 按 code 给原因）。
 */
export function resolveSessionEndPresentation(
  code: number | undefined,
  meta?: Record<string, unknown>,
): AdminSessionEndPresentation {
  if (code !== undefined) {
    const resolution = resolveAdminError(code, meta === undefined ? {} : { meta })
    if (resolution.page === 'device-blocked' || resolution.page === 'device-locked') {
      return { kind: 'device', page: resolution.page, code }
    }
    // 一次性登录 banner 只给集中表标记 `once` 的「登录页终态」（40102/40109/40121/40123/40124/40127）；
    // 其余码即便误入 onSessionExpired 也不弹 banner（如 40100 是 business，不落登录页）。
    if (resolution.once !== true) return { kind: 'none' }
  }

  const notice = describeSessionEndNotice(meta, code)
  if (!notice.present) return { kind: 'none' }
  return { kind: 'login', notice }
}

/** `describeSessionEndNotice` → 登录页一次性 banner 状态（key/fallback 原样保留）。 */
export function loginNoticeFromSessionEnd(
  notice: SessionEndNotice,
  kind: LoginNotice['kind'] = 'session-end',
): LoginNotice {
  return {
    kind,
    reason: notice.reason,
    titleKey: notice.titleKey,
    fallbackTitle: notice.fallbackTitle,
    messageKey: notice.messageKey,
    fallbackMessage: notice.fallback,
    severity: notice.severity,
  }
}

/** resolver 解析结果（copy + severity）→ 登录页一次性 banner（设备页「退出登录」提示用）。 */
export function loginNoticeFromResolution(
  resolution: ErrorResolution,
  kind: LoginNotice['kind'],
): LoginNotice {
  return {
    kind,
    ...resolution.copy,
    severity: resolution.severity,
  }
}
