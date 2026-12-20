/**
 * E2E 的 Redis 直连（独立实例 6380）。只在「精确删自己造的那几个键」时使用：设备缓存、
 * 滑动续期时间闸、该设备的登录会话 / 权限 / MFA / 签名 / CAP 键（清单见
 * {@link deleteDeviceScopedKeys}）、以及风控状态。
 *
 * **不做 FLUSHDB / FLUSHALL**（compose 里这两个命令已被重命名禁用）：E2E 与 dev 虽在同一台
 * 机器，清理必须按 deviceId 精确命中；顺手清库会把同机其它会话的数据一起带走。
 */
import type { RedisClientType } from 'redis'
import { createHash } from 'node:crypto'
import { createClient } from 'redis'
import {
  assertE2eRedisPort,
  E2E_REDIS_HOST,
  E2E_REDIS_PASS,
  E2E_REDIS_PORT,
} from '../scripts/env.ts'
import { ServerCacheKey, ServerRiskKey } from './server-consts.ts'

/** `AppTechCacheService` 的全局前缀（cache.service.ts 的 getWalnutAdminCacheKey） */
const CACHE_PREFIX = ServerCacheKey.PREFIX

function deviceCacheKey(deviceId: string): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.SYS_DEVICE}:${deviceId}`
}

export function deviceCookieRenewKey(deviceId: string): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.SYS_DEVICE_COOKIE_RENEW}:${deviceId}`
}

/**
 * 锁屏缓存键（`AppTechCacheLockService` 的唯一拼法）：
 * `lockCrossDevice=true` 写 `<uid>:global`，false 写 `<uid>:<deviceId>`。
 */
export function lockCacheKey(userId: string, deviceId = 'global'): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.SECURITY_LOCK}:${userId}:${deviceId}`
}

/**
 * 读锁屏缓存值（`AppTechCacheService` 落的是 `{"v":true,...}` JSON；键不存在返回 null）。
 * 只用于「锁定 / 解锁后缓存是否跟随」的断言；安全判定仍以 PG 为准。
 */
export async function readLockCache(
  client: E2eRedisClient,
  userId: string,
  deviceId = 'global',
): Promise<boolean | null> {
  const raw = await client.get(lockCacheKey(userId, deviceId))
  if (raw === null) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as { v?: unknown }
    return typeof parsed.v === 'boolean' ? parsed.v : null
  } catch {
    return null
  }
}

/**
 * 设备级 MFA 已验证缓存键（`mfa.cache` 的 `getVerifiedCacheKey`； 的 40115 回归要把它删掉）。
 *
 * 当前服务端写的是会话维度键：`AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sessionId>`
 * （一次 MFA 证明只属于完成证明的那个会话）；省略 sid 的三段键只是设备级兼容口径。
 */
export function mfaVerifiedKey(userId: string, deviceId: string, sessionId?: string): string {
  const base = `${CACHE_PREFIX}_${ServerCacheKey.AUTH_MFA_VERIFIED}:${userId}:${deviceId}`
  return sessionId === undefined || sessionId === '' ? base : `${base}:${sessionId}`
}

/** 该用户 + 设备全部会话的 MFA verified 键 SCAN 模式（`AUTH:MFA:VERIFIED:<uid>:<did>:*`） */
export function mfaVerifiedDevicePattern(userId: string, deviceId: string): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.AUTH_MFA_VERIFIED}:${userId}:${deviceId}:*`
}

/**
 * 删设备级 MFA 已验证缓存（模拟「本设备尚未完成 MFA」；不碰其它键）。
 *
 * 传 sessionId → 只删该会话；不传 → 删该设备全部会话的 verified 键（当前键带 sid），
 * 并清掉三段兼容键。
 */
export async function deleteMfaVerifiedCache(
  client: E2eRedisClient,
  userId: string,
  deviceId: string,
  sessionId?: string,
): Promise<number> {
  if (sessionId !== undefined && sessionId !== '') {
    return client.del(mfaVerifiedKey(userId, deviceId, sessionId))
  }

  return deleteByPatterns(client, [
    mfaVerifiedKey(userId, deviceId),
    mfaVerifiedDevicePattern(userId, deviceId),
  ])
}

/**
 * 清掉某用户全部锁屏缓存（`SECURITY:LOCK:<uid>:*`）。
 *
 * 仅用于用例收尾：锁屏用例造的测试用户会被硬删，但 `<uid>:global` 键不带 deviceId，
 * 设备清理不会命中它 —— 留着就是跨轮孤儿。按 userId 精确扫，不碰其它键。
 */
export async function deleteUserLockCache(client: E2eRedisClient, userId: string): Promise<number> {
  return deleteByPatterns(client, [`${lockCacheKey(userId, '*')}`])
}

export type E2eRedisClient = RedisClientType

async function connectRedis(): Promise<E2eRedisClient> {
  assertE2eRedisPort(E2E_REDIS_PORT)
  const client = createClient({
    socket: { host: E2E_REDIS_HOST, port: E2E_REDIS_PORT },
    password: E2E_REDIS_PASS,
  })
  client.on('error', (error) => console.error('[e2e/redis]', error))
  await client.connect()
  return client as E2eRedisClient
}

/** 用完自动 quit 的包装（quit 失败不掩盖真正的断言错误） */
export async function withRedis<T>(run: (client: E2eRedisClient) => Promise<T>): Promise<T> {
  const client = await connectRedis()
  try {
    return await run(client)
  } finally {
    await client.quit().catch(() => {})
  }
}

/** 删除该设备的两个键（U9 / 续期 / 自清理用；不触碰其它键） */
export async function deleteDeviceKeys(client: E2eRedisClient, deviceId: string): Promise<number> {
  return client.del([deviceCacheKey(deviceId), deviceCookieRenewKey(deviceId)])
}

/** 风险模块的设备缓存（键形如 `risk:device:<deviceId>`；TTL 10 分钟） */
export function riskDeviceKey(deviceId: string): string {
  return `${ServerRiskKey.DEVICE}:${deviceId}`
}

/**
 * 已处理的 critical factor 标记键的 SCAN 模式（`risk:challenge:device:<deviceId>:<FACTOR>`）。
 * 与 {@link deleteRiskDeviceState} 同一键形：清理与用例断言共用一处，别在 spec 里手拼。
 */
export function riskChallengeKeyPattern(deviceId: string): string {
  return `${ServerRiskKey.CHALLENGE}:device:${deviceId}:*`
}

/** 读风险评估结果（factors / level / score），没评估过返回 null */
export async function readRiskDevice(
  client: E2eRedisClient,
  deviceId: string,
): Promise<{ factors?: string[]; score?: number; level?: string } | null> {
  const raw = await client.get(riskDeviceKey(deviceId))
  return raw === null
    ? null
    : (JSON.parse(raw) as { factors?: string[]; score?: number; level?: string })
}

/** user-device 作用域的评估缓存（键形 `risk:user_device:<userId>:<deviceId>`；TTL 10 分钟） */
export function riskUserDeviceKey(userId: string, deviceId: string): string {
  return `${ServerRiskKey.USER_DEVICE}:${userId}:${deviceId}`
}

/** 读 user-device 风险评估结果（U14 / U15 的 Redis 判据：factors 里有没有 USER_DEVICE_*） */
export async function readRiskUserDevice(
  client: E2eRedisClient,
  userId: string,
  deviceId: string,
): Promise<{ factors?: string[]; score?: number; level?: string } | null> {
  const raw = await client.get(riskUserDeviceKey(userId, deviceId))
  return raw === null
    ? null
    : (JSON.parse(raw) as { factors?: string[]; score?: number; level?: string })
}

/**
 * USER_DEVICE_* critical factor 的处理标记键（`challenge.service` 的 user-device scope）。
 * 与 {@link riskChallengeKeyPattern} 的 device scope 区分开：U13–U15 只清这一族，
 * 保住 DEVICE_NEW 等 pre-auth 因子的已处理标记（否则 40116 可能由 pre-auth 触发，
 * 证明不了 post-auth CAP 重武装）。
 */
export function riskChallengeUserDeviceKey(
  userId: string,
  deviceId: string,
  factor: string,
): string {
  return `${ServerRiskKey.CHALLENGE}:user-device:${userId}:${deviceId}:${factor}`
}

/**
 * 与服务端 `digestLogIdentifier`（`apps/server/libs/utils/src/mask.ts`）同口径的标识摘要：
 * `len=<原长>,sha256:<sha256 前 12 位>`。失败登录计数键（BE-17）与日志都用它，不落登录标识原文。
 */
export function digestLogIdentifier(value: string): string {
  if (value === '') return 'len=0'
  return `len=${value.length},sha256:${createHash('sha256').update(value).digest('hex').slice(0, 12)}`
}

/**
 * 失败登录计数键（`failedLogin.service` 的 getInfoKey：`risk:failed_login:<摘要>:<deviceId>`）。
 * BE-17 起标识段是 `digestLogIdentifier(identifier)` 的摘要，不是原文。
 */
export function riskFailedLoginKey(identifier: string, deviceId: string): string {
  return `${ServerRiskKey.FAILED_LOGIN}:${digestLogIdentifier(identifier)}:${deviceId}`
}

/**
 * OTP 防滥用键族（server `OtpAbuseService` 的 `AUTH:OTP:*`，经 `getWalnutAdminCacheKey` 前缀）。
 *
 * S1/S2 的 fixture 用真实 send-code 绑定 security 邮箱后，同一邮箱 60s 冷却
 * （`AUTH:OTP:COOLDOWN:email:<digest>`）会让 UI 立刻再发一次验证码时 42901
 * （dimension=cooldown）—— 弹窗停在方式选择步，`verify-auth-code` 永远不出现。
 * 这里只按**本用例唯一的新邮箱**精确清理它自己的 abuse 计数（email 带时间戳 + 随机串），
 * 不触碰其它标识 / 全局 IP 桶；服务端限流逻辑不改。
 */
const OTP_ABUSE_KEY_PREFIX = 'AUTH:OTP'
const OTP_ABUSE_DIGEST_LENGTH = 16

function otpAbuseDigest(identifier: string): string {
  // `OtpAbuseService` 的 canonicalIdentifier：email 走 trim().toLowerCase()（调用方传已规范化值）
  return createHash('sha256')
    .update(identifier.trim().toLowerCase(), 'utf8')
    .digest('hex')
    .slice(0, OTP_ABUSE_DIGEST_LENGTH)
}

/** 某标识在 email/sms 通道上的 OTP abuse 键（冷却 / 小时 / 天 / 验证失败锁） */
export function otpAbuseIdentifierKeys(type: 'email' | 'sms', identifier: string): string[] {
  const digest = otpAbuseDigest(identifier)
  const base = `${CACHE_PREFIX}_${OTP_ABUSE_KEY_PREFIX}`
  return [
    `${base}:COOLDOWN:${type}:${digest}`,
    `${base}:SEND:ID:${type}:${digest}`,
    `${base}:SEND:IDD:${type}:${digest}`,
    `${base}:VERIFY_FAIL:${type}:${digest}`,
  ]
}

/** 精确删掉本用例唯一邮箱自己的 OTP abuse 计数（不删全局 IP / 设备桶） */
export async function deleteOtpAbuseStateForIdentifier(
  client: E2eRedisClient,
  type: 'email' | 'sms',
  identifier: string,
): Promise<number> {
  return client.del(otpAbuseIdentifierKeys(type, identifier))
}

/**
 * 临时 IP 黑名单键（`SharedIpService.getTempBlackListRedisKey`）。
 *
 * **入参是归一化后的 IP**：服务端 `normalizeIp` 把所有 localhost（127/8、::1）统一成
 * `127.0.0.1`，所以 E2E 的每个 127/8 客户端在临时名单上共享同一个键 —— 这正是 U12
 */
export function ipTempBlacklistKey(normalizedIp: string): string {
  return `${ServerRiskKey.IP_BLACKLIST}:${normalizedIp}`
}

/** 精确删该设备的 CAP token 校验缓存（`SECURITY:CAP_TOKEN:<deviceId>:*`；不 FLUSH） */
export async function deleteCapTokenCache(
  client: E2eRedisClient,
  deviceId: string,
): Promise<number> {
  return deleteByPatterns(client, [
    `${CACHE_PREFIX}_${ServerCacheKey.SECURITY_CAP_TOKEN}:${deviceId}:*`,
  ])
}

/**
 * 只清 **user-device 作用域**的风控状态：评估缓存 + `USER_DEVICE_*` 挑战标记。
 *
 * 与 {@link deleteRiskDeviceState} 的区别见 {@link riskChallengeUserDeviceKey}：U13–U15
 * 要证明的是 post-auth CAP（USER_DEVICE_UNTRUSTED / TRUST_EXPIRED），不能被 pre-auth 的
 */
export async function deleteUserDeviceRiskState(
  client: E2eRedisClient,
  userId: string,
  deviceId: string,
): Promise<number> {
  return deleteByPatterns(client, [
    riskUserDeviceKey(userId, deviceId),
    `${ServerRiskKey.CHALLENGE}:user-device:${userId}:${deviceId}:*`,
  ])
}

/**
 * 该设备的**风控状态**键模式（全族，逐条对齐 `scripts/redis-gc.ts` 的 `DEVICE_KEY_FAMILIES`
 * 里 `risk:*` 那几条，以及各服务的键拼法）：
 *
 * - `risk:device:<deviceId>`（device.service，TTL 10min）
 */
export function riskDeviceStatePatterns(deviceId: string): string[] {
  return [
    riskDeviceKey(deviceId),
    `${ServerRiskKey.USER_DEVICE}:*:${deviceId}`,
    `${ServerRiskKey.FAILED_LOGIN}:*:${deviceId}`,
    `${ServerRiskKey.RATE}:device:${deviceId}:*`,
    riskChallengeKeyPattern(deviceId),
    `${ServerRiskKey.CHALLENGE}:user-device:*:${deviceId}:*`,
  ]
}

/**
 * 清掉该设备的**风控状态**：评估缓存（device / user_device）、失败登录计数、rate 计数、
 * 以及所有已处理的 critical factor 标记（device 与 user-device 两个 scope）。
 *
 * 为什么必须清：DEVICE_NEW / DEVICE_RECENT 的挑战标记一旦写入（CAP 解完就写），下一次
 */
export async function deleteRiskDeviceState(
  client: E2eRedisClient,
  deviceId: string,
): Promise<number> {
  return deleteByPatterns(client, riskDeviceStatePatterns(deviceId))
}

/** 按精确前缀扫键（只用于断言/清理本设备范围，不做全库扫描写入） */
export async function scanKeys(client: E2eRedisClient, match: string): Promise<string[]> {
  const keys: string[] = []
  for await (const key of client.scanIterator({ MATCH: match, COUNT: 200 })) {
    keys.push(...(Array.isArray(key) ? key : [key]))
  }
  return keys
}

/** 「登出」的会话一半：删掉该设备上的登录会话键（`AUTH:SESSIONS:<userId>:<deviceId>:<sid>`） */
export async function deleteAuthSessionsForDevice(
  client: E2eRedisClient,
  deviceId: string,
): Promise<number> {
  return deleteByPatterns(client, [
    `${CACHE_PREFIX}_${ServerCacheKey.AUTH_SESSIONS}:*:${deviceId}:*`,
  ])
}

/**
 * 该设备的**会话键** SCAN 模式（`AUTH:SESSIONS:<userId>:<deviceId>:<sid>`）。
 * 踢下线 / 登出后应为空 —— 与 {@link deleteAuthSessionsForDevice} 同一键形。
 */
export function authSessionKeyPattern(deviceId: string): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.AUTH_SESSIONS}:*:${deviceId}:*`
}

/** 角色维度权限派生缓存键（`AUTH:ROLE:PERMISSIONS:<roleId>`，跨用户共享） */
export function rolePermissionsKey(roleId: string): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.AUTH_ROLE_PERMISSIONS}:${roleId}`
}

/** realm 维度权限派生缓存键（`AUTH:REALM:PERMISSIONS:<realm>`；root 全量短路） */
export function realmPermissionsKey(realm = 'admin'): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.AUTH_REALM_PERMISSIONS}:${realm}`
}

/** 用户级授权快照 SCAN 模式（`AUTH:USER:AUTHZ:<userId>:<av>`） */
export function userAuthzPattern(userId: string): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.AUTH_USER_AUTHZ}:${userId}:*`
}

/** 全部用户级授权快照（菜单权限内容变更 `delAllPermissions` 的全清前缀） */
export function userAuthzAllPattern(): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.AUTH_USER_AUTHZ}:*`
}

/** 全局授权世代键（纯整数；菜单/权限内容变更 INCR —— 下划线区隔，不被 AUTHZ:* 前缀命中） */
export function userAuthzGenerationKey(): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.AUTH_USER_AUTHZ_GENERATION}`
}

/** 用户授权版本键（纯整数 `AUTH:USER:VERSION:<userId>`；授权输入变更时 INCR） */
export function userAuthzVersionKey(userId: string): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.AUTH_USER_VERSION}:${userId}`
}

export interface UserAuthzSnapshotValue {
  av?: number
  generation?: number
  roleIds?: string[]
  roleNames?: string[]
  currentRole?: string | null
  /** 缺省 = 尚未派生（权限面由 AuthorizationProvider 首次计算后回写）；`[]` 是有效值 */
  permissions?: string[]
}

export interface UserAuthzSnapshotEntry {
  key: string
  value: UserAuthzSnapshotValue
}

function parseCacheArray(raw: string | null): string[] | null {
  if (raw === null) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as { v?: unknown }
    return Array.isArray(parsed.v)
      ? parsed.v.filter((item): item is string => typeof item === 'string')
      : null
  } catch {
    return null
  }
}

/** 读角色维度权限缓存（`AUTH:ROLE:PERMISSIONS:<roleId>`，缓存服务包了一层 `{v}`） */
export async function readRolePermissionsCache(
  client: E2eRedisClient,
  roleId: string,
): Promise<string[] | null> {
  return parseCacheArray(await client.get(rolePermissionsKey(roleId)))
}

/** 读 realm 维度权限缓存（`AUTH:REALM:PERMISSIONS:<realm>`） */
export async function readRealmPermissionsCache(
  client: E2eRedisClient,
  realm = 'admin',
): Promise<string[] | null> {
  return parseCacheArray(await client.get(realmPermissionsKey(realm)))
}

function isAuthzSnapshotValue(value: unknown): value is UserAuthzSnapshotValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 读某用户的全部授权快照（按 av 倒序，最新在前）。
 * 新标签页 / 刷新后的快照通常只有角色面（无 permissions）；权限面由带 `@HasPermission`
 * 的业务端点经 `RbacAuthorizationProvider.getPermissions` 派生后回写（`/auth/permissions`
 * 本身只读 DB 返回菜单，不再写权限缓存）。
 */
export async function readUserAuthzSnapshots(
  client: E2eRedisClient,
  userId: string,
): Promise<UserAuthzSnapshotEntry[]> {
  const keys = await scanKeys(client, userAuthzPattern(userId))
  const entries: UserAuthzSnapshotEntry[] = []
  for (const key of keys) {
    const raw = await client.get(key)
    if (raw === null) {
      continue
    }
    try {
      const parsed = JSON.parse(raw) as { v?: unknown }
      if (isAuthzSnapshotValue(parsed.v)) {
        entries.push({ key, value: parsed.v })
      }
    } catch {
      // 坏值跳过：断言会因缺条目失败，但解析错误不该盖掉真正的业务判据
    }
  }
  return entries.sort((left, right) => (right.value.av ?? 0) - (left.value.av ?? 0))
}

/** 读某用户最新（av 最大）的授权快照；没有返回 null */
export async function readLatestUserAuthzSnapshot(
  client: E2eRedisClient,
  userId: string,
): Promise<UserAuthzSnapshotEntry | null> {
  const snapshots = await readUserAuthzSnapshots(client, userId)
  return snapshots[0] ?? null
}

/** 读纯整数缓存（世代 / 版本）：缺失按 0（与 server `getNumber` 同口径） */
async function readCounter(client: E2eRedisClient, key: string): Promise<number> {
  const raw = await client.get(key)
  const value = raw === null ? 0 : Number(raw)
  return Number.isFinite(value) ? value : 0
}

/** 读全局授权世代 `AUTH:USER:AUTHZ_GEN`（菜单权限内容变更时 INCR） */
export async function readUserAuthzGeneration(client: E2eRedisClient): Promise<number> {
  return readCounter(client, userAuthzGenerationKey())
}

/** 读用户授权版本 `AUTH:USER:VERSION:<userId>`（角色 / 用户授权输入变更时 INCR） */
export async function readUserAuthzVersion(
  client: E2eRedisClient,
  userId: string,
): Promise<number> {
  return readCounter(client, userAuthzVersionKey(userId))
}

/**
 * 兼容旧调用：读某用户最新授权快照的 `permissions` 面。
 *
 * 旧设备维度 `AUTH:PERMISSIONS:<userId>:<deviceId>` 已随 Guard 改读端口删除写路径，
 * deviceId 不再参与键形；保留形参只为既有调用点（role-switch 旅程）稳定。
 */
export async function readPermissionsCache(
  client: E2eRedisClient,
  userId: string,
  _deviceId: string,
): Promise<string[] | null> {
  const latest = await readLatestUserAuthzSnapshot(client, userId)
  if (latest === null || !Array.isArray(latest.value.permissions)) {
    return null
  }
  return latest.value.permissions.filter((item): item is string => typeof item === 'string')
}

/** 登录 intent 的 Web 设备活跃票索引（`AUTH:INTENT:WEB:<deviceId>`；设备级精确删） */
export function authIntentWebKey(deviceId: string): string {
  return `${CACHE_PREFIX}_${ServerCacheKey.AUTH_INTENT_WEB}:${deviceId}`
}

/** 与 `LoginIntentRateService.rateKey` 同口径：`sha256(value)` 前 32 hex */
function loginIntentRateDigest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 32)
}

/**
 * 设备维度的 `AUTH:INTENT:RATE` 精确键（服务端键里只有摘要，不能按设备 id 模式扫）。
 * 覆盖 create / status / scan / confirm / exchange 五个 device scope 维度。
 */
export function authIntentRateDeviceKeys(deviceId: string): string[] {
  const digest = loginIntentRateDigest(deviceId)
  return ['create:device', 'status:device', 'scan:device', 'confirm:device', 'exchange:device'].map(
    (dimension) => `${CACHE_PREFIX}_${ServerCacheKey.AUTH_INTENT_RATE}:${dimension}:${digest}`,
  )
}

/**
 * 该设备的应用缓存键模式（对齐 redis-gc.ts 与 server 拼法）；新分层权限缓存键不含
 * deviceId 不属清理面，旧 AUTH:PERMISSIONS 仅清历史残留。LINK: apps/e2e/lib/server-consts.ts
 */
export function deviceScopedKeyPatterns(deviceId: string): string[] {
  return [
    deviceCacheKey(deviceId),
    deviceCookieRenewKey(deviceId),
    `${CACHE_PREFIX}_${ServerCacheKey.AUTH_SESSIONS}:*:${deviceId}:*`,
    // 遗留键：旧设备维度权限缓存已无写路径（服务端删除写腿），保留模式仅清升级前残留
    `${CACHE_PREFIX}_${ServerCacheKey.AUTH_PERMISSIONS}:*:${deviceId}`,
    `${CACHE_PREFIX}_${ServerCacheKey.AUTH_MFA_VERIFIED}:*:${deviceId}`,
    `${CACHE_PREFIX}_${ServerCacheKey.AUTH_MFA_VERIFIED}:*:${deviceId}:*`,
    `${CACHE_PREFIX}_${ServerCacheKey.AUTH_MFA_TOTP}:*:${deviceId}`,
    `${CACHE_PREFIX}_${ServerCacheKey.AUTH_MFA_WEBAUTN}:*:${deviceId}:*`,
    `${CACHE_PREFIX}_${ServerCacheKey.AUTH_OPAQUE_STATE}:*:${deviceId}:*`,
    authIntentWebKey(deviceId),
    `${CACHE_PREFIX}_${ServerCacheKey.SECURITY_SIGN_TICKET}:${deviceId}`,
    `${CACHE_PREFIX}_${ServerCacheKey.SECURITY_SIGN_AES_KEY}:${deviceId}`,
    `${CACHE_PREFIX}_${ServerCacheKey.SECURITY_CAP_TOKEN}:${deviceId}:*`,
    `${CACHE_PREFIX}_${ServerCacheKey.SECURITY_RSA_PUB_KEY}:${deviceId}`,
    `${CACHE_PREFIX}_${ServerCacheKey.SECURITY_LOCK}:*:${deviceId}`,
    // 敏感操作 step-up ticket（Round7）：`SECURITY:SENSITIVE:{CHALLENGE,TICKET,TICKET:USED}:*`
    // 不以 deviceId 分槽（challenge / ticket hash 为键），TTL 45–300s，按 TTL 自然过期，不在此删除。
    `${ServerCacheKey.APP_MURLOCK}:CAP:${deviceId}`,
    `${ServerCacheKey.APP_MURLOCK}:DEVICE:IP_CHANGE:${deviceId}`,
    `${ServerCacheKey.APP_MURLOCK}:LOCK_GUARD:*:${deviceId}`,
    `${ServerCacheKey.APP_MURLOCK}:SIGN:${deviceId}`,
    `${ServerCacheKey.APP_MURLOCK}:RISK:FAILED_LOGIN:${deviceId}:*`,
    `${ServerCacheKey.APP_MURLOCK}:RISK:DEVICE:${deviceId}`,
    `${ServerCacheKey.APP_MURLOCK}:RISK:USER_DEVICE:*:${deviceId}`,
  ]
}

/**
 * 删掉该设备上的全部 Redis 键（用例收尾自清理；不 FLUSHDB）。模式见
 * {@link deviceScopedKeyPatterns}，风控见 {@link riskDeviceStatePatterns}。
 * 登录 intent 票本体只含 sha256(intentId)：先读 WEB 索引拿 idHash 再精确删。
 */
export async function deleteDeviceScopedKeys(
  client: E2eRedisClient,
  deviceId: string,
): Promise<number> {
  const extraKeys: string[] = [...authIntentRateDeviceKeys(deviceId)]

  const webIndexRaw = await client.get(authIntentWebKey(deviceId))
  if (webIndexRaw !== null) {
    try {
      const index = JSON.parse(webIndexRaw) as { idHash?: unknown }
      if (typeof index.idHash === 'string' && /^[0-9a-f]{64}$/.test(index.idHash)) {
        extraKeys.push(
          ...(await scanKeys(
            client,
            `${CACHE_PREFIX}_${ServerCacheKey.AUTH_INTENT}:${index.idHash}:*`,
          )),
        )
      }
    } catch {
      // 索引损坏时仍删索引本身；票本体按 TTL 过期
    }
  }

  const deleted = await deleteByPatterns(client, deviceScopedKeyPatterns(deviceId))
  if (extraKeys.length === 0) {
    return deleted
  }
  return deleted + (await client.del(extraKeys))
}

/** 按一组精确键 / 模式扫键并删掉命中项（SCAN 不阻塞，命中为 0 时不发 DEL） */
async function deleteByPatterns(
  client: E2eRedisClient,
  patterns: readonly string[],
): Promise<number> {
  const keys: string[] = []
  for (const pattern of patterns) {
    keys.push(...(await scanKeys(client, pattern)))
  }
  return keys.length === 0 ? 0 : client.del(keys)
}
