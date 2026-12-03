/**
 * 共享层与传输层之间的 URL 缝隙。
 *
 * API 模块只产出**不带 base 的路径**（contract 路由常量，如 `/system/locale/message/zh_CN`）；
 * base 由宿主决定：
 *   - 浏览器开发：`/api`（同源，Vite dev proxy 再改写到后端 `/w/v1`）；
 *   - Android 壳 / 生产：绝对地址（如 `http://10.0.2.2:3000/w/v1`）。
 *
 * 这个函数是纯逻辑、可单测，也是 D3「共享层不绑死 axios / 不绑死 base」的落点。
 */
export function joinApiUrl(baseURL: string, path: string): string {
  // 已经是绝对地址（含协议）时原样返回：调用方显式覆盖 base 的逃生口。
  if (/^[a-z][a-z\d+\-.]*:\/\//i.test(path)) {
    return path
  }

  const base = baseURL.replace(/\/+$/, '')
  const suffix = path.replace(/^\/+/, '')

  if (!base) {
    return `/${suffix}`
  }

  return `${base}/${suffix}`
}
