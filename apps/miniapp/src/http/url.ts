/**
 * 共享层与传输层之间的 URL 缝隙（小程序版）。
 *
 * API 模块只产出**不带 base 的路径**（contract 路由常量，如 `/system/locale/message/zh_CN`）；
 * base 由宿主决定：开发期取 `.env` 的 `VITE_MINIAPP_API_BASE_URL`（本机 NestJS），
 * 真机 / 生产换成一个已在微信后台配置的合法域名。
 *
 * 与 `apps/mobile-app/src/http/url.ts` 是同一段纯逻辑的两份实现：`apps/docs` 的
 * `plans/mobile-miniapp-plan` D3 明确「共享包不绑死传输」，而这两个 app 的传输宿主完全不同
 * （浏览器 fetch vs 小程序请求层），按同篇 §1.2 的「纯度优先」原则（宁可 app 内重复，
 * 不把 DOM / Node API 塞进共享包）留在各自端内；将来若出现第三端再按 ADR 0035 评估上收。
 */
export function joinApiUrl(baseURL: string, path: string): string {
  // 已是绝对地址（含协议）时原样返回：调用方显式覆盖 base 的逃生口。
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
