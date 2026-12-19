import type { Ref } from 'wevu'
import { onHide, onMounted, onShow, onUnload, ref } from 'wevu'
import {
  getKeepAliveGeneration,
  invalidateKeepAlive,
  readKeepAlive,
  writeKeepAlive,
} from './keep-alive'
import { applyCachedRefValues, snapshotRefValues } from './keep-alive-values'

/**
 * 页面级 keep-alive 适配层。
 *
 * 原生给的部分（不要再造）：
 *   · tabBar 页 switchTab：页面实例常驻，只走 onHide / onShow，状态本来就在；
 *   · navigateTo：页面入栈，返回时被 navigateBack 销毁；
 *   · redirectTo / reLaunch：替换 / 清空页面栈，旧实例销毁。
 * 本层补的部分：
 *   · **首次 vs 再次**：有缓存时 onShow 不回到 loading（不闪骨架屏），改为后台静默刷新；
 */

export type KeepAliveLoadStatus = 'loading' | 'success' | 'error'

export interface UseKeepAliveDataOptions<T> {
  /** `keepAliveKey(page, source)` 生成的稳定 key */
  key: string
  /**
   * 真正的数据源（首页是语言包请求）。
   * `signal` 是 advisory：当前 HttpClient / axios 未接入请求取消（`getLocaleMessages`
   * 等 fetcher 会忽略它）；迟到结果由请求 seq / 会话代数丢弃（invalidate / clearKeepAlive）。
   */
  fetcher: (signal?: AbortSignal) => Promise<T>
  /** 再次 onShow 时是否后台静默刷新（默认 true） */
  revalidateOnShow?: boolean
}

export interface UseKeepAliveDataResult<T> {
  data: Ref<T | undefined>
  status: Ref<KeepAliveLoadStatus>
  errorMessage: Ref<string>
  /** 后台刷新中（不改变 status，不闪骨架屏） */
  refreshing: Ref<boolean>
  /** 前台加载：无缓存时进入 loading（骨架屏） */
  load: () => Promise<void>
  /** 后台刷新：保留现有数据，失败静默 */
  refresh: () => Promise<void>
  /** 让本数据源失效（下次进入按首次加载） */
  invalidate: () => void
}

export interface KeepAliveDataController<T> extends UseKeepAliveDataResult<T> {
  /** 生命周期桥：首次挂载触发前台加载（idempotent） */
  start: () => void
  /** 生命周期桥：onShow 重入时决定是否后台刷新 / 重新加载 */
  handleShow: () => void
}

/**
 * keep-alive 数据层的纯状态核心（不注册 wevu 生命周期，便于单测直接驱动 load /
 * invalidate / refresh）。生命周期接入见下方 `useKeepAliveData`。
 */
export function createKeepAliveData<T>(
  options: UseKeepAliveDataOptions<T>,
): KeepAliveDataController<T> {
  // 会话代数：clearKeepAlive 之后，本页在途请求的迟到写入会被丢弃。
  const generation = getKeepAliveGeneration()
  const cached = readKeepAlive<T>(options.key)
  const data = ref<T | undefined>(cached)
  const status = ref<KeepAliveLoadStatus>(cached === undefined ? 'loading' : 'success')
  const errorMessage = ref('')
  const refreshing = ref(false)

  let started = false
  let showCount = 0
  let inFlight: Promise<void> | null = null
  /** 请求代数：invalidate 自增，旧请求（即使忽略 AbortSignal）的迟到结果被丢弃 */
  let requestSeq = 0
  let activeController: AbortController | null = null

  function createAbortController(): AbortController | null {
    try {
      // appPrelude.webRuntime 在构建期注入 AbortController（Node 单测同样提供）
      // eslint-disable-next-line mini-program/no-implicit-runtime-polyfill -- weapp.appPrelude.webRuntime 注入
      return typeof AbortController === 'function' ? new AbortController() : null
    } catch {
      return null
    }
  }

  async function run(background: boolean): Promise<void> {
    if (inFlight) return inFlight

    // 只有「前台加载且没有缓存」才进入 loading（骨架屏）；有缓存的显式加载
    // 也按后台刷新处理 —— keep-alive 的核心取舍是"不闪"。
    if (!background && data.value === undefined) {
      status.value = 'loading'
      errorMessage.value = ''
    }

    const seq = ++requestSeq
    const controller = createAbortController()
    activeController = controller
    refreshing.value = true
    inFlight = (async () => {
      const isStale = () => seq !== requestSeq || controller?.signal.aborted === true

      try {
        const next = await options.fetcher(controller?.signal)
        // 已失效 / 已被新请求取代：不写内存 data、不写缓存、不改状态
        if (isStale()) return
        // 会话边界（clearKeepAlive）之后：同样丢弃迟到结果
        if (generation !== getKeepAliveGeneration()) return
        data.value = next
        writeKeepAlive(options.key, next, generation)
        status.value = 'success'
        errorMessage.value = ''
      } catch (error) {
        if (isStale()) return
        if (generation !== getKeepAliveGeneration()) return
        const message = error instanceof Error ? error.message : String(error)
        if (data.value === undefined) {
          status.value = 'error'
          errorMessage.value = message
        } else {
          // 后台刷新失败：保留旧数据，不把页面切到错误态（首屏不闪）。
          errorMessage.value = message
        }
      } finally {
        // 旧请求不得清掉新请求的 inFlight / refreshing 状态
        if (seq === requestSeq) {
          refreshing.value = false
          inFlight = null
          activeController = null
        }
      }
    })()

    return inFlight
  }

  function load(): Promise<void> {
    return run(false)
  }

  function refresh(): Promise<void> {
    return run(true)
  }

  function start(): void {
    if (started) return
    started = true
    void load()
  }

  function handleShow(): void {
    showCount += 1
    if (!started) {
      start()
      return
    }
    if (showCount === 1) return
    if (data.value === undefined) {
      void load()
      return
    }
    if (options.revalidateOnShow !== false) void refresh()
  }

  return {
    data,
    status,
    errorMessage,
    refreshing,
    load,
    refresh,
    start,
    handleShow,
    invalidate() {
      // 推进请求代数并尽力 abort 在途请求；迟到响应（即使 fetcher 忽略 signal，
      // 如 locale 请求）也不会重填已失效的数据 / 缓存。
      requestSeq += 1
      activeController?.abort()
      activeController = null
      inFlight = null
      refreshing.value = false
      invalidateKeepAlive(options.key)
      data.value = undefined
      status.value = 'loading'
      errorMessage.value = ''
    },
  }
}

export function useKeepAliveData<T>(
  options: UseKeepAliveDataOptions<T>,
): UseKeepAliveDataResult<T> {
  const controller = createKeepAliveData(options)

  // onMounted 覆盖 headless / 组件挂载；onShow 覆盖 tab 切回与页面重入。
  // 首次显示可能先走 onShow 再走 onMounted（页面生命周期顺序随宿主不同）：
  // `started` 保证只发一次；onShow 的**第一次**不触发后台刷新，避免刚加载完
  onMounted(controller.start)
  onShow(controller.handleShow)

  return {
    data: controller.data,
    status: controller.status,
    errorMessage: controller.errorMessage,
    refreshing: controller.refreshing,
    load: controller.load,
    refresh: controller.refresh,
    invalidate: controller.invalidate,
  }
}

/**
 * 把一组本地 ref 挂到 keep-alive 缓存上：页面被销毁重建时恢复，tab 切回本来就不丢。
 * 在 onHide / onUnload 时快照，不监听每次变更（本地演示态的写入频率不值得）。
 */
export function useKeepAliveRefs<R extends Record<string, Ref<unknown>>>(key: string, refs: R): R {
  const generation = getKeepAliveGeneration()
  const cached = readKeepAlive<Record<string, unknown>>(key)
  if (cached) applyCachedRefValues(refs, cached)

  onHide(() => writeKeepAlive(key, snapshotRefValues(refs), generation))
  onUnload(() => writeKeepAlive(key, snapshotRefValues(refs), generation))

  return refs
}

/** 单值版的 keep-alive（会话快照等只读数据）。 */
export function useKeepAliveValue<T>(key: string, initial: () => T): Ref<T> {
  const generation = getKeepAliveGeneration()
  const cached = readKeepAlive<T>(key)
  const value = ref(cached !== undefined ? cached : initial())

  onHide(() => writeKeepAlive(key, value.value, generation))
  onUnload(() => writeKeepAlive(key, value.value, generation))

  return value
}
