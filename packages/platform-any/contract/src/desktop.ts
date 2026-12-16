/**
 * 桌面端 loopback 发现面 / 设备密钥的跨端契约（ADR 0042）。
 * 消费方：桌面主进程、admin-web 探测、服务端 `auth_device_key` 与 summary 签名。
 * 这些值都是 **wire 值**，改一个数字或字母就是跨端不兼容，由 contract 快照拦。
 * 本模块只覆盖「发现面」与「确认面」；本地 dist 与 `/api` / `/socket` 反代仍按 ADR 0040。
 * LINK: apps/docs/src/zh-CN/content/adr/0042-desktop-quick-login-fixed-port-device-key.md
 */

import type { ValueOf } from 'easy-fns-ts'

/**
 * 桌面 loopback 的固定端口列表（按顺序探测，占用则试下一个）。
 *
 * 长度为 3 是决策的一部分：单端口冲突即失去发现能力，两个以上才有回退价值。
 * Windows 上 Hyper-V / WSL / Docker 的 excluded port range 可能命中这些端口，
 * 桌面端必须**记录并跳过**；若整组都命中需要换一组端口，必须同时改本常量与文档，
 * 不允许运行时随机挑选。开发 / 企业内网可用 `DESKTOP_LOCAL_PORTS` 覆盖。
 */
export const DESKTOP_LOCAL_PORTS = [47821, 47822, 47823] as const

/** 固定端口列表中的单个端口 */
export type IWalnutAdminDesktopLocalPort = (typeof DESKTOP_LOCAL_PORTS)[number]

/**
 * loopback 发现面的本地路径（与 `/api` / `/socket` 反代前缀分离）。
 *
 * 三个端点都**不判身份、不读 / 不设 cookie、不转发上游**：
 * - `HELLO` 只读存在性探测，返回协议名 / 实例 id / 时间；
 * - `INTENT` 只把公开的 `intentId + challenge` 投递给主进程唤醒；
 * - `HEALTH` 仅供运维 / 冒烟。
 */
export const WalnutAdminDesktopLocalPaths = {
  HELLO: '/v1/desktop/hello',
  INTENT: '/v1/desktop/intent',
  HEALTH: '/v1/desktop/health',
} as const

/** 本地路径的取值类型：`/v1/desktop/hello` | `/v1/desktop/intent` | `/v1/desktop/health` */
export type IWalnutAdminDesktopLocalPath = ValueOf<typeof WalnutAdminDesktopLocalPaths>

/** `hello` 响应的协议名；Web 探测时必须逐字核对，不匹配即视为「不是桌面端」 */
export const DESKTOP_LOCAL_PROTOCOL = 'walnut-desktop-local-v1'

/** 探测 / 唤醒请求必须携带的自定义头（强制 preflight，挡住简单 CSRF） */
export const WalnutAdminDesktopLocalClient = {
  HEADER: 'x-walnut-client',
  VALUE: 'admin-web',
} as const

/** 设备确认的决策值（`approve` / `deny`）；也是签名载荷里的 `<decision>` */
export const WalnutAdminDesktopIntentDecision = {
  APPROVE: 'approve',
  DENY: 'deny',
} as const

/** 设备确认决策的取值类型：`approve` | `deny` */
export type IWalnutAdminDesktopIntentDecision = ValueOf<typeof WalnutAdminDesktopIntentDecision>

/**
 * 服务端签名摘要的载荷版本。
 *
 * 摘要载荷字段集或签名字段顺序变化时必须递增；桌面端只接受自己认识的版本，
 * 不认识的版本按「摘要不可用」降级（只显示 intentId + 拒绝）。
 *
 * v2：移除 `confirmer`（匿名摘要不返回账号，连掩码也不返回）。
 */
export const DESKTOP_SUMMARY_VERSION = 2

/** 摘要签名算法 —— 服务端私钥签名，桌面端内置公钥验签 */
export const DESKTOP_SUMMARY_SIGN_ALG = 'ed25519'

/**
 * 摘要签名域分隔（domain separation）。
 *
 * 签名对象是 `context + '\n' + canonicalJson(payload)`，避免同一把 Ed25519 密钥
 * 在其它协议里签出的字节被重放到 summary。canonical JSON 的字段顺序见
 * `IWalnutAdminDesktopSummaryPayload`（无空白、UTF-8）。
 */
export const DESKTOP_SUMMARY_SIGN_CONTEXT = 'walnut-desktop-summary-v1'

/**
 * 设备批准签名的域分隔（ADR 0042 Decision 4）。
 *
 * 完整载荷是换行分隔的 UTF-8 文本：
 * `context\n<intentId>\n<challenge>\n<decision>\n<issuedAt>`。
 */
export const DESKTOP_APPROVE_SIGN_CONTEXT = 'walnut-device-approve-v1'

/** 设备密钥算法（`auth_device_key.alg` 的 CHECK 值） */
export const DESKTOP_DEVICE_KEY_ALG = 'ed25519'

/**
 * 设备私钥的存储标识：Electron `safeStorage.encryptString` 加密后写入 userData。
 *
 * 注意它不是「文件权限」承诺：Windows 走 DPAPI + NTFS ACL（没有 POSIX `0600` 语义），
 * Linux `basic_text` 后端下默认禁用设备登录，而不是明文落盘。
 */
export const DESKTOP_DEVICE_KEY_STORAGE = 'safeStorage'

/** `hello` 响应 —— 只读存在性探测，不含账号 / 邮箱 / deviceId / token */
export interface IWalnutAdminDesktopHello {
  /** 协议名，恒为 `DESKTOP_LOCAL_PROTOCOL` */
  protocol: typeof DESKTOP_LOCAL_PROTOCOL
  /** 本次进程的随机标识（不落盘、不跨启动复用），用于确认响应来自同一实例 */
  instanceId: string
  /** 服务端时间戳（epoch ms），只用于探测 / 日志 */
  ts: number
}

/** `POST /v1/desktop/intent` 请求 —— 只有公开值，没有 verifier / token */
export interface IWalnutAdminDesktopIntentRequest {
  intentId: string
  challenge: string
}

/** `POST /v1/desktop/intent` 响应 —— 只表示「已唤醒」，不表示身份或审批结果 */
export interface IWalnutAdminDesktopIntentAccepted {
  accepted: true
}

/**
 * 服务端签名摘要的**被签字段**（`sig` 不在内）。
 *
 * 字段顺序即 canonical JSON 的序列化顺序；字段集合固定，不含账号（原文 / 掩码）、
 * userId、token、verifier 或 deviceId。主进程验签并核对 `intentId` / `challenge` /
 * `expiresAt` 后才能展示这些字段，renderer 经 IPC 提交的任何同名字段一律忽略。
 */
export interface IWalnutAdminDesktopSummaryPayload {
  /** 载荷版本，当前为 `DESKTOP_SUMMARY_VERSION` */
  v: typeof DESKTOP_SUMMARY_VERSION
  intentId: string
  challenge: string
  /** 发起登录的 Web 站点 origin（如 `https://www.walnut-admin.com`） */
  origin: string
  /** 发起登录的浏览器 / 系统展示串 */
  uaLabel: string
  /** 服务端解析出的地点展示串 */
  region: string
  /** 6 位确认短码 */
  matchCode: string
  /** 创建时间（epoch ms） */
  createdAt: number
  /** 过期时间（epoch ms）；桌面端必须本地再判一次 */
  expiresAt: number
}

/**
 * `POST /auth/device/intent/summary` 响应 —— 主进程直连获取、验签后用于原生确认框。
 *
 * `sig` = base64url(Ed25519(`DESKTOP_SUMMARY_SIGN_CONTEXT + '\n' + canonicalJson(payload)`))。
 * 响应不含账号原文、token、verifier、deviceId 全值。
 */
export interface IWalnutAdminDesktopSummary extends IWalnutAdminDesktopSummaryPayload {
  /** base64url 的 Ed25519 签名 */
  sig: string
}

/**
 * 设备批准签名的被签字段（ADR 0042 Decision 4）。
 *
 * 主进程用设备私钥签名；服务端用 `auth_device_key` 里的公钥验签，并从票据状态
 * 重算 `intentId` / `challenge` / `decision` / `issuedAt`，不信任 renderer 提交的展示字段。
 */
export interface IWalnutAdminDesktopApprovePayload {
  intentId: string
  challenge: string
  decision: IWalnutAdminDesktopIntentDecision
  /** 签名时间（epoch ms）；服务端只接受 ±60s 内的值 */
  issuedAt: number
}

/* ────────────────────────── loopback 状态诊断面 ────────────────────────── */

/**
 * 壳内 loopback 服务的运行模式：
 * - `discovery`：命中固定发现端口（页面 origin 与发现端口同一个）；
 * - `degraded`：固定端口整组不可用，回退随机端口承载页面并关闭发现面；
 * - `disabled`：`DESKTOP_LOCAL_API=0` 主动关闭发现面，页面使用随机端口；
 * - `unavailable`：loopback 服务未启动成功（壳回退内置壳页）。
 */
export type IWalnutAdminDesktopLoopbackMode = 'discovery' | 'degraded' | 'disabled' | 'unavailable'

/** 单个固定发现端口的探测结果（只给枚举与端口号，不携带底层错误文本）。 */
export type IWalnutAdminDesktopPortAttemptOutcome =
  | 'bound'
  | 'in-use'
  | 'windows-excluded-range'
  | 'permission-denied'
  | 'error'

export interface IWalnutAdminDesktopPortAttempt {
  port: number
  outcome: IWalnutAdminDesktopPortAttemptOutcome
}

/** loopback 降级原因；`none` 仅表示正常命中固定发现端口。 */
export type IWalnutAdminDesktopLoopbackDegradedReason =
  | 'none'
  | 'local-api-disabled'
  | 'ports-unavailable'
  | 'loopback-start-failed'

/**
 * 给壳内 renderer / 兜底页 / 诊断面板的 loopback 状态快照。
 *
 * 只包含本机可公开的运行事实：端口、模式、降级原因与固定端口探测结果。
 * **不包含**后端上游地址、环境变量原文、静态根路径、设备密钥 / 文件路径、instanceId、
 * 错误堆栈或任何 token；读取通道仍需通过壳 origin 的 IPC 发送方校验。
 */
export interface IWalnutAdminDesktopLoopbackStatus {
  /** 状态形状版本；新增字段只增不改，未来破坏性调整时递增 */
  schemaVersion: 1
  mode: IWalnutAdminDesktopLoopbackMode
  /** 恒为 `127.0.0.1`（服务从不监听 0.0.0.0 / 局域网） */
  host: '127.0.0.1'
  /** 实际承载页面的 loopback 端口；`unavailable` 时为 null */
  port: number | null
  /** 实际承载页面的 origin（`http://127.0.0.1:<port>`）；`unavailable` 时为 null */
  origin: string | null
  /** 本地发现面当前是否真正可用（固定端口绑定成功且未被开关关闭） */
  localApiEnabled: boolean
  discovery: {
    /** 当前是否可在固定端口上访问 `/v1/desktop/**` */
    available: boolean
    /** 绑定的固定发现端口；关闭 / 不可用时为 null */
    port: number | null
    /** 发现面握手路径（contract 单一真源） */
    helloPath: IWalnutAdminDesktopLocalPath
    /** 外部浏览器可探测的完整 hello URL；不可用时为 null */
    helloUrl: string | null
    /** 握手必须逐字核对的协议名 */
    protocol: typeof DESKTOP_LOCAL_PROTOCOL
  }
  ports: {
    /** 本次启动配置的固定候选端口（保持尝试顺序） */
    configured: number[]
    /** 实际尝试过（命中或跳过）的端口及结果；主动关闭发现面时为空 */
    attempted: IWalnutAdminDesktopPortAttempt[]
    /** 成功绑定的固定发现端口；未绑定固定端口时为 null */
    bound: number | null
  }
  /** 是否处于降级 / 不可用状态（`disabled` 也视为发现能力降级） */
  degraded: boolean
  degradedReason: IWalnutAdminDesktopLoopbackDegradedReason
  hints: {
    /** 服务只绑定 loopback，不暴露到局域网 */
    loopbackOnly: true
    /** 壳内页面与 loopback 同源，不需要 LNA / CORS 权限 */
    lnaRequired: false
    /** 外部浏览器（Chromium 142+ 等）探测本机 loopback 可能需要 LNA 授权 */
    browserProbeMayRequireLna: true
  }
}
