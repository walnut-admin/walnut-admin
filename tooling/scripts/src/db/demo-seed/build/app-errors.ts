/**
 * 异常日志 `app_error`（12 行，脱敏快照）。
 *
 * 注意：全局 exception filter 把异常统一包成 HTTP 200（`response.status(HttpStatus.OK)`），
 * 失败语义在 `response_code` / `response_msg` 里，因此这里 `status_code` 恒 200 —— 与真实落库一致。
 * headers 的 cookie / x-sign 一律 `[FILTERED]`，payload 凭据 `[MASKED]`，stack 只留仓库相对路径。
 */
import type { DeviceRuntime } from './devices.ts'
import { ERROR_SEEDS } from '../catalog.ts'
import { hex32, uuidV7At } from '../prng.ts'
import { atLocal, iso } from '../time.ts'
import { runtimeFor } from './devices.ts'
import { deptIdFor, postIdFor, roleIdFor, userIdFor } from './helpers.ts'

type Row = Record<string, unknown>

const COLUMNS = [
  'id',
  'message',
  'stack',
  'status_code',
  'path',
  'method',
  'headers',
  'payload',
  'raw_payload',
  'error_type',
  'user_id',
  'response_code',
  'response_msg',
  'ip',
  'env',
  'created_at',
] as const

const PLACEHOLDERS: ReadonlyArray<readonly [string, string]> = [
  ['[DEMO-OPS-CONTENT]', deptIdFor('OPS-CONTENT')],
  ['[DEMO-POST-SPECIALIST]', postIdFor('specialist')],
  ['role-auditor', roleIdFor('auditor')],
]

function applyPlaceholders(value: unknown): unknown {
  if (typeof value === 'string') {
    let out = value
    for (const [from, to] of PLACEHOLDERS) out = out.split(from).join(to)
    return out
  }
  if (Array.isArray(value)) return value.map((item) => applyPlaceholders(item))
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = applyPlaceholders(item)
    }
    return out
  }
  return value
}

function userAgentFor(device: DeviceRuntime | null): string {
  if (device === null) {
    return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
  }
  if (device.browser.startsWith('WeChat') && device.platform === 'iOS') {
    return 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.55(0x1800372e) NetType/5G Language/zh_CN'
  }
  if (device.platform === 'macOS') {
    return 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  }
  if (device.platform === 'iPadOS' || device.platform === 'iOS') {
    return 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1'
  }
  if (device.browser.startsWith('Firefox')) {
    return 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'
  }
  if (device.platform.startsWith('Linux')) {
    return 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  }
  if (device.browser.startsWith('Edge')) {
    return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
  }
  return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
}

export interface AppErrorsBuildResult {
  tables: { app_error: Row[] }
  columns: Record<string, readonly string[]>
}

export function buildAppErrors(
  anchor: Date,
  seed: string,
  runtime: ReadonlyMap<string, DeviceRuntime>,
): AppErrorsBuildResult {
  const drafts = ERROR_SEEDS.map((item, index) => {
    const device =
      item.deviceKey === null || item.deviceKey === undefined
        ? null
        : runtimeFor(runtime, item.deviceKey)
    const ip = item.ip ?? device?.ip ?? '192.0.2.1'
    const created = atLocal(anchor, item.daysAgo, item.time, (index * 7) % 60)
    const requestId = `req_${hex32(`app_error:${item.key}:${iso(created)}`).slice(0, 16)}`
    const payload = applyPlaceholders({
      body: item.body ?? {},
      query: item.query ?? {},
      params: item.params ?? {},
    })
    const headers: Record<string, unknown> = {
      host: 'demo.walnut-admin.example',
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/json',
      'user-agent': userAgentFor(device),
      referer: 'https://demo.walnut-admin.example/',
      'x-request-id': requestId,
      'x-language': 'zh_CN',
      'x-timezone': 'Asia/Shanghai',
      cookie: '[FILTERED]',
      'x-sign': '[FILTERED]',
    }
    return {
      created,
      row: {
        message: item.message,
        stack: item.stack,
        status_code: 200,
        path: applyPlaceholders(item.path) as string,
        method: item.method,
        headers,
        payload,
        raw_payload: null,
        error_type: item.errorType,
        user_id: item.userKey === null ? null : userIdFor(item.userKey),
        response_code: item.responseCode,
        response_msg: item.responseMsg,
        ip,
        env: item.env,
        created_at: iso(created),
      },
    }
  })

  drafts.sort((a, b) => a.created.getTime() - b.created.getTime())
  const rows: Row[] = drafts.map((draft, index) => ({
    id: uuidV7At(draft.created.getTime(), index, 'app_error', seed),
    ...draft.row,
  }))

  return { tables: { app_error: rows }, columns: { app_error: COLUMNS } }
}
