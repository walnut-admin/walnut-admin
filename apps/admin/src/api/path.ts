import type { ApiPath, ApiPathPrefix } from '@walnut/api-types'

/**
 * 路由模板填参 / 动态拼接（contract 路由常量 → 实际请求 URL）。
 *
 * 占位语法与 OpenAPI paths 同源：`{name}`（C9 / D10 统一；Nest 源仍是 `:name`，
 * route parity 在比对时把两种语法归一为同一占位名）。两个 helper 各自带类型约束：
 *
 * - {@link fillRoute}：`template` 必须是 `paths` 的键（`ApiPath`），同时按模板里的
 *   占位名要求实参 —— 模板写错 / 改名 / 参数名不匹配都是编译红；
 * - {@link appendRoute}：`prefix` 只能取 `ApiPathPrefix`（paths 里动态路径的静态前缀）
 *   —— 尾参端点的前缀拼错 / 改名同样编译红；完整路径由 route parity 与真实调用面兜底。
 *
 * 替换用函数形式，参数里的 `$&` / `$'` 不会被当成替换模式注入。
 */
export function fillRoute<P extends ApiPath>(
  template: P,
  params: Record<TemplateParamNames<P>, string>,
): string {
  return applyParams(template, params)
}

/**
 * 动态尾段拼接（contract 前缀 + 运行时段）。
 *
 * 只做 `/` 连接；传给它的前缀受 {@link ApiPathPrefix} 约束，这是「动态拼接」的
 * 显式 API（不是 `string` 兜底）—— 静态端点请直接用 `satisfies ApiPath` 或 fillRoute。
 *
 * 段参数的类型是 `(string | number)[]`，**类型约束已排除 `undefined` 脏段**；若运行期
 * 仍传入 `undefined`（绕过类型检查），`join('/')` 会把它收敛成**空段**（相邻 `/` 保留），
 * 不会像旧模板串那样拼出字面量 `undefined`。
 */
export function appendRoute<P extends ApiPathPrefix>(
  prefix: P,
  ...segments: (string | number)[]
): string {
  return [prefix, ...segments].join('/')
}

/** 从路径模板里抽出全部占位名（`/x/{a}/{b}` → `'a' | 'b'`） */
type TemplateParamNames<P extends string> = P extends `${string}{${infer Name}}${infer Rest}`
  ? Name | TemplateParamNames<Rest>
  : never

function applyParams(template: string, params: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => params[name] ?? match)
}
