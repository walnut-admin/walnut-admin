import type { IWalnutAdminRealm } from '@walnut/contract'
import { Realm, Role } from '@walnut/contract'

/**
 * 阿里云 OSS STS 最小权限 policy 构造（F-12 纯函数，单测见 ali.policy.spec.ts）
 * 为什么必须始终带 policy：STS AssumeRole 不带 policy 时，临时凭证**继承 roleArn 的全部权限**（本项目的 roleArn 是默认 OSS FullAccess 角色，见 review 的 R3 核实结论）。改造前只有 visitor 带 policy（且 Resource 是 *），非 visitor 一律 undefined —— 任何登录用户拿到的 STS 都能读写/删除整个 bucket。
 * 现在三态：
 * 1. visitor：只读（oss:GetObject + oss:ListObjects，后者是桶级动作，单独一条 statement），与改造前语义一致但资源收窄到本 bucket；
 * 2. 非 visitor：只读 + 上传动作（oss:PutObject / oss:AbortMultipartUpload / oss:ListParts，后两个是 ali-oss 分片上传的续传与中止腿 —— apps/admin 的 OSSUpload 客户端会调 multipartUpload（带 checkpoint 续传，内部 ListParts）与 abortMultipartUpload）；
 * 3. 显式给出 objectKeyPrefix：对象资源进一步收窄到该前缀，并给 ListObjects 加 oss:Prefix 条件，避免「列整个 bucket」。
 * **决定是否收窄的是账号域（Round17 应用端开放）**：
 * - `realm = app`：一律用 token 里的 `userId` 收窄到 `u/<userId>/`（`resolveAliOSSObjectKeyPrefix`），
 *   即使 app realm 出现 `visitor` 角色也只读 + 同前缀；userId 缺失 / 含通配符时 fail-closed 抛错，
 *   绝不退回 bucket 级。app 客户端上传的对象键必须落在 `u/<userId>/` 下（小程序 / App 端约定）。
 * - `realm = admin`：调用方继续传 null —— apps/admin 的对象键是 `${folder}/${fileName}`
 *   （OSSUpload 组件的 folder prop，默认 'example'），**没有任何 userId 前缀**，硬收窄会把现有
 *   admin 上传打坏。等 admin 侧对象键也带用户前缀后再改传前缀，本函数无需再改。
 * 故意**不给** oss:DeleteObject：admin 侧 OSSUpload 客户端只有 put / multipartUpload / abortMultipartUpload / getFullUrl，没有任何删除调用。真需要删除时显式加进 UploadActions，不要整段放开。
 */

/** 对象级只读动作：visitor 的上限，也是所有用户的下限（ListObjects 是桶级动作，单列一条） */
const ReadOnlyActions = ['oss:GetObject'] as const

/** 上传动作：只有非 visitor 才叠加（PutObject 覆盖简单上传与分片上传的各段） */
const UploadActions = ['oss:PutObject', 'oss:AbortMultipartUpload', 'oss:ListParts'] as const

export interface IWalnutAdminAliOSSStsPolicyInput {
  /** 当前登录角色名：Role.VISITOR → 只读 */
  currentRoleName: string
  /** OSS bucket 名（VENDOR_KEYS_ALI_OSS_BUCKET） */
  bucket: string
  /** 用户维度对象键前缀（如 u/<userId>）。为空 = 不做用户维度收窄（当前口径） */
  objectKeyPrefix?: string | null
}

/** STS 调用方身份的最小投影（来自已验证的 AT payload） */
export interface IWalnutAdminAliOSSStsPrincipalScope {
  /** token 的 `userId`（`sys_user.id`，JWT 已验证）；app realm 用它拼用户对象前缀 */
  userId?: string | null
  /** 账号域；旧 AT 缺省按 admin（与 token 契约一致） */
  realm?: IWalnutAdminRealm | null
  /** 当前角色名：只决定**动作集**（visitor 只读），不参与前缀计算 */
  currentRoleName?: string | null
}

interface AliOSSStsPolicyStatement {
  Effect: 'Allow'
  Action: string[]
  Resource: string[]
  Condition?: { StringLike: Record<string, string[]> }
}

/** app realm 用户对象键的固定根段：`u/<userId>/...` */
const APP_USER_OBJECT_KEY_ROOT = 'u'

/**
 * userId 作为对象键前缀的一段，必须是「安全段」：只允许字母数字与 `._-`，且不能以 `.` 开头。
 * 不允许 `/`、`*`、`?`（它们会破坏前缀边界 / 在 oss:Prefix 通配条件里放大可列范围），
 * 空值同样拒绝 —— 宁可让 STS 签发失败，也不退回 bucket 级。
 */
const APP_USER_ID_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/**
 * 构造 app realm 用户的 OSS 对象键前缀：`u/<userId>/`。
 * 非法 / 缺失 userId 直接抛错（fail-closed），调用方不得静默退回 null。
 */
export function buildAliOSSUserObjectKeyPrefix(userId: string | null | undefined): string {
  const normalized = typeof userId === 'string' ? userId.trim() : ''

  if (normalized === '' || !APP_USER_ID_SEGMENT_RE.test(normalized)) {
    throw new Error(
      '[ali-oss] app realm STS 需要合法的 userId 才能收窄到 u/<userId>/ 前缀；' +
        '拒绝退化成 bucket 级授权',
    )
  }

  return `${APP_USER_OBJECT_KEY_ROOT}/${normalized}/`
}

/**
 * 按账号域解析 STS 的对象键前缀（F-12 应用端开放的唯一判据）：
 * - admin realm（含旧 AT 缺省）：返回 null，保持现有 admin / developer / visitor 语义；
 * - app realm：返回 `u/<userId>/`，把临时凭证锁在本人前缀内。
 * 角色不改变前缀范围（visitor 在 app realm 也只能读自己的前缀）；角色只决定 policy 的动作集。
 */
export function resolveAliOSSObjectKeyPrefix(
  principal: IWalnutAdminAliOSSStsPrincipalScope,
): string | null {
  const realm = principal.realm ?? Realm.ADMIN

  if (realm !== Realm.APP) return null

  return buildAliOSSUserObjectKeyPrefix(principal.userId)
}

/** 归一化前缀：去掉首尾多余的 /，空串（或未给）视为「不收窄」 */
function normalizeObjectKeyPrefix(prefix?: string | null) {
  if (prefix === undefined || prefix === null) return ''

  return prefix.trim().replace(/^\/+/, '').replace(/\/+$/, '')
}

/**
 * @description 构造 STS AssumeRole 的 policy（JSON 字符串，直接塞进 AssumeRoleRequest.policy）
 */
export function buildAliOSSStsPolicy(input: IWalnutAdminAliOSSStsPolicyInput): string {
  const bucket = input.bucket?.trim()

  if (!bucket) {
    // fail-closed：配置缺失时宁可让签发失败，也不退回 Resource: * 这种 fail-open 形态
    throw new Error('[ali-oss] VENDOR_KEYS_ALI_OSS_BUCKET 未配置，无法构造最小权限 STS policy')
  }

  const prefix = normalizeObjectKeyPrefix(input.objectKeyPrefix)
  const isVisitor = input.currentRoleName === Role.VISITOR

  const actions = isVisitor ? [...ReadOnlyActions] : [...ReadOnlyActions, ...UploadActions]

  // 对象级资源：有前缀时只给它下面的对象，否则给本 bucket 下所有对象（仍限定在单 bucket）
  const objectScope = prefix ? `${prefix}/*` : '*'

  const statements: AliOSSStsPolicyStatement[] = [
    {
      Effect: 'Allow',
      Action: actions,
      Resource: [`acs:oss:*:*:${bucket}/${objectScope}`],
    },
    {
      // ListObjects 是 **bucket 级** 动作（资源必须是 acs:oss:*:*:<bucket>，不能带 /*），
      // 所以它单独一条；有用户前缀时用 oss:Prefix 条件把「能列出哪些」也收窄。
      // 同时列 `${prefix}/` 与 `${prefix}/*`：前者让客户端用 `prefix=u/<userId>/` 直接列本人目录
      // （不依赖 `*` 匹配空串的实现细节），两者都严格落在用户前缀之内。
      Effect: 'Allow',
      Action: ['oss:ListObjects'],
      Resource: [`acs:oss:*:*:${bucket}`],
      ...(prefix
        ? { Condition: { StringLike: { 'oss:Prefix': [`${prefix}/`, objectScope] } } }
        : {}),
    },
  ]

  return JSON.stringify({ Version: '1', Statement: statements })
}
