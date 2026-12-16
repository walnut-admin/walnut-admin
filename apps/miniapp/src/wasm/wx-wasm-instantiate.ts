import initCapWasm from '@/assets/wasm/cap_wasm_bg.wasm?init'
import initOpaqueWasm from '@/assets/wasm/opaque_bg.wasm?init'

/**
 * 生产 WXWebAssembly 加载入口（weapp-vite `?init`）：
 * 构建期把 `.wasm` 作为非内联资产发射，运行期由 `WXWebAssembly.instantiate(path, imports)`
 * 按包内路径加载并归一化 `{ instance, module }` / instance 返回值。
 * 单测不经过本文件，改为注入 Node 字节加载器验证同一份 glue/wasm。
 */
type WasmInit = (imports: Record<string, unknown>) => Promise<unknown>

export const wxWasmInstantiate = {
  cap(imports: Record<string, unknown>): Promise<unknown> {
    return (initCapWasm as unknown as WasmInit)(imports)
  },
  opaque(imports: Record<string, unknown>): Promise<unknown> {
    return (initOpaqueWasm as unknown as WasmInit)(imports)
  },
}
