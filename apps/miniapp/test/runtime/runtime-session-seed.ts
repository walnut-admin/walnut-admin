import { WalnutAdminConstAppTokenKey } from '@walnut/contract'
import { sealRecord } from '@walnut/storage-sdk'

/**
 * headless 运行期「已登录会话」种子：storage-sdk v2 记录 + 固定 test-only keyring 文件。
 *
 * 旧明文 AT 不再被读取路径长期返回（fail-closed，计划 §6.2），所以运行期测试不再往
 * `setStorageSync` 写明文会话，而是直接种 v2 密文与 keyring 文件（冷启动同步读路径）。
 * key 是固定测试向量（非生产 key）；每次 sealRecord 用随机 IV。
 */
const TEST_RAW_KEY = Uint8Array.from({ length: 32 }, (_, index) => (index * 7 + 3) & 0xff)
const TEST_KEY_HEX = Array.from(TEST_RAW_KEY, (byte) => byte.toString(16).padStart(2, '0')).join('')
const TEST_KID = 'k1-0011223344556677'
const NAMESPACE = 'walnut-miniapp.credential-store'
const KEYRING_FILE_NAME = 'walnut-mini-vault.keyring'

export interface RuntimeSessionSeed {
  keyringJson: string
  record: string
}

export async function createRuntimeSessionSeed(sessionJson: string): Promise<RuntimeSessionSeed> {
  const record = await sealRecord({
    key: TEST_RAW_KEY,
    kid: TEST_KID,
    namespace: NAMESPACE,
    recordKey: WalnutAdminConstAppTokenKey.ACCESS,
    plaintext: sessionJson,
  })
  return {
    record,
    keyringJson: JSON.stringify({
      v: 1,
      revision: 1,
      currentKid: TEST_KID,
      nextGeneration: 2,
      keys: [{ kid: TEST_KID, generation: 1, createdAt: 1, keyHex: TEST_KEY_HEX }],
    }),
  }
}

export interface RuntimeWxSeedPort {
  env: { USER_DATA_PATH: string }
  getFileSystemManager: () => {
    writeFileSync: (path: string, data: string, encoding?: string) => void
  }
  setStorageSync: (key: string, value: unknown) => void
}

export interface SeedableRuntimeSession {
  getWx?: () => RuntimeWxSeedPort
  callWxMethod?: (name: string, ...args: unknown[]) => unknown
}

/** 在页面首次导航（session 原型 reLaunch hook）里种 keyring 文件 + v2 AT 记录。 */
export function seedRuntimeSession(
  session: SeedableRuntimeSession,
  seed: RuntimeSessionSeed,
): void {
  const wx = session.getWx?.()
  if (wx === undefined) {
    throw new Error('[runtime-seed] session.getWx() unavailable')
  }
  wx.getFileSystemManager().writeFileSync(
    `${wx.env.USER_DATA_PATH}/${KEYRING_FILE_NAME}`,
    seed.keyringJson,
    'utf8',
  )
  wx.setStorageSync(WalnutAdminConstAppTokenKey.ACCESS, seed.record)
}
