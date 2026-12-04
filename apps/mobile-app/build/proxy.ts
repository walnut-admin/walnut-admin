import type { ProxyOptions } from 'vite'

/**
 * `VITE_PROXY` 的最小复刻：与 `apps/admin` 的 `useAppEnvProxy` / `createViteProxy` 同语义，
 * 但只保留 `/api` 一条（本批 mobile-app 没有 socket）。
 *
 * JSON 形状沿用 admin 的元组：`[[1, "/api", "http://127.0.0.1:3000/w/v1"]]`，
 * 第一位是开关（数字 1 才启用），第二位是前端前缀，第三位是后端目标。
 * 开发代理只活在 Vite dev server 里，构建产物里没有它；生产 / 原生壳用
 * `VITE_API_BASE_URL` 直连后端（见 src/http/url.ts）。
 */
export type DevProxyTuple = [number, string, string]

export interface DevProxyRule {
  prefix: string
  target: string
}

export function parseDevProxy(raw: string | undefined): DevProxyRule[] {
  if (!raw) {
    return []
  }

  // VITE_PROXY 是开发者手填的 JSON；格式错误直接抛，让 dev server 启动失败而不是静默不走代理。
  const tuples = JSON.parse(raw) as DevProxyTuple[]

  return tuples
    .filter(([enabled, prefix, target]) => +enabled === 1 && prefix.length > 0 && target.length > 0)
    .map(([, prefix, target]) => ({ prefix, target }))
}

/** 去掉前缀但保留尾部路径：`/api/system/x` → `/system/x`（与 admin 的 rewrite 逐字同义）。 */
export function createProxyRewrite(prefix: string) {
  return (path: string) => path.replace(new RegExp(`^${prefix}`), '')
}

export function buildDevProxyTable(
  env: Record<string, string | undefined>,
): Record<string, ProxyOptions> {
  const table: Record<string, ProxyOptions> = {}

  for (const { prefix, target } of parseDevProxy(env.VITE_PROXY)) {
    table[prefix] = {
      target,
      changeOrigin: true,
      rewrite: createProxyRewrite(prefix),
      secure: false,
    }
  }

  return table
}
