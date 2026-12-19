import { utf8Bytes } from '@/utils/hmac-sha256'

/**
 * cap.js `cap_wasm_bg.wasm` 的最小 WXWebAssembly 适配 glue（36 KB wasm，@cap.js/wasm@0.0.6）。
 *
 * 二进制契约（spike §2.1）：
 *   imports: { wbg: { __wbindgen_init_externref_table } }
 *   exports: memory / solve_pow(i32,i32,i32,i32) -> i64 / __wbindgen_export_0 (externref table) /
 *            __wbindgen_malloc / __wbindgen_realloc / __wbindgen_start
 * 初始化顺序：实例化 → 绑定 wasm → 调用 `__wbindgen_start()`（由它触发 import 里的 table.grow/set）。
 * 字符串参数用 `utf8Bytes` 写入 wasm 内存（不依赖 TextEncoder）；返回值用 BigInt.asUintN(64)。
 */

export interface CapWasmExternrefTable {
  grow: (delta: number) => number
  set: (index: number, value: unknown) => void
  get: (index: number) => unknown
}

export interface CapWasmExports {
  memory: { buffer: ArrayBuffer }
  solve_pow: (saltPtr: number, saltLen: number, targetPtr: number, targetLen: number) => bigint
  __wbindgen_export_0: CapWasmExternrefTable
  __wbindgen_malloc: (size: number, align: number) => number
  __wbindgen_realloc?: (ptr: number, oldSize: number, newSize: number, align: number) => number
  __wbindgen_start: () => void
}

export interface CapWasmInstantiateResult {
  instance?: { exports?: CapWasmExports }
  exports?: CapWasmExports
  module?: unknown
}

export type CapWasmInstantiate = (
  imports: Record<string, unknown>,
) => Promise<CapWasmInstantiateResult | CapWasmExports>

let wasm: CapWasmExports | null = null
let initPromise: Promise<void> | null = null

function normalizeInstance(result: CapWasmInstantiateResult | CapWasmExports): CapWasmExports {
  const candidate = result as CapWasmInstantiateResult
  const exports = candidate.instance?.exports ?? candidate.exports ?? (result as CapWasmExports)
  if (!exports || typeof exports.solve_pow !== 'function' || !exports.memory) {
    throw new Error('[miniapp] cap wasm instantiate returned no usable exports')
  }
  return exports
}

/** 初始化 cap wasm（单飞；已初始化直接返回）。 */
export function initCapWasm(instantiate: CapWasmInstantiate): Promise<void> {
  if (wasm !== null) return Promise.resolve()
  initPromise ??= (async () => {
    let exportsRef: CapWasmExports | null = null
    const imports = {
      wbg: {
        __wbindgen_init_externref_table() {
          if (exportsRef === null) {
            throw new Error('[miniapp] cap wasm table initialized before instance')
          }
          const table = exportsRef.__wbindgen_export_0
          const offset = table.grow(4)
          table.set(0, undefined)
          table.set(offset + 0, undefined)
          table.set(offset + 1, null)
          table.set(offset + 2, true)
          table.set(offset + 3, false)
        },
      },
    }

    const result = await instantiate(imports)
    exportsRef = normalizeInstance(result)
    wasm = exportsRef
    exportsRef.__wbindgen_start()
  })().catch((error: unknown) => {
    wasm = null
    initPromise = null
    throw error
  })

  return initPromise
}

function passString(exportsRef: CapWasmExports, value: string): { ptr: number; len: number } {
  const bytes = utf8Bytes(value)
  const ptr = exportsRef.__wbindgen_malloc(bytes.length, 1) >>> 0
  const memory = new Uint8Array(exportsRef.memory.buffer)
  memory.set(bytes, ptr)
  return { ptr, len: bytes.length }
}

/**
 * 求解单个 PoW：返回满足 `sha256(salt + n)` 以 target 开头的 n（u64 非负整数）。
 * cap.js 客户端协议以 `number` 上传，这里校验安全整数范围（正常解远小于 2^53）。
 */
export function solveCapPow(salt: string, target: string): bigint {
  if (wasm === null) {
    throw new Error('[miniapp] cap wasm is not initialized')
  }

  const saltArg = passString(wasm, salt)
  const targetArg = passString(wasm, target)
  const raw = wasm.solve_pow(saltArg.ptr, saltArg.len, targetArg.ptr, targetArg.len)
  const value = typeof raw === 'bigint' ? raw : BigInt(raw)
  return BigInt.asUintN(64, value)
}

/** 单测 / 诊断用：当前是否已初始化。 */
export function isCapWasmReady(): boolean {
  return wasm !== null
}
