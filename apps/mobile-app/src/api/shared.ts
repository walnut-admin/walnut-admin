import type { MobileHttpClient } from '@/http/fetch-client'
import { AuthRoutes, SharedRoutes } from '@walnut/contract'

/**
 * 共享能力（区划 / vendor keys / Ali STS）的移动端消费层。
 *
 * - 区划：`/shared/area/children?pcode=0` 与 `/shared/area/feedback?codes=…` 明文；
 * - vendor keys：`/auth/keys` 的 `B` 是设备 RSA 信封 → `decryptResponseField` 解包；
 * - Ali STS：`/shared/ali/sts` 的 accessKeyId / accessKeySecret / stsToken 是 RSA 信封 → 逐字段解包。
 * 解密后的敏感明文只留在函数栈内，返回摘要（掩码 / 长度）给页面；失败原样抛给调用方（40105 等）。
 */

export interface SharedAreaNode {
  code: string
  name: string
  pcode: string
  depth?: number
  isLeaf?: boolean
  children?: SharedAreaNode[]
}

export interface SharedAreaFeedbackSummary {
  count: number
  rootNames: string[]
}

export interface SharedVendorKeysSummary {
  baiduKeyMasked: string
  baiduKeyLength: number
}

export interface SharedStsSummary {
  region: string
  bucket: string
  accessKeyIdMasked: string
  accessKeyIdLength: number
  accessKeySecretLength: number
  stsTokenMasked: string
  stsTokenLength: number
}

export interface SharedApi {
  listProvinces: () => Promise<SharedAreaNode[]>
  getAreaFeedback: (codes: string[]) => Promise<SharedAreaFeedbackSummary>
  getVendorKeys: () => Promise<SharedVendorKeysSummary>
  getStsToken: () => Promise<SharedStsSummary>
}

export interface CreateSharedApiDeps {
  client: Pick<MobileHttpClient, 'get' | 'decryptResponseField'>
}

function maskSecret(value: string): string {
  if (value.length === 0) return '(空)'
  if (value.length <= 6) return '•'.repeat(value.length)
  return `${value.slice(0, 3)}…${value.slice(-2)}`
}

function countAreaNodes(nodes: readonly SharedAreaNode[]): number {
  let count = 0
  for (const node of nodes) {
    count += 1
    if (Array.isArray(node.children) && node.children.length > 0) {
      count += countAreaNodes(node.children)
    }
  }
  return count
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`[mobile-app] 共享能力响应缺少字段：${field}`)
  }
  return value
}

export function createSharedApi(deps: CreateSharedApiDeps): SharedApi {
  const { client } = deps

  return {
    async listProvinces() {
      const data = await client.get<SharedAreaNode[]>({
        url: `${SharedRoutes.AREA}/children`,
        params: { pcode: '0' },
      })
      if (!Array.isArray(data)) {
        throw new TypeError('[mobile-app] 区划响应格式异常')
      }
      return data
    },

    async getAreaFeedback(codes) {
      if (codes.length === 0) return { count: 0, rootNames: [] }
      const data = await client.get<SharedAreaNode[]>({
        url: `${SharedRoutes.AREA}/feedback`,
        params: { codes: codes.join(',') },
      })
      if (!Array.isArray(data)) {
        throw new TypeError('[mobile-app] 区划反馈响应格式异常')
      }
      return {
        count: countAreaNodes(data),
        rootNames: data.map((node) => node.name).filter((name) => typeof name === 'string'),
      }
    },

    async getVendorKeys() {
      const data = await client.get<{ B?: unknown }>({ url: AuthRoutes.KEYS })
      const envelope = requireString(data?.B, 'B')
      const plain = await client.decryptResponseField(envelope)
      if (plain === '') throw new TypeError('[mobile-app] vendor key 解密结果为空')
      return { baiduKeyMasked: maskSecret(plain), baiduKeyLength: plain.length }
    },

    async getStsToken() {
      const data = await client.get<Record<string, unknown>>({ url: `${SharedRoutes.ALI}/sts` })
      const accessKeyIdEnvelope = requireString(data?.accessKeyId, 'accessKeyId')
      const accessKeySecretEnvelope = requireString(data?.accessKeySecret, 'accessKeySecret')
      const stsTokenEnvelope = requireString(data?.stsToken, 'stsToken')
      const region = requireString(data?.region, 'region')
      const bucket = requireString(data?.bucket, 'bucket')
      const accessKeyId = await client.decryptResponseField(accessKeyIdEnvelope)
      const accessKeySecret = await client.decryptResponseField(accessKeySecretEnvelope)
      const stsToken = await client.decryptResponseField(stsTokenEnvelope)
      return {
        region,
        bucket,
        accessKeyIdMasked: maskSecret(accessKeyId),
        accessKeyIdLength: accessKeyId.length,
        accessKeySecretLength: accessKeySecret.length,
        stsTokenMasked: maskSecret(stsToken),
        stsTokenLength: stsToken.length,
      }
    },
  }
}
