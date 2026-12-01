/**
 * 路由模板填参（contract 占位常量 → 实际请求 URL）。
 *
 * 占位语法与 OpenAPI paths 同源：`{name}`（C9 / D10 统一；Nest 源仍是 `:name`，
 * route parity 在比对时把两种语法归一为同一占位名）。选共享 helper 而不是各调用点
 * `.replace('{id}', id)` 的原因：
 * - 8 个消费点形态完全相同（单占位、参数必填），helper 是一处实现、一处演进；
 * - 第二段把 template 参数约束到 `ApiPath` 后，常量值是否真的存在于 openapi paths
 *   由类型检查兜底（写错 / 改名 = 编译红），`replace` 直调没有这个锚点；
 * - 替换用函数形式，参数里的 `$&` / `$'` 不会被当成替换模式注入。
 */
export function fillRoute(template: string, params: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => params[name] ?? match)
}
