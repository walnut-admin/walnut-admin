/**
 * CJS 默认导出互操作：`module.default ?? module`（只解一层）。
 *
 * 背景（ESM P1）：阿里云等 SDK 是 tsc 编译的 CJS（`exports.default = Client`）。
 * Node ESM 的 default 导入拿到的是 `module.exports`（真正的类在 `.default` 上），而
 * Vite / Vitest / SWC 的互操作会先按 `__esModule` 解一层 —— 两种形态在这里收敛到同一个
 * 构造函数。ADR 0033 记录 ESM 翻转的互操作面。
 *
 * 为什么只解一层：`.default.default` 不是真实发布形态；递归解包会把「模块本来就导出名为
 * `default` 的值」误伤（多剥一层）。
 *
 * @param moduleExports import 到的模块对象（可能是 namespace，也可能是已解包的默认导出）
 * @returns 真正的默认导出（无 `.default` 时原样返回入参）
 */
export function cjsDefault<T>(moduleExports: unknown): T {
  const interop = moduleExports as { default?: T } | null | undefined
  return interop?.default ?? (moduleExports as T)
}
