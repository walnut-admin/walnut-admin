import { SecurityRoutes } from '@walnut/contract'
import { joinApiUrl } from './url'

/**
 * mobile-app 的标准 cap.js 求解器（ADR 0044）。
 *
 * - 自托管资产：`public/vendor/cap/widget@0.1.25.js` + `cap_wasm.js` / `cap_wasm_bg.wasm`
 *   （随 Vite 复制到 dist 根，同源加载，离线可用）；
 * - `window.CAP_CUSTOM_WASM_URL` 必须是**绝对 URL**（widget 在 blob worker 里动态 import），
 *   指向 glue `cap_wasm.js`；`apiEndpoint` 由 baseURL 拼 `/security/cap/`；
 * - CAP token 只存内存（短时、不落盘）；solve 单飞，并发 40116/40117 只触发一次求解；
 * - 永不日志输出 token。
 */

/** 自托管 widget 路径（Vite public 根） */
export const MOBILE_CAP_WIDGET_PATH = '/vendor/cap/widget@0.1.25.js'
/** 自托管 WASM glue 路径（同目录兄弟 cap_wasm_bg.wasm 由 glue 自己解析） */
export const MOBILE_CAP_WASM_PATH = '/vendor/cap/cap_wasm.js'

export interface CapSolveResult {
  success?: boolean
  token?: string
}

export interface CapWidgetInstance {
  token?: string | null
  solve: () => Promise<CapSolveResult | undefined>
  reset?: () => void
}

export type CapWidgetConstructor = new (
  options: { apiEndpoint: string },
  element?: HTMLElement,
) => CapWidgetInstance

interface CapRuntimeGlobals {
  Cap?: CapWidgetConstructor
  CAP_CUSTOM_WASM_URL?: string
  document?: Document
  location?: { origin?: string }
}

/** CAP token 读写 + 求解接缝（fetch client 与单测共用）。 */
export interface CapTokenSolver {
  /** 当前内存中的 token；无则 null */
  getToken: () => string | null
  /** 单飞求解并保存新 token（失败不写 token） */
  solve: () => Promise<string>
  /** 清掉当前 token（参数给出时仅当其仍是该 token 才清，避免误清新 token） */
  invalidate: (usedToken?: string | null) => void
}

export interface CapSolverOptions {
  /** 与 FetchHttpClient 相同的 baseURL（相对 `/api` 或绝对 `http://.../w/v1`） */
  baseURL: string
  /** 页面 origin；缺省 `location.origin`（单测可注入） */
  origin?: string
  /** 单测 / 预加载注入点；缺省动态加载自托管 widget */
  loadCap?: () => Promise<CapWidgetConstructor>
  /** 单测 / 非 DOM 环境注入点；缺省 `document` */
  document?: Document
}

export function buildCapApiEndpoint(baseURL: string): string {
  const endpoint = joinApiUrl(baseURL, SecurityRoutes.CAP)
  return endpoint.endsWith('/') ? endpoint : `${endpoint}/`
}

export function resolveCapWasmUrl(origin: string): string {
  const normalized = origin.replace(/\/+$/, '')
  return normalized === '' ? MOBILE_CAP_WASM_PATH : `${normalized}${MOBILE_CAP_WASM_PATH}`
}

export function resolveCapWidgetUrl(origin: string): string {
  const normalized = origin.replace(/\/+$/, '')
  return normalized === '' ? MOBILE_CAP_WIDGET_PATH : `${normalized}${MOBILE_CAP_WIDGET_PATH}`
}

function runtimeGlobals(): CapRuntimeGlobals {
  return globalThis as unknown as CapRuntimeGlobals
}

function ensureCapWasmUrl(origin: string): void {
  if (origin === '') return
  runtimeGlobals().CAP_CUSTOM_WASM_URL = resolveCapWasmUrl(origin)
}

let widgetLoadPromise: Promise<CapWidgetConstructor> | null = null

/** 动态加载自托管 widget；若 `window.Cap` 已存在则直接复用。 */
export function loadCapWidget(
  options: { origin?: string; document?: Document } = {},
): Promise<CapWidgetConstructor> {
  const globals = runtimeGlobals()
  if (typeof globals.Cap === 'function') {
    return Promise.resolve(globals.Cap)
  }

  const origin = options.origin ?? globals.location?.origin ?? ''
  const doc = options.document ?? globals.document
  if (origin === '' || doc === undefined) {
    return Promise.reject(new Error('[cap] cannot load widget without browser document/origin'))
  }

  ensureCapWasmUrl(origin)

  if (widgetLoadPromise !== null) {
    return widgetLoadPromise
  }

  widgetLoadPromise = new Promise<CapWidgetConstructor>((resolve, reject) => {
    const script = doc.createElement('script')
    script.src = resolveCapWidgetUrl(origin)
    script.async = true
    script.dataset.walnutCapWidget = 'true'

    const fail = (message: string) => {
      widgetLoadPromise = null
      script.remove?.()
      reject(new Error(message))
    }

    script.addEventListener(
      'load',
      () => {
        const loaded = globals.Cap
        if (typeof loaded !== 'function') {
          fail('[cap] widget script loaded but window.Cap is unavailable')
          return
        }
        resolve(loaded)
      },
      { once: true },
    )
    script.addEventListener(
      'error',
      () => {
        fail('[cap] failed to load self-hosted widget script')
      },
      { once: true },
    )

    const mount = doc.head ?? doc.documentElement ?? doc.body
    if (mount === null || mount === undefined) {
      fail('[cap] document has no mount point for widget script')
      return
    }
    mount.appendChild(script)
  })

  return widgetLoadPromise
}

/**
 * 创建 mobile-app CAP 求解器（token 仅内存保存；并发 solve 单飞）。
 */
export function createCapSolver(options: CapSolverOptions): CapTokenSolver {
  const apiEndpoint = buildCapApiEndpoint(options.baseURL)
  let token: string | null = null
  let pending: Promise<string> | null = null

  function resolveOrigin(): string {
    if (options.origin !== undefined) return options.origin
    return runtimeGlobals().location?.origin ?? ''
  }

  function resolveDocument(): Document | undefined {
    return options.document ?? runtimeGlobals().document
  }

  async function doSolve(): Promise<string> {
    const origin = resolveOrigin()
    ensureCapWasmUrl(origin)

    const CapCtor = await (options.loadCap ?? (() => loadCapWidget({ origin })))()
    const doc = resolveDocument()
    const element = doc?.createElement('cap-widget')

    if (element !== undefined && doc !== undefined) {
      element.style.display = 'none'
      const mount = doc.documentElement ?? doc.body
      mount?.appendChild(element)
    }

    let cap: CapWidgetInstance | undefined
    try {
      cap =
        element === undefined ? new CapCtor({ apiEndpoint }) : new CapCtor({ apiEndpoint }, element)
      const result = await cap.solve()
      const solvedToken =
        typeof result?.token === 'string' && result.token !== '' ? result.token : cap.token

      if (typeof solvedToken !== 'string' || solvedToken === '') {
        throw new Error('[cap] solver returned no token')
      }

      return solvedToken
    } finally {
      try {
        cap?.reset?.()
      } catch {
        // reset 仅做清理；失败不覆盖原始求解结果 / 错误
      }
      element?.remove()
    }
  }

  return {
    getToken: () => token,
    solve: () => {
      if (pending !== null) return pending
      pending = doSolve()
        .then((next) => {
          token = next
          return next
        })
        .finally(() => {
          pending = null
        })
      return pending
    },
    invalidate: (usedToken?: string | null) => {
      if (usedToken === undefined || token === usedToken) {
        token = null
      }
    },
  }
}
