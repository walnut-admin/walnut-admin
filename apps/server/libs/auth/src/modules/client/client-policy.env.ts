import type {
  IWalnutAdminClientPolicyOnNewLogin,
  IWalnutAdminClientPolicyReplaceScope,
} from '@walnut/contract'
import process from 'node:process'
import { ClientPolicyOnNewLogin, ClientPolicyReplaceScope } from '@walnut/contract'

/**
 * 端级策略 env 兜底解析（纯函数）：行值 > env > contract 默认。
 * 未设置 = undefined（区别于显式 false / 0）；脏值 invalid=true，由 service 记 error 后回落。
 * 不用 auth.config.ts 的 fallback 值：它把「未配置」与「配置成默认值」混在一起，无法算 sources。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-r2-policy-management-plan.md
 */
export interface IClientPolicyEnvValue<T> {
  value: T | undefined
  /** 值存在但非法（脏配置）；调用方应记录 error 并回落 */
  invalid: boolean
}

export interface IClientPolicyEnvResolution {
  allowConcurrent: IClientPolicyEnvValue<boolean>
  shareToken: IClientPolicyEnvValue<boolean>
  maxSessions: IClientPolicyEnvValue<number>
  onNewLogin: IClientPolicyEnvValue<IWalnutAdminClientPolicyOnNewLogin>
  replaceScope: IClientPolicyEnvValue<IWalnutAdminClientPolicyReplaceScope>
  absoluteTtlAdmin: IClientPolicyEnvValue<number>
  absoluteTtlApp: IClientPolicyEnvValue<number>
  requireDevice: IClientPolicyEnvValue<boolean>
  requireSign: IClientPolicyEnvValue<boolean>
  requireCap: IClientPolicyEnvValue<boolean>
  requireMfa: IClientPolicyEnvValue<boolean>
}

type EnvRecord = Record<string, string | undefined>

function empty<T>(): IClientPolicyEnvValue<T> {
  return { value: undefined, invalid: false }
}

function readOptionalBoolean(env: EnvRecord, key: string): IClientPolicyEnvValue<boolean> {
  const raw = env[key]?.trim()
  if (raw === undefined || raw === '') return empty()

  const normalized = raw.toLowerCase()
  if (normalized === '1' || normalized === 'true') return { value: true, invalid: false }
  if (normalized === '0' || normalized === 'false') return { value: false, invalid: false }
  return { value: undefined, invalid: true }
}

function readOptionalInteger(env: EnvRecord, key: string): IClientPolicyEnvValue<number> {
  const raw = env[key]?.trim()
  if (raw === undefined || raw === '') return empty()

  const parsed = Number(raw)
  if (!Number.isInteger(parsed)) return { value: undefined, invalid: true }
  return { value: parsed, invalid: false }
}

function readOptionalEnum<T extends string>(
  env: EnvRecord,
  key: string,
  allowed: readonly T[],
): IClientPolicyEnvValue<T> {
  const raw = env[key]?.trim().toLowerCase()
  if (raw === undefined || raw === '') return empty()

  return allowed.includes(raw as T)
    ? { value: raw as T, invalid: false }
    : { value: undefined, invalid: true }
}

export function resolveClientPolicyEnv(env: EnvRecord = process.env): IClientPolicyEnvResolution {
  return {
    allowConcurrent: readOptionalBoolean(env, 'AUTH_CLIENT_ALLOW_CONCURRENT'),
    shareToken: readOptionalBoolean(env, 'AUTH_CLIENT_SHARE_TOKEN'),
    maxSessions: readOptionalInteger(env, 'AUTH_CLIENT_MAX_SESSIONS'),
    onNewLogin: readOptionalEnum(
      env,
      'AUTH_CLIENT_ON_NEW_LOGIN',
      Object.values(ClientPolicyOnNewLogin),
    ),
    replaceScope: readOptionalEnum(
      env,
      'AUTH_CLIENT_REPLACE_SCOPE',
      Object.values(ClientPolicyReplaceScope),
    ),
    absoluteTtlAdmin: readOptionalInteger(env, 'AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN'),
    absoluteTtlApp: readOptionalInteger(env, 'AUTH_DEFAULT_ABSOLUTE_TTL_APP'),
    requireDevice: readOptionalBoolean(env, 'AUTH_CLIENT_REQUIRE_DEVICE'),
    requireSign: readOptionalBoolean(env, 'AUTH_CLIENT_REQUIRE_SIGN'),
    requireCap: readOptionalBoolean(env, 'AUTH_CLIENT_REQUIRE_CAP'),
    requireMfa: readOptionalBoolean(env, 'AUTH_CLIENT_REQUIRE_MFA'),
  }
}
