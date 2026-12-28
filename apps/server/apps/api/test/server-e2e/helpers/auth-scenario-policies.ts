import type { IWalnutAdminClientType } from '@walnut/contract'
import type { Client } from 'pg'
import type { ScenarioBaseline, ScenarioPolicyView } from './auth-scenario-fixtures'
import type { ServerE2eApiClient, ServerE2eHttpResponse } from './client'
import { buildPolicyKey, codeOf, dataOf } from './auth-scenario-fixtures'

/**
 * 场景 auth_client_policy 的 API 包装（AU-04 拆分关注点）：
 * 乐观锁安全（自动读取当前 version）、status 独立端点、按基线幂等恢复。
 * 端策略以 `clientType` 单维唯一（路由 `/system/auth/policy/:clientType`）。
 */
export interface ScenarioPolicyManager {
  readPolicy: (clientType: IWalnutAdminClientType) => Promise<ScenarioPolicyView>
  patchPolicy: (
    clientType: IWalnutAdminClientType,
    patch: Record<string, unknown>,
    options?: { reason?: string; expectedVersion?: number },
  ) => Promise<ServerE2eHttpResponse>
  setPolicyStatus: (
    clientType: IWalnutAdminClientType,
    status: boolean,
    options?: { reason?: string; expectedVersion?: number },
  ) => Promise<ServerE2eHttpResponse>
  resetPolicy: (clientType: IWalnutAdminClientType) => Promise<void>
  restorePolicies: () => Promise<void>
}

export function createScenarioPolicyManager(ctx: {
  pg: Client
  baseline: ScenarioBaseline
  getRootClient: () => ServerE2eApiClient
}): ScenarioPolicyManager {
  const { pg, baseline } = ctx

  const readPolicy = async (clientType: IWalnutAdminClientType): Promise<ScenarioPolicyView> => {
    const response = await ctx.getRootClient().root('GET', `/system/auth/policy/${clientType}`)
    return dataOf<ScenarioPolicyView>(response, `read policy ${clientType}`)
  }

  const patchPolicy = async (
    clientType: IWalnutAdminClientType,
    patch: Record<string, unknown>,
    patchOptions: { reason?: string; expectedVersion?: number } = {},
  ): Promise<ServerE2eHttpResponse> => {
    const current = await readPolicy(clientType)
    return ctx.getRootClient().root('PATCH', `/system/auth/policy/${clientType}`, {
      ...patch,
      expectedVersion: patchOptions.expectedVersion ?? current.version,
      reason: patchOptions.reason ?? `server-e2e scenario patch ${clientType}`,
    })
  }

  const setPolicyStatus = async (
    clientType: IWalnutAdminClientType,
    status: boolean,
    statusOptions: { reason?: string; expectedVersion?: number } = {},
  ): Promise<ServerE2eHttpResponse> => {
    const current = await readPolicy(clientType)
    return ctx.getRootClient().root('PATCH', `/system/auth/policy/${clientType}/status`, {
      status,
      expectedVersion: statusOptions.expectedVersion ?? current.version,
      reason: statusOptions.reason ?? `server-e2e scenario status ${clientType}`,
    })
  }

  const resetPolicy = async (clientType: IWalnutAdminClientType): Promise<void> => {
    const key = buildPolicyKey(clientType)
    const base = baseline.policies[key]
    if (base === undefined) {
      return
    }
    // 已是基线行（列值全等）时跳过 API 写，afterEach 的恢复不产生无谓审计/版本噪声
    const rawRows = await pg.query<{
      allow_concurrent: boolean | null
      share_token: boolean | null
      max_sessions: number | null
      on_new_login: string | null
      replace_scope: string | null
      absolute_ttl_seconds: number | null
      require_device: boolean | null
      require_sign: boolean | null
      require_cap: boolean | null
      require_mfa: boolean | null
      status: boolean
    }>(
      `SELECT allow_concurrent, share_token, max_sessions, on_new_login, replace_scope,
            absolute_ttl_seconds, require_device, require_sign, require_cap, require_mfa, status
       FROM auth_client_policy
      WHERE client_type = $1`,
      [clientType],
    )
    const raw = rawRows.rows[0]
    if (
      raw !== undefined &&
      raw.allow_concurrent === base.allowConcurrent &&
      raw.share_token === base.shareToken &&
      raw.max_sessions === base.maxSessions &&
      raw.on_new_login === base.onNewLogin &&
      raw.replace_scope === base.replaceScope &&
      raw.absolute_ttl_seconds === base.absoluteTtlSeconds &&
      raw.require_device === base.requireDevice &&
      raw.require_sign === base.requireSign &&
      raw.require_cap === base.requireCap &&
      raw.require_mfa === base.requireMfa &&
      raw.status === base.status
    ) {
      return
    }
    const current = await readPolicy(clientType)
    const patch = {
      allowConcurrent: base.allowConcurrent,
      shareToken: base.shareToken,
      maxSessions: base.maxSessions,
      onNewLogin: base.onNewLogin,
      replaceScope: base.replaceScope,
      absoluteTtlSeconds: base.absoluteTtlSeconds,
      requireDevice: base.requireDevice,
      requireSign: base.requireSign,
      requireCap: base.requireCap,
      requireMfa: base.requireMfa,
    }
    const updatedResponse = await patchPolicy(clientType, patch, {
      expectedVersion: current.version,
      reason: `restore policy baseline ${clientType}`,
    })
    if (codeOf(updatedResponse) !== 20000) {
      throw new Error(`[auth-scenario] restore policy ${key} 失败：code=${codeOf(updatedResponse)}`)
    }
    const updated = dataOf<ScenarioPolicyView>(updatedResponse, `restore policy ${key}`)
    if (updated.status !== base.status) {
      const statusResponse = await setPolicyStatus(clientType, base.status, {
        expectedVersion: updated.version,
        reason: `restore policy status ${clientType}`,
      })
      if (codeOf(statusResponse) !== 20000) {
        throw new Error(
          `[auth-scenario] restore policy status ${key} 失败：code=${codeOf(statusResponse)}`,
        )
      }
    }
  }

  const restorePolicies = async (): Promise<void> => {
    for (const base of Object.values(baseline.policies)) {
      await resetPolicy(base.clientType)
    }
  }

  return { readPolicy, patchPolicy, setPolicyStatus, resetPolicy, restorePolicies }
}
