import type { CapPowSolver } from './cap-protocol'
import type { CapWasmInstantiate } from '@/wasm/cap_wasm_glue'
import { initCapWasm, isCapWasmReady, solveCapPow } from '@/wasm/cap_wasm_glue'
import { solveCapChallenge } from './cap-protocol'

/**
 * CAP 求解器门面：把 WXWebAssembly 适配的 cap_wasm 包装成 `CapPowSolver`。
 * 生产 instantiate 走 weapp-vite `?init` 的 WXWebAssembly 路径加载（动态 import，
 * 单测可注入 Node 字节加载器，避免测试期触发小程序 wasm 入口）。
 */

let productionInstantiate: Promise<CapWasmInstantiate> | null = null

async function resolveInstantiate(instantiate?: CapWasmInstantiate): Promise<CapWasmInstantiate> {
  if (instantiate !== undefined) return instantiate
  productionInstantiate ??= import('@/wasm/wx-wasm-instantiate')
    .then((module) => module.wxWasmInstantiate.cap as unknown as CapWasmInstantiate)
    .catch((error: unknown) => {
      productionInstantiate = null
      throw error
    })
  return productionInstantiate
}

export class CapWasmSolver {
  private instantiate: CapWasmInstantiate | null = null

  async init(instantiate?: CapWasmInstantiate): Promise<void> {
    this.instantiate = instantiate ?? (await resolveInstantiate())
    await initCapWasm(this.instantiate)
  }

  get ready(): boolean {
    return isCapWasmReady()
  }

  solvePow: CapPowSolver = (salt, target) => solveCapPow(salt, target)
}

let singleton: CapWasmSolver | null = null
let initPromise: Promise<void> | null = null

export function getCapWasmSolver(): CapWasmSolver {
  singleton ??= new CapWasmSolver()
  return singleton
}

export function ensureCapWasmReady(instantiate?: CapWasmInstantiate): Promise<void> {
  const solver = getCapWasmSolver()
  initPromise ??= solver.init(instantiate).catch((error: unknown) => {
    initPromise = null
    throw error
  })
  return initPromise
}

export async function solveCurrentCapChallenge(
  challenge: { c: number; s: number; d: number },
  token: string,
  instantiate?: CapWasmInstantiate,
): Promise<number[]> {
  await ensureCapWasmReady(instantiate)
  return solveCapChallenge(challenge, token, getCapWasmSolver().solvePow)
}

/** 单测用：重置模块级单飞（不重置已加载 wasm 本体）。 */
export function resetCapSolverInitForTests(): void {
  initPromise = null
  singleton = null
}
