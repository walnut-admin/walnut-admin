import type { MiniAppOpaquePrimitives } from './opaque'
import { createOpaqueWasmAdapter } from '@/utils/wx-opaque'
import { getWxRandomSource } from '@/utils/wx-random-pool'
import { wxWasmInstantiate } from '@/wasm/wx-wasm-instantiate'

/**
 * 生产 OPAQUE 运行期绑定：WXWebAssembly `?init` 路径加载 + wx.getRandomValues 预取池。
 * 单测通过 `loginWithOpaque(..., { primitives })` 注入 Node 加载器 / 假实现，不触发本模块。
 */
let adapter: MiniAppOpaquePrimitives | null = null

export function getRuntimeOpaqueAdapter(): MiniAppOpaquePrimitives {
  adapter ??= createOpaqueWasmAdapter({
    instantiate: wxWasmInstantiate.opaque,
    randomSource: getWxRandomSource(),
  })
  return adapter
}
