import type { DeviceRsaKeyPairRecord } from '@walnut/client/persistent/rsa-keypair/index'

/**
 * 设备 RSA 私钥 non-extractable 迁移状态机（Phase B，显式灰度 / pending 续完）。
 * 旧 PEM 不能变成不可导出 key：生成新 keypair → 落 pending → force 新公钥 → 只用新私钥
 * 解一次 `/sign/aes-key` → 成功才 active + 清旧 PEM；失败 force 回旧公钥并确认旧 PEM 可解
 * 后删 pending；回滚也失败则保留 pending + 旧 PEM 供下次续完。验证必须单候选，不能靠双读兜底。
 * 副作用全部经 `ports` 注入，便于用真实 WebCrypto + fake 服务端状态单测。
 */

export type DeviceRsaKeyPairMigrationFailureReason =
  | 'keygen'
  | 'persist'
  | 'register'
  | 'verify'
  | 'rollback'

export type DeviceRsaKeyPairMigrationResult =
  | { status: 'no-legacy' }
  | { status: 'already-migrated'; kid: string }
  | { status: 'migrated'; kid: string }
  | { status: 'rolled-back'; reason: DeviceRsaKeyPairMigrationFailureReason }
  | {
      status: 'failed'
      reason: DeviceRsaKeyPairMigrationFailureReason
      /** 已落 pending 槽位时给出，供诊断；不含任何密钥材料。 */
      kid?: string
    }

export interface LegacyDeviceRsaKeyPair {
  publicKeyPem: string
  privateKeyPem: string
}

export interface DeviceRsaKeyPairMigrationPorts {
  /** 跨标签互斥（Web Locks / 测试用队列）；实现方负责真正的锁语义。 */
  runExclusive: <T>(task: () => Promise<T>) => Promise<T>
  /** 当前仍有效的旧 PEM 对；任一缺失 / 为空返回 null（不可用于回滚）。 */
  readLegacy: () => Promise<LegacyDeviceRsaKeyPair | null>
  /** 读 v2 槽位（已按过期清理；损坏应抛错，由调用方降级旧 PEM）。 */
  readStored: () => Promise<DeviceRsaKeyPairRecord | null>
  /** 生成**新的** non-extractable keypair 候选（status=pending，尚未写入）。 */
  createPendingCandidate: () => Promise<DeviceRsaKeyPairRecord>
  /** 事务内 get→put：已有记录则返回已有记录（另一标签/上次崩溃的 pending）。 */
  storePendingIfAbsent: (candidate: DeviceRsaKeyPairRecord) => Promise<DeviceRsaKeyPairRecord>
  /** 仅在服务端已确认用新公钥、且新私钥验证通过后调用：标 active + 清旧 PEM + 广播。 */
  activate: (record: DeviceRsaKeyPairRecord, legacyPrivateKeyPem: string) => Promise<void>
  /** 回滚成功后调用：删除 pending 槽位 + 恢复旧 PEM 为当前。 */
  rollback: (kid: string, legacyPrivateKeyPem: string) => Promise<void>
  /** `POST /security/sign/initial { rsaPubKey, force: true }`（只 force，不做 false 重发）。 */
  forceRegister: (publicKeyPem: string) => Promise<void>
  /** 只用给定这一把私钥（CryptoKey 或旧 PEM）解 `/security/sign/aes-key` 的响应；成功 true。 */
  verifyPrivateKey: (privateKey: CryptoKey | string) => Promise<boolean>
}

/**
 * 执行 / 续完一次旧 PEM → non-extractable 迁移。可安全重复调用（幂等）：
 * - 已是 active：`already-migrated`；
 * - 旧 PEM 已不存在且无 pending：`no-legacy`；
 * - pending：先验证是否已生效，未生效才 force 新公钥，再验证，失败回滚旧公钥。
 */
export async function migrateLegacyDeviceRsaKeyPair(
  ports: DeviceRsaKeyPairMigrationPorts,
): Promise<DeviceRsaKeyPairMigrationResult> {
  return await ports.runExclusive(async () => {
    let stored: DeviceRsaKeyPairRecord | null
    try {
      stored = await ports.readStored()
    } catch {
      // v2 槽位损坏 → 不信任它；按无 v2 处理（调用方应在别处清理损坏记录）。
      stored = null
    }

    if (stored?.status === 'active') {
      return { status: 'already-migrated', kid: stored.kid }
    }

    const legacy = await ports.readLegacy()

    let record: DeviceRsaKeyPairRecord | null = stored
    let resumed = stored !== null

    if (!record) {
      if (!legacy) return { status: 'no-legacy' }

      let candidate: DeviceRsaKeyPairRecord
      try {
        candidate = await ports.createPendingCandidate()
      } catch {
        return { status: 'failed', reason: 'keygen' }
      }

      try {
        record = await ports.storePendingIfAbsent(candidate)
      } catch {
        return { status: 'failed', reason: 'keygen' }
      }

      if (record.status === 'active') {
        return { status: 'already-migrated', kid: record.kid }
      }
      // 不是我们刚生成的 → 另一个标签/上次启动留下了 pending：按「续完」处理，先试解。
      resumed = record.kid !== candidate.kid
    }

    const kid = record.kid
    const pending = record

    // 续完场景：服务端可能已经是新公钥（上次 force 成功但响应丢失 / 页面崩溃）。
    // 先只用新私钥试解，成功则无需再次 force，直接激活。
    if (resumed) {
      let alreadyEffective = false
      try {
        alreadyEffective = await ports.verifyPrivateKey(pending.privateKey)
      } catch {
        alreadyEffective = false
      }
      if (alreadyEffective) {
        try {
          await ports.activate(pending, legacy?.privateKeyPem ?? '')
        } catch {
          return { status: 'failed', reason: 'persist', kid }
        }
        return { status: 'migrated', kid }
      }
    }

    // 让服务端切到新公钥。失败时无法判断服务端是否已应用（请求可能已到达）→ 保留
    // pending + 旧 PEM 下次续试；这次不改动任何持久状态。
    try {
      await ports.forceRegister(pending.publicKeyPem)
    } catch {
      return { status: 'failed', reason: 'register', kid }
    }

    let verifiedNew = false
    try {
      verifiedNew = await ports.verifyPrivateKey(pending.privateKey)
    } catch {
      verifiedNew = false
    }

    if (verifiedNew) {
      try {
        await ports.activate(pending, legacy?.privateKeyPem ?? '')
      } catch {
        // 服务端已切新 key；pending 仍在，下次启动先试解成功 → 再激活。
        return { status: 'failed', reason: 'persist', kid }
      }
      return { status: 'migrated', kid }
    }

    // 验证失败：可能服务端没接受 / 缓存竞争 / 新 key 不可用。没有旧 PEM 就无法回滚，
    // 只能保留 pending（下次启动再试）；有旧 PEM 则 force 回旧公钥并确认旧私钥能解。
    if (!legacy) {
      return { status: 'failed', reason: 'verify', kid }
    }

    try {
      await ports.forceRegister(legacy.publicKeyPem)
    } catch {
      return { status: 'failed', reason: 'rollback', kid }
    }

    let legacyVerified = false
    try {
      legacyVerified = await ports.verifyPrivateKey(legacy.privateKeyPem)
    } catch {
      legacyVerified = false
    }

    if (!legacyVerified) {
      // 旧公钥也没验证成：不删除 pending / 旧 PEM，下次启动继续尝试收敛。
      return { status: 'failed', reason: 'rollback', kid }
    }

    try {
      await ports.rollback(kid, legacy.privateKeyPem)
    } catch {
      return { status: 'failed', reason: 'rollback', kid }
    }

    return { status: 'rolled-back', reason: 'verify' }
  })
}
