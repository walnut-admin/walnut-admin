/**
 * 最小宿主构建期宏声明（`import.meta.glob`）。
 *
 * 本包的 tsconfig 不引入 `vite/client`（那会把宿主的构建假设整套带进包边界），
 * 但 CodeMirror 的默认语言词条加载器要用 Vite 的 `import.meta.glob` 宏 —— 这里只补这一条
 * 最小声明，与 `css.d.ts` 同判据：需要哪条补哪条，不整包引入。
 */
interface ImportMeta {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>
}
