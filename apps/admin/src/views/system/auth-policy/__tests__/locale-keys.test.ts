import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SELF_SERVICE_TEXTS } from '@/views/app/self-service/messages'
import { POLICY_TEXTS, translatePolicyFallback } from '../messages'

/**
 * 新增 UI 文案 key 与 seed `sys_locale.json` 的对账（REV-CLIENT-06）。
 *
 * 策略页面所有 key 必须已入库（seed 有 zh/en），除非它走本地中英文兜底（校验/TTL 等
 * 尚未入 seed 的 key）；session / roleMode / MFA 等直接复用共享 `tr` 的 key 必须入库。
 */
function findSeedPath(startDir: string): string {
  let dir = startDir

  while (true) {
    const candidate = resolve(dir, 'apps/server/db/seed/sys_locale.json')
    if (existsSync(candidate)) return candidate

    const parent = dirname(dir)
    if (parent === dir) throw new Error(`sys_locale.json not found from ${startDir}`)
    dir = parent
  }
}

const seedPath = findSeedPath(process.cwd())

const LANG_ZH = 'a31ee391-d5dc-58e5-9318-decda4f7e62a'
const LANG_EN = 'caf7d119-be81-5a8c-bd5c-fa8a832dbd85'

interface LocaleRow {
  lang_id: string
  key: string
  value: string
}

const localeRows = JSON.parse(readFileSync(seedPath, 'utf8')) as LocaleRow[]
const seeded = new Map<string, { zh?: string; en?: string }>()

for (const row of localeRows) {
  if (row.lang_id !== LANG_ZH && row.lang_id !== LANG_EN) continue

  const entry = seeded.get(row.key) ?? {}
  if (row.lang_id === LANG_ZH) entry.zh = row.value
  else entry.en = row.value
  seeded.set(row.key, entry)
}

const SEEDED_UI_KEYS = [
  // session.vue
  'app.security.sessions.loadFailed',
  'app.security.sessions.confirmRevoke',
  'app.security.sessions.confirmRevokeOthers',
  'app.security.sessions.confirmRevokeAll',
  'app.security.sessions.revoked',
  'app.security.sessions.keepCurrent',
  'app.security.sessions.revokeAll',
  'app.security.sessions.readOnly',
  'app.security.sessions.empty',
  'app.security.sessions.revoke',
  'app.security.sessions.current',
  'app.security.sessions.realmClient',
  'app.security.sessions.expiresAt',
  'app.security.sessions.absoluteExpiresAt',
  'app.security.sessions.deviceId',
  'app.security.sessions.lastActiveAt',
  // switchRoleMode.vue
  'app.base.roleMode.switchable',
  'app.base.roleMode.combinable',
  'app.base.switchRoleMode',
  'app.base.switchRoleMode.confirm',
  // MFA tab
  'mfa.loadFailed',
  'app.security.webauthn.unbindConfirm',
  'app.security.webauthn.credential.empty',
  'app.security.webauthn.credential.idPrefix',
  'app.security.webauthn.credential.deviceId',
  'app.security.webauthn.credential.lastUsedAt',
  // TOTP 备用码重新生成 / 丢失设备恢复提示
  'mfa.totp.recovery.hint',
  'mfa.totp.regenerate.action',
  'mfa.totp.regenerate.title',
  'mfa.totp.regenerate.tip',
  'mfa.totp.regenerate.proofLabel',
  'mfa.totp.regenerate.proofPlaceholder',
  'mfa.totp.regenerate.proofHint',
  'mfa.totp.regenerate.proofInvalid',
  'mfa.totp.regenerate.submit',
  'mfa.totp.regenerate.newCodesTitle',
  'mfa.totp.regenerate.newCodesHint',
  'mfa.totp.regenerate.done',
  'mfa.totp.regenerate.copyFailed',
]

const POLICY_FALLBACK_ONLY_KEY_PREFIXES = ['sys.authPolicy.validation.', 'sys.authPolicy.ttl.']

describe('新增 UI 文案 key × sys_locale seed（REV-CLIENT-06）', () => {
  it('session / roleMode / MFA 新文案 key 在 seed 中同时有 zh 与 en', () => {
    for (const key of SEEDED_UI_KEYS) {
      const entry = seeded.get(key)
      expect(entry?.zh, `${key} 缺中文 seed`).toBeTruthy()
      expect(entry?.en, `${key} 缺英文 seed`).toBeTruthy()
    }
  })

  it('策略页面 key：已在 seed 的必须有双语；校验/TTL key 必须有安全的中英文兜底', () => {
    for (const [key, [i18nKey, zh, en]] of Object.entries(POLICY_TEXTS)) {
      expect(zh, `${key} 缺中文兜底`).toBeTruthy()
      expect(en, `${key} 缺英文兜底`).toBeTruthy()

      const isFallbackOnly = POLICY_FALLBACK_ONLY_KEY_PREFIXES.some((prefix) =>
        i18nKey.startsWith(prefix),
      )
      const entry = seeded.get(i18nKey)

      if (isFallbackOnly) {
        const fallbackZh = translatePolicyFallback(key as keyof typeof POLICY_TEXTS, {}, 'zh_CN')
        const fallbackEn = translatePolicyFallback(key as keyof typeof POLICY_TEXTS, {}, 'en_US')
        expect(fallbackZh).not.toBe('')
        expect(fallbackEn).not.toBe('')
        // 兜底文案不能只是裸 key
        expect(fallbackZh).not.toContain('sys.authPolicy.')
        expect(fallbackEn).not.toContain('sys.authPolicy.')
      } else {
        expect(entry?.zh, `${i18nKey} 缺中文 seed`).toBeTruthy()
        expect(entry?.en, `${i18nKey} 缺英文 seed`).toBeTruthy()
      }
    }
  })

  it('app 自助页 / 策略新字段 / QR 账号域文案 key 在 seed 中同时有 zh 与 en', () => {
    const extraKeys = [
      ...Object.values(SELF_SERVICE_TEXTS).map(([i18nKey]) => i18nKey),
      'sys.authPolicy.col.allowedLoginChannels',
      'sys.authPolicy.col.requireMfaSetup',
      'sys.authPolicy.field.allowedLoginChannels',
      'sys.authPolicy.field.requireMfaSetup',
      'sys.authPolicy.channel.otp',
      'sys.authPolicy.channel.opaque',
      'sys.authPolicy.channel.wechat',
      'sys.authPolicy.channel.oauth',
      'sys.authPolicy.channel.qr',
      'sys.authPolicy.channels.empty',
      'sys.authPolicy.channels.hint',
      'sys.authPolicy.validation.allowedLoginChannelsInvalid',
      'qr.confirm.realm',
      'qr.confirm.realm.admin',
      'qr.confirm.realm.app',
      'qr.confirm.realm.unknown',
      'qr.confirm.realmHint',
    ]

    for (const key of new Set(extraKeys)) {
      if (key.startsWith('sys.authPolicy.validation.')) continue
      const entry = seeded.get(key)
      expect(entry?.zh, `${key} 缺中文 seed`).toBeTruthy()
      expect(entry?.en, `${key} 缺英文 seed`).toBeTruthy()
    }
  })
})
