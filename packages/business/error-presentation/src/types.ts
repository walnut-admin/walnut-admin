/**
 * `@walnut/error-presentation` 的公共类型。
 *
 * 纯类型文件（零运行时）；词表常量与类型守卫在 `./vocabulary`。
 * 依赖仅 `@walnut/contract`（码值 / 码类型）；没有 UI / 路由 / store / SDK / request / 网络类型。
 */

import type { IWalnutAdminConstAppResponseCode } from '@walnut/contract'
import type {
  ErrorAction,
  ErrorGroup,
  ErrorNotAllowedReason,
  ErrorPageId,
  ErrorSeverity,
  ErrorStage,
  ErrorSurface,
  ErrorTag,
  ErrorUiKind,
  EvidenceClass,
} from './vocabulary'

export type {
  ErrorAction,
  ErrorGroup,
  ErrorNotAllowedReason,
  ErrorPageId,
  ErrorSeverity,
  ErrorStage,
  ErrorSurface,
  ErrorTag,
  ErrorUiKind,
  EvidenceClass,
}

/** contract 的 90 个码（`20000 SUCCESS` + 89 个错误）。 */
export type ErrorCode = IWalnutAdminConstAppResponseCode

/** 调用方补充的上下文：wire `meta`（未信任、只读）与触发阶段。 */
export interface ErrorPresentationContext {
  /** wire `meta`：**未信任输入**，只做白名单字段读取；不写日志、不拼接文案、不回显原始值。 */
  readonly meta?: Readonly<Record<string, unknown>>
  /** 触发阶段；缺省 `'response'`。 */
  readonly stage?: ErrorStage
}

/**
 * 传给 `variant.when` / `override.when` 的只读快照：resolver 注入 `code` / `surface` / 规范化 `stage`。
 * 谓词必须是**纯函数**（不读时间 / 随机 / 模块状态，不修改入参）—— 同输入同输出。
 */
export interface ErrorMatchContext {
  readonly code: number
  readonly surface: ErrorSurface
  readonly stage: ErrorStage
  readonly meta?: Readonly<Record<string, unknown>>
}

/** 纯谓词：variant / override 的命中判定。 */
export type ErrorPresentationMatcher = (context: ErrorMatchContext) => boolean

/**
 * 文案引用：**只引用 key + 中文 fallback**；真正 i18n 查表 / 渲染在各端。
 * 不承载任何内部细节（`_devMsg` / stack / SQL / challengeId / ticket / deviceId 等）。
 */
export interface ErrorPresentationCopy {
  readonly titleKey?: string
  readonly messageKey?: string
  readonly fallbackTitle?: string
  readonly fallbackMessage?: string
}

/**
 * 可 patch 的字段（variant 与 surface override 共用）。
 * - `actions` / `tags` 是**整体替换**（要清空 tags 就写 `[]`）；
 * - `page` / `notAllowedType` 写 `null` 表示清除（variant 从 page 改为无页时用）；
 * - `copy` 是**浅合并**（只覆盖给出的键）。
 */
export interface ErrorPresentationPatch {
  readonly actions?: readonly ErrorAction[]
  readonly page?: ErrorPageId | null
  readonly notAllowedType?: ErrorNotAllowedReason | null
  readonly tags?: readonly ErrorTag[]
  readonly severity?: ErrorSeverity
  readonly copy?: ErrorPresentationCopy
  readonly once?: boolean
}

/** `meta` 变体：命中第一个 `when === true` 的 variant（按声明顺序），将其 patch 合并到 BASE。 */
export interface ErrorPresentationVariant extends ErrorPresentationPatch {
  readonly when: ErrorPresentationMatcher
}

/**
 * 每个 contract 码的一条 BASE 规则（exhaustive 测试守护：90 个码逐码必填）。
 * 与 patch 的差别：BASE 不允许「清除」语义（`page` / `notAllowedType` 只能是值或缺省），
 * 也没有 `when`；`actions` / `severity` / `evidence` / `group` / `copy` 必填。
 */
export interface ErrorPresentationRule {
  /** 有序动作列表；首位是主呈现动作（推导 `ui`）。 */
  readonly actions: readonly ErrorAction[]
  readonly page?: ErrorPageId
  readonly notAllowedType?: ErrorNotAllowedReason
  readonly tags?: readonly ErrorTag[]
  readonly severity: ErrorSeverity
  /** 展示文案引用；`fallbackMessage` 为中文兜底（必须非空）。 */
  readonly copy?: ErrorPresentationCopy
  readonly variants?: readonly ErrorPresentationVariant[]
  /** 证据级别（B3 归档：真实流程 / ErrorMap 演练）。 */
  readonly evidence: EvidenceClass
  /** 仅文档 / 统计 / 筛选。 */
  readonly group: ErrorGroup
  /**
   * 语义锁定：端 override 不得改 `page` / `notAllowedType` / `tags` / `once` 与语义动作
   * （`route` / `dialog` / `reopen-cap` / `step-up` / `retry` / `refresh` / `terminal` /
   * `clear-session` / `logout`）；仍允许改 `copy` / `severity`，以及在
   * `toast` / `inline` / `silent` / `log-only` 这些**呈现通道**之间改写。
   */
  readonly locked?: boolean
  /** 一次性提示（登录页 banner：只展示一次）；仅 `page: 'login'` 允许为 true。 */
  readonly once?: boolean
}

/** 端差异覆写：只写「与 BASE 不同」的；`reason` 必填（测试 / 校验要求非空）。 */
export interface ErrorSurfaceOverride extends ErrorPresentationPatch {
  readonly code: number
  readonly surface: ErrorSurface | 'all'
  /** 升序应用（越小越先）；缺省 0；同优先级按数组声明顺序（稳定排序）。 */
  readonly priority?: number
  readonly when?: ErrorPresentationMatcher
  /** 为什么需要这个端差异（避免无因 override 堆积）。 */
  readonly reason: string
}

/** resolver 的完整表（默认 = `ERROR_PRESENTATION_BASE` + 三端 overrides；测试可注入自定义表）。 */
export interface ErrorPresentationTables {
  readonly base: Readonly<Record<number, ErrorPresentationRule>>
  readonly overrides: readonly ErrorSurfaceOverride[]
}

/** `resolveErrorPresentation` 的入参。 */
export interface ErrorResolutionInput {
  readonly code: number
  readonly surface: ErrorSurface
  readonly context?: ErrorPresentationContext
}

export type ErrorResolutionSource = 'base' | 'variant' | 'override' | 'unknown-fallback'

/** 一条 override 的应用轨迹（按 `(priority, 声明顺序)` 排列；纯数据，可断言）。 */
export interface ErrorOverrideTrace {
  readonly reason: string
  readonly surface: ErrorSurface | 'all'
  readonly priority: number
  readonly applied: boolean
  /** 因 `locked` 语义锁定而未被应用（整条忽略，不做部分合并）。 */
  readonly blockedByLocked: boolean
}

/** 解析后的用户侧表现（不含 provenance）。不可变（冻结）。 */
export interface ErrorPresentation {
  readonly code: number
  readonly surface: ErrorSurface
  /** false = 未知码，走了安全 fallback（web → toast / native → inline；不登录、不清态）。 */
  readonly known: boolean
  /** 由 `actions[0]` 推导（见 `deriveErrorUiKind`）。 */
  readonly ui: ErrorUiKind
  readonly actions: readonly ErrorAction[]
  readonly severity: ErrorSeverity
  readonly page?: ErrorPageId
  readonly notAllowedType?: ErrorNotAllowedReason
  readonly tags: readonly ErrorTag[]
  readonly copy: ErrorPresentationCopy
  readonly evidence: EvidenceClass | 'unknown'
  readonly group: ErrorGroup | 'unknown'
  readonly once: boolean
  /** 语义锁定（见 `ErrorPresentationRule.locked`）。 */
  readonly locked: boolean
}

/** 解析结果 = 不可变表现 + 可审计的来源轨迹。 */
export interface ErrorResolution extends ErrorPresentation {
  readonly source: ErrorResolutionSource
  /** 命中的 variant 下标（`source === 'variant' | 'override'` 时存在）。 */
  readonly variantIndex?: number
  /** 实际生效的 override（按应用顺序）。 */
  readonly appliedOverrides: readonly ErrorOverrideTrace[]
  /** 因 `locked` 被忽略的 override（按尝试顺序）。 */
  readonly blockedOverrides: readonly ErrorOverrideTrace[]
  /** 最后一条生效 override 的 priority；无 override 生效 = 0。 */
  readonly priority: number
}
