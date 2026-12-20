/**
 * 内存版 `SessionKeyStorePort`：测试 / 单标签内存态 / 宿主未提供持久化时的占位。
 *
 * 只持有**引用**（`material` 句柄原样透传，不序列化）：WebCrypto non-extractable `CryptoKey` 与
 * pure-JS 句柄都可用；**刷新后记录消失**。生产 Web 用 IDB adapter、miniapp/mobile 用封存 /
 * Keystore adapter。`load` 返回浅拷贝；`saveIfAbsent` / `replace` 在事件循环内原子；不做跨标签锁。
 */

import type { SessionKeyStorePort, SessionKeyStoreWriteResult, StoredSessionKey } from './types'

function copyRecord(record: StoredSessionKey): StoredSessionKey {
  return {
    ...record,
    ...(record.rotation === undefined ? {} : { rotation: { ...record.rotation } }),
  }
}

export function createMemorySessionKeyStore(
  initial: readonly StoredSessionKey[] = [],
): SessionKeyStorePort {
  const records = new Map<string, StoredSessionKey>()
  for (const record of initial) records.set(record.sid, copyRecord(record))

  return {
    async load(sid: string): Promise<StoredSessionKey | null> {
      const record = records.get(sid)
      return record === undefined ? null : copyRecord(record)
    },

    async saveIfAbsent(record: StoredSessionKey): Promise<SessionKeyStoreWriteResult> {
      const existing = records.get(record.sid)
      if (existing !== undefined) return { record: copyRecord(existing), created: false }
      records.set(record.sid, copyRecord(record))
      return { record: copyRecord(record), created: true }
    },

    async replace(expectedKid: string, next: StoredSessionKey): Promise<boolean> {
      const existing = records.get(next.sid)
      if (existing === undefined || existing.kid !== expectedKid) return false
      records.set(next.sid, copyRecord(next))
      return true
    },

    async delete(sid: string): Promise<void> {
      records.delete(sid)
    },

    async listSids(): Promise<string[]> {
      return [...records.keys()]
    },
  }
}
