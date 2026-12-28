/**
 * 切换 `app.auth.qrcode`（录制环境前置/恢复）：root 协议客户端 + 真实 40119 step-up（TOTP）→
 * PATCH /system/policy-center/app-settings（CAS expectedVersion + reason）。
 * 用法：node apps/e2e/scripts/round19-recording/toggle-qr-setting.ts <0|1> "<reason>"
 */
import process from 'node:process'
import { flushTrackedDevices } from '../../lib/device-fixtures.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'

const desired = Number(process.argv[2] ?? '1')
if (desired !== 0 && desired !== 1) throw new Error('desired 必须是 0 或 1')
const reason =
  process.argv[3] ?? (desired === 1 ? '开启扫码登录用于多端录制验证' : '恢复扫码登录关闭基线')

const root = await rootClient()
try {
  const effective = await root.root<{
    items: Array<{ key: string; value: unknown; source: string; version: number }>
  }>('GET', '/system/policy-center/effective?key=app.auth.qrcode')
  const item = effective.items[0]
  if (item === undefined) throw new Error('effective 未返回 app.auth.qrcode')
  console.log('before', JSON.stringify(item))
  if (item.value === desired) {
    console.log('already at desired value; skip patch')
  } else {
    const result = await root.rootWithStepUp<Record<string, unknown>>(
      'PATCH',
      '/system/policy-center/app-settings',
      {
        key: 'app.auth.qrcode',
        value: desired,
        expectedVersion: item.version,
        reason,
      },
    )
    console.log('patched', JSON.stringify(result).slice(0, 1200))
  }
  const after = await root.root<{
    items: Array<{ key: string; value: unknown; source: string; version: number }>
  }>('GET', '/system/policy-center/effective?key=app.auth.qrcode')
  console.log('after', JSON.stringify(after.items[0]))
  const pub = await root.root<{ auth?: { qrcode?: boolean } }>('GET', '/app/setting/public')
  console.log('public.auth.qrcode=', pub.auth?.qrcode)
} finally {
  await flushTrackedDevices()
}
process.exit(0)
