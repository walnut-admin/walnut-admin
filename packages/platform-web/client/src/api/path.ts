import type { ApiPath, ApiPathPrefix } from '@walnut/api-types'

/**
 * 路由模板填参 / 动态拼接（contract 路由常量 → 实际请求 URL）。
 *
 * 占位语法与 OpenAPI paths 同源：`{name}`（C9 / 统一；Nest 源仍是 `:name`，
 * route parity 在比对时把两种语法归一为同一占位名）。两个 helper 各自带类型约束：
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
