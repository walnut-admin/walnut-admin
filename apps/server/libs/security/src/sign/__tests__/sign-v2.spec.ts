import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { buildSignV2Raw, SIGN_V2_EPOCH_MS } from '@walnut/utils/sign-raw'
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_SIGN_V2_REQUIRED_PATHS,
  deriveSignV2AnonymousRequestKey,
  deriveSignV2Key,
  deriveSignV2RequestKey,
  deriveSignV2ResponseKey,
  deriveSignV2TicketKey,
  isSignV2RequiredPath,
  resolveSignV2Config,
} from '../sign-v2'

/**
 * Sign v2 服务端 helper：
 * - 与客户端 sign-sdk 的 golden vector 逐字节对拍（同一组固定值在 `sdk/sign/src/sign-v2.test.ts` 也断言）；
 * - HKDF purpose 域分离（req / resp / ticket / anon）；
 * - 版本配置（mode / 高敏清单 / 影子采样率）默认值与覆盖语义：
 *   Round8 v1 sunset → 未配置默认 `required`；`dual` / `observe` / `off` 必须显式传入。
 */

const GOLDEN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36'
const GOLDEN_RAW =
  'v2\n4:POST\n12:/system/demo\n24:page=1&keyword=%E4%B8%AD\n16:application/json\n' +
  '64:db1e1d174330db0f00974178407b16d090326f28edd3798338fe91c275dc5466\n' +
  '13:1797744000000\n32:0123456789abcdef0123456789abcdef\n6:e41614\n7:st_unit\n' +
  '72:Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36\n'

const GOLDEN_SESSION_KEY_HASH = createHash('sha256').update(Buffer.alloc(32, 7)).digest()

describe('sign v2 golden vector（与 sign-sdk 同值）', () => {
  it('canonical / body hash / kid / HMAC 与客户端固定向量逐字节一致', () => {
    const timestamp = 1797744000000
    const epoch = Math.floor(timestamp / SIGN_V2_EPOCH_MS)
    expect(epoch).toBe(41614)
    expect(`e${epoch}`).toBe('e41614')

    const bodySha256Hex = createHash('sha256').update('{"a":1,"b":"中文"}', 'utf8').digest('hex')
    expect(bodySha256Hex).toBe('db1e1d174330db0f00974178407b16d090326f28edd3798338fe91c275dc5466')

    const raw = buildSignV2Raw({
      method: 'POST',
      path: '/system/demo',
      query: 'page=1&keyword=%E4%B8%AD',
      contentType: 'application/json',
      bodySha256Hex,
      timestamp,
      nonce: '0123456789abcdef0123456789abcdef',
      kid: 'e41614',
      ticketId: 'st_unit',
      ua: GOLDEN_UA,
    })
    expect(raw).toBe(GOLDEN_RAW)

    const key = deriveSignV2RequestKey({
      authSessionKeyHash: GOLDEN_SESSION_KEY_HASH,
      aesKey: 'unit-test-aes-key',
      epoch: 41614,
    })
    const signature = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
    expect(signature).toBe('741ca71803f1396477f7d0e81b6e56e9fc5cd99cd1e5c306ccd2e9cba7d3a3fd')
  })
})

describe('hKDF purpose / epoch 域分离', () => {
  const material = {
    authSessionKeyHash: GOLDEN_SESSION_KEY_HASH,
    aesKey: 'unit-test-aes-key',
  }

  it('req / resp / ticket 三域 key 两两不同，且各自等于独立 HKDF 公式', () => {
    const epoch = 41614
    const manual = (purpose: string) =>
      Buffer.from(
        hkdfSync(
          'sha256',
          GOLDEN_SESSION_KEY_HASH,
          Buffer.from(material.aesKey, 'utf8'),
          Buffer.from(`walnut-reqsign-v2:${purpose}:${epoch}`, 'utf8'),
          32,
        ),
      )

    const reqKey = deriveSignV2RequestKey({ ...material, epoch })
    const respKey = deriveSignV2ResponseKey({ ...material, epoch })
    const ticketKey = deriveSignV2TicketKey({ ...material, epoch })

    expect(reqKey.equals(manual('req'))).toBe(true)
    expect(respKey.equals(manual('resp'))).toBe(true)
    expect(ticketKey.equals(manual('ticket'))).toBe(true)
    expect(
      new Set([reqKey.toString('hex'), respKey.toString('hex'), ticketKey.toString('hex')]).size,
    ).toBe(3)

    // 不同 epoch → 不同 key（12h 轮换）；不同 purpose 不可互用。
    const nextEpochKey = deriveSignV2RequestKey({ ...material, epoch: epoch + 1 })
    expect(nextEpochKey.equals(reqKey)).toBe(false)
    expect(deriveSignV2Key('request', { ...material, epoch }).equals(reqKey)).toBe(true)
  })

  it('匿名单因子：ikm=sha256(UTF8(aesKey)) / salt=UTf8(aesKey) / info=anon:req:<epoch>；与双因子域隔离', () => {
    const epoch = 41614
    const aesKeyBytes = Buffer.from(material.aesKey, 'utf8')
    const manual = Buffer.from(
      hkdfSync(
        'sha256',
        createHash('sha256').update(aesKeyBytes).digest(),
        aesKeyBytes,
        Buffer.from(`walnut-reqsign-v2:anon:req:${epoch}`, 'utf8'),
        32,
      ),
    )
    const anonKey = deriveSignV2AnonymousRequestKey(material.aesKey, epoch)
    expect(anonKey.equals(manual)).toBe(true)

    const dualKey = deriveSignV2RequestKey({ ...material, epoch })
    expect(anonKey.equals(dualKey)).toBe(false)
    // 也不是 v1 单因子 HMAC key = aesKey 原文
    expect(anonKey.equals(aesKeyBytes)).toBe(false)
  })
})

describe('sign v2 灰度配置（resolveSignV2Config）', () => {
  it('默认（未配置 app.signV2）：required（v1 sunset）+ 默认高敏清单保留供 dual + 影子采样关闭', () => {
    const config = resolveSignV2Config(undefined)
    expect(config.mode).toBe('required')
    expect(config.requiredPaths).toEqual(DEFAULT_SIGN_V2_REQUIRED_PATHS)
    expect(config.shadowSampleRate).toBe(0)
    // 空对象 / 空串 mode 同样落默认 required（不靠 env 是否设置）
    expect(resolveSignV2Config({}).mode).toBe('required')
    expect(resolveSignV2Config({ mode: '  ' }).mode).toBe('required')
    expect(resolveSignV2Config({ mode: null }).mode).toBe('required')
  })

  it('env 字符串解析：mode / csv 清单 / 采样率 clamp', () => {
    const config = resolveSignV2Config({
      mode: ' observe ',
      requiredPaths: '/a, /b/* ,,',
      shadowSampleRate: '0.25',
    })
    expect(config.mode).toBe('observe')
    expect(config.requiredPaths).toEqual(['/a', '/b/*'])
    expect(config.shadowSampleRate).toBe(0.25)

    expect(resolveSignV2Config({ mode: 'required' }).mode).toBe('required')
    expect(resolveSignV2Config({ mode: 'dual' }).mode).toBe('dual')
    expect(resolveSignV2Config({ mode: 'off' }).mode).toBe('off')
    expect(resolveSignV2Config({ shadowSampleRate: 5 }).shadowSampleRate).toBe(1)
    expect(resolveSignV2Config({ shadowSampleRate: -1 }).shadowSampleRate).toBe(0)
    expect(resolveSignV2Config({ shadowSampleRate: 'nope' }).shadowSampleRate).toBe(0)
  })

  it('requiredPaths 空串 = 显式空清单（覆盖默认）；数组原样过滤', () => {
    expect(resolveSignV2Config({ requiredPaths: '' }).requiredPaths).toEqual([])
    expect(resolveSignV2Config({ requiredPaths: ['/x', 1, ' /y '] }).requiredPaths).toEqual([
      '/x',
      '/y',
    ])
  })

  it('非法 mode 按最严 required 处理（fail-closed，不静默削弱）', () => {
    expect(resolveSignV2Config({ mode: 'duall' }).mode).toBe('required')
    expect(resolveSignV2Config({ mode: 'true' }).mode).toBe('required')
    expect(resolveSignV2Config({ mode: 'observe-only' }).mode).toBe('required')
  })
})

describe('高敏端点清单（isSignV2RequiredPath）', () => {
  // 显式 dual：Round8 默认 required 下该清单不再参与判定，但保留供显式回滚/兼容模式使用。
  const dual = resolveSignV2Config({ mode: 'dual' })

  it('显式 dual：高敏路径 required v2，只读 / 其它路径仍双读', () => {
    for (const path of [
      '/auth/keys',
      '/shared/ali/sts',
      '/security/sensitive/verify',
      '/auth/sessions/revoke-all',
      '/system/user/lock/reset/u1',
      '/system/user/device/force-quit/d1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      '/system/user/device/lock/d1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      '/system/user/mfa/totp/unbind',
      '/system/user/mfa/webauthn/unbind/abc',
      // Express 大小写不敏感 + 忽略尾斜杠：策略匹配必须同口径（否则同一 handler 绕过 required）
      '/AUTH/KEYS',
      '/auth/keys/',
      '/system/user/device/force-quit/d1_x/',
    ]) {
      expect(isSignV2RequiredPath(path, dual), path).toBe(true)
    }
    for (const path of [
      '/',
      '/auth/permissions',
      '/system/user/lock/read',
      '/auth/mfa/verify',
      '/system/user/device/list',
    ]) {
      expect(isSignV2RequiredPath(path, dual), path).toBe(false)
    }
  })

  it('高敏清单用真实参数路由（`*` 通配），裸前缀不是漏网路由', () => {
    expect(isSignV2RequiredPath('/system/user/device/force-quit', dual)).toBe(false)
    expect(isSignV2RequiredPath('/system/user/device/force-quit/d1_abc', dual)).toBe(true)
    expect(isSignV2RequiredPath('/system/user/device/lock/d1_abc', dual)).toBe(true)
    expect(isSignV2RequiredPath('/system/user/mfa/webauthn/unbind/id1', dual)).toBe(true)
    expect(isSignV2RequiredPath('/system/user/lock/reset/u1', dual)).toBe(true)
  })

  it('observe 不强制（高敏端点也双读）；required 全量；off 不强制', () => {
    const observe = resolveSignV2Config({ mode: 'observe' })
    expect(isSignV2RequiredPath('/auth/keys', observe)).toBe(false)
    const required = resolveSignV2Config({ mode: 'required' })
    expect(isSignV2RequiredPath('/anything', required)).toBe(true)
    // 未配置（生产默认 required）也是全量：普通只读端点同样要求 v2。
    const defaulted = resolveSignV2Config(undefined)
    expect(defaulted.mode).toBe('required')
    expect(isSignV2RequiredPath('/', defaulted)).toBe(true)
    expect(isSignV2RequiredPath('/system/user/lock/read', defaulted)).toBe(true)
    expect(isSignV2RequiredPath('/auth/keys', defaulted)).toBe(true)
    const off = resolveSignV2Config({ mode: 'off' })
    expect(isSignV2RequiredPath('/auth/keys', off)).toBe(false)
  })

  it('自定义清单通配符只匹配业务路径（`*` → `.*`，整串锚定）', () => {
    const custom = resolveSignV2Config({
      mode: 'dual',
      requiredPaths: ['/system/user/*', '/exact'],
    })
    expect(isSignV2RequiredPath('/system/user/lock/read', custom)).toBe(true)
    expect(isSignV2RequiredPath('/system/user', custom)).toBe(false)
    expect(isSignV2RequiredPath('/exact', custom)).toBe(true)
    expect(isSignV2RequiredPath('/exactly', custom)).toBe(false)
    // 正则元字符被转义（`.` 不匹配任意字符）。
    const dotted = resolveSignV2Config({ mode: 'dual', requiredPaths: ['/a.b'] })
    expect(isSignV2RequiredPath('/a.b', dotted)).toBe(true)
    expect(isSignV2RequiredPath('/axb', dotted)).toBe(false)
  })
})
