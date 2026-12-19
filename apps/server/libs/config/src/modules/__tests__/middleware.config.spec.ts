import { RequestHeaders, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildMiddlewareConfig } from '../middleware.config'

/**
 * F-43（CORS 源白名单）：`middleware.config.ts` 的 `cors.allowOrigin` 此前在非 prod 环境恒为 `*`，而 cors.middleware 恒开 `credentials: true` —— 两者在 CORS 规范里互斥，浏览器会拒绝带凭据的跨源响应（全站 cookie 认证下等于开发态跨源登录失效）。
 * 守四件事：1) dev / stage 返回**显式白名单**（数组、含 admin dev 的 https 源、不含 `*`）；
 * 2) `APP_CORS_ALLOW_ORIGINS` 覆盖优先（含去空白 / 空串回落）；
 * 3) prod 仍是 www 单源（改造前后一致，没有把生产放开）；
 * 4) prod 也接受 env 覆盖（多域名部署场景）。
 * 环境判定改为**显式注入**：原先 `vi.mock('@walnut-server/config/utils/env')` 靠模块级 getter 改 isProd，但 `isolate: false` 下模块图跨文件共享，mock 会随 worker 的求值顺序失效或泄漏。现在用例把 `{ isProd }` 传给 buildMiddlewareConfig，`APP_CORS_ALLOW_ORIGINS` 仍用 `vi.stubEnv`（预设的统一钩子会复位）。
 */

interface ICorsConfig {
  allowOrigin: string | string[] | boolean
  allowMethod: string[]
  allowHeader: string[]
  exposedHeaders: string[]
}

function loadCorsConfig(options: { prod?: boolean; override?: string } = {}): ICorsConfig {
  if (options.override === undefined) {
    vi.stubEnv('APP_CORS_ALLOW_ORIGINS', '')
  } else {
    vi.stubEnv('APP_CORS_ALLOW_ORIGINS', options.override)
  }

  return buildMiddlewareConfig({ isProd: options.prod ?? false }).cors as ICorsConfig
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('middleware.cors.allowOrigin：显式源白名单（F-43）', () => {
  it('development → 数组白名单，且不含通配源', () => {
    const { allowOrigin } = loadCorsConfig()

    expect(Array.isArray(allowOrigin)).toBe(true)
    expect(allowOrigin).not.toBe('*')
    expect(allowOrigin).not.toContain('*')
  })

  it('development 白名单覆盖 admin dev（https 3100，mkcert 起 https）与 server / docs 端口', () => {
    const { allowOrigin } = loadCorsConfig()
    const origins = allowOrigin as string[]

    // admin dev：vite-plugin-mkcert 让 dev server 走 https；127.0.0.1 是 VITE_HOST 默认值
    expect(origins).toContain('https://127.0.0.1:3100')
    expect(origins).toContain('https://localhost:3100')
    // 后端自身（Scalar / 直连调试）与 docs dev
    expect(origins).toContain('http://127.0.0.1:3000')
    expect(origins).toContain('http://localhost:8886')
    // 双协议双 host 的稳定规模（4 端口 × 2 host × 2 协议）
    expect(origins).toHaveLength(16)
  })

  it('stage 同样走白名单（stage 不是 prod，也不是通配源）', () => {
    const { allowOrigin } = loadCorsConfig()

    expect(Array.isArray(allowOrigin)).toBe(true)
    expect(allowOrigin).not.toContain('*')
  })

  it('production → https://www.<config.domain> 单源（改造前后一致）', () => {
    const { allowOrigin } = loadCorsConfig({ prod: true })

    expect(allowOrigin).toBe('https://www.walnut-admin.com')
  })

  it('env 覆盖 APP_CORS_ALLOW_ORIGINS 优先：逗号分隔 + 去空白', () => {
    const { allowOrigin } = loadCorsConfig({
      override: ' https://a.example.com , https://b.example.com ',
    })

    expect(allowOrigin).toEqual(['https://a.example.com', 'https://b.example.com'])
  })

  it('env 覆盖为空串 / 全空白 → 回落到内置默认值（不是空白名单）', () => {
    expect(loadCorsConfig({ override: '' }).allowOrigin).toHaveLength(16)
    expect(loadCorsConfig({ override: ' , , ' }).allowOrigin).toHaveLength(16)
  })

  it('prod 也接受 env 覆盖（多域名部署不必改代码）', () => {
    const { allowOrigin } = loadCorsConfig({
      prod: true,
      override: 'https://www.example.com,https://admin.example.com',
    })

    expect(allowOrigin).toEqual(['https://www.example.com', 'https://admin.example.com'])
  })

  it('方法与头白名单不受影响（改造只碰 allowOrigin）', () => {
    const { allowMethod, allowHeader } = loadCorsConfig()

    expect(allowMethod).toEqual(['GET', 'POST', 'DELETE', 'PUT', 'PATCH'])
    expect(allowHeader).toContain('Authorization')
  })

  it('native 会话签名的五个头都在 CORS allowHeader（Android stock preflight 不再拒签名头）', () => {
    const { allowHeader } = loadCorsConfig()

    // allowHeader 从 Object.values(RequestHeaders) 派生；缺常量就会在跨源 preflight 阶段被浏览器拒掉。
    expect(allowHeader).toEqual(
      expect.arrayContaining(['X-Sign-Mode', 'X-Sign-Key-Id', 'X-Sign', 'X-Nonce', 'X-Timestamp']),
    )
  })
})

/**
 * F1（stock APK 真实 Android 回归）：原生签名请求在 CORS preflight 被拒 ——
 * `Request header field x-sign-key-id is not allowed by Access-Control-Allow-Headers`。
 * 根因是 `X-Sign-Mode` / `X-Sign-Key-Id` 两个签名头不在 allowHeader 中。
 * 守三件事：1) 两个头都在 allowHeader；2) RequestHeaders 与凭据头常量全部被带入（含
 * x-device-id / x-refresh-token / x-client-type / x-cap-token）；3) prod 与 dev 无分叉。
 */
describe('middleware.cors.allowHeader：原生签名头（F1）', () => {
  it('包含 X-Sign-Mode 与 X-Sign-Key-Id', () => {
    const { allowHeader } = loadCorsConfig()

    expect(allowHeader).toContain('X-Sign-Mode')
    expect(allowHeader).toContain('X-Sign-Key-Id')
  })

  it('所有 RequestHeaders 与凭据头常量都进入 allowHeader（原生端实发头无遗漏）', () => {
    const { allowHeader } = loadCorsConfig()

    for (const header of [
      ...Object.values(RequestHeaders),
      ...Object.values(WalnutAdminConstAuthHeaderKeys),
    ]) {
      expect(allowHeader).toContain(header)
    }

    expect(allowHeader).toEqual(
      expect.arrayContaining([
        'X-Sign',
        'X-Nonce',
        'X-Timestamp',
        'X-Sign-Mode',
        'X-Sign-Key-Id',
        'x-device-id',
        'x-refresh-token',
        'x-client-type',
        'x-cap-token',
      ]),
    )
  })

  it('生产与开发环境的 allowHeader 同样包含两个签名头（不按环境裁剪）', () => {
    const prod = loadCorsConfig({ prod: true }).allowHeader

    expect(prod).toContain('X-Sign-Mode')
    expect(prod).toContain('X-Sign-Key-Id')
  })
})

/**
 * Round7 task-54：高价值响应签名头 `X-Response-Sign` 是**非 safelisted 响应头**，浏览器跨源
 * （admin dev 3100 → server 3000）默认对它 `getResponseHeader` 返回 null；必须由
 * `Access-Control-Expose-Headers` 显式暴露，否则客户端永远拿不到响应签名 → 白名单请求全量 fail-closed。
 */
describe('middleware.cors.exposedHeaders：响应签名头（Round7）', () => {
  it('dev / stage / prod 都 expose X-Response-Sign', () => {
    expect(loadCorsConfig().exposedHeaders).toContain('X-Response-Sign')
    expect(loadCorsConfig({ prod: true }).exposedHeaders).toContain('X-Response-Sign')
  })

  it('exposedHeaders 只列显式需要的响应头（不放开通配 *）', () => {
    const { exposedHeaders } = loadCorsConfig()

    expect(exposedHeaders).toEqual(['X-Response-Sign'])
  })
})
