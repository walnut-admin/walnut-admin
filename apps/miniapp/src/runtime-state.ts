/**
 * 小程序 AppService 级**跨 chunk 运行时状态**的唯一命名空间。
 *
 * weapp-vite 的小模块可能被内联到不同 chunk，模块级 `let` / `Map` 不能保证跨页面 /
 * 跨组件看到同一份；状态必须挂到 `globalThis`（AppService 唯一）。此前
 * `session-events.ts` 与 `navigation/projection-store.ts` 各自占用一个全局键；这里把
 * 它们收口到同一个命名空间下，按 slot 区分，仍保持零 wx / wevu / axios 依赖。
 */
export type RuntimeStateSlot =
  | 'sessionEvents'
  | 'navigationProjection'
  | 'storageTombstones'
  | 'storageVault'
  | 'authCapabilities'

interface RuntimeStateStore {
  version: number
  slots: Partial<Record<RuntimeStateSlot, unknown>>
}

const RUNTIME_STATE_HOST_KEY = '__walnutMiniRuntimeState__'
const RUNTIME_STATE_VERSION = 1

function getStore(): RuntimeStateStore {
  const host = globalThis as unknown as Record<string, unknown>
  const existing = host[RUNTIME_STATE_HOST_KEY] as RuntimeStateStore | undefined
  if (
    existing &&
    typeof existing === 'object' &&
    existing.version === RUNTIME_STATE_VERSION &&
    existing.slots !== null &&
    typeof existing.slots === 'object'
  ) {
    return existing
  }

  const created: RuntimeStateStore = { version: RUNTIME_STATE_VERSION, slots: {} }
  host[RUNTIME_STATE_HOST_KEY] = created
  return created
}

/**
 * 读取 / 初始化一个命名 slot。`isValid` 用来校验浏览器热重载 / 旧版本遗留的坏形状，
 * 不合格时重新创建，避免把一个 `undefined` 状态当成有效单例。
 */
export function getRuntimeStateSlot<T>(
  slot: RuntimeStateSlot,
  isValid: (value: unknown) => value is T,
  create: () => T,
): T {
  const store = getStore()
  const existing = store.slots[slot]
  if (isValid(existing)) return existing

  const created = create()
  store.slots[slot] = created
  return created
}
