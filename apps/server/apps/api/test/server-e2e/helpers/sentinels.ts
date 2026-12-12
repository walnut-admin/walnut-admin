import type { ServerE2eAuthAdmissionMode } from './const'
import process from 'node:process'
import { resolveServerE2eAuthAdmissionMode } from './const'

/**
 * 专用 run sentinel（防「全 skip 假绿」）。
 *
 * `test:server:e2e:<mode>` 共用同一份 vitest 配置：脚本漏注入模式时，专用 spec 的
 * `describe.skipIf` 会整组跳过、vitest 仍报绿。本文件让脚本的 EXPECT_MODE /
 * EXPECT_SUITE 与实际环境对齐，缺配套开关直接抛错。
 * 用法与口径见 `apps/docs/src/zh-CN/content/backend/testing.md`。
 */

/** 专用脚本注入：本轮期望的准入模式 */
export const SERVER_E2E_EXPECT_MODE_ENV = 'SERVER_E2E_EXPECT_MODE'
/** 专用脚本注入：本轮期望的专用套件（模式相同但 spec 不同的场合） */
export const SERVER_E2E_EXPECT_SUITE_ENV = 'SERVER_E2E_EXPECT_SUITE'
/** admin-mobile 专用 run 的 OTP 开关（必须显式为 1） */
export const SERVER_E2E_ADMIN_MOBILE_OTP_ENV = 'SERVER_E2E_ADMIN_MOBILE_OTP'
/** app-password 专用 run 的开关（必须显式为 1） */
export const SERVER_E2E_APP_PASSWORD_ENV = 'SERVER_E2E_APP_PASSWORD'

export type ServerE2eExpectedSuite = 'admin-mobile' | 'app-password'

const EXPECTED_SUITES: readonly ServerE2eExpectedSuite[] = ['admin-mobile', 'app-password']

/** 每个专用套件必需的配套开关（脚本与 spec 共用同一份判据） */
export const SERVER_E2E_SUITE_FLAGS: Record<
  ServerE2eExpectedSuite,
  { flagName: string; hint: string }
> = {
  'admin-mobile': {
    flagName: SERVER_E2E_ADMIN_MOBILE_OTP_ENV,
    hint: 'OTP 用例依赖专用 run 预热的 settings（进程内 memo），共享 run 不跑',
  },
  'app-password': {
    flagName: SERVER_E2E_APP_PASSWORD_ENV,
    hint: 'app.auth.password 的 settings 进程内 memo 要求专用 run，不能在同一 server 进程中途切换',
  },
}

/** 读本轮期望模式；未注入返回 null，非法值直接抛（不静默降级） */
export function readServerE2eExpectedMode(): ServerE2eAuthAdmissionMode | null {
  const raw = process.env[SERVER_E2E_EXPECT_MODE_ENV]
  if (raw === undefined || raw.trim() === '') {
    return null
  }
  return resolveServerE2eAuthAdmissionMode(raw)
}

/** 读本轮期望专用套件；未注入返回 null，非法值直接抛 */
export function readServerE2eExpectedSuite(): ServerE2eExpectedSuite | null {
  const raw = process.env[SERVER_E2E_EXPECT_SUITE_ENV]
  if (raw === undefined || raw.trim() === '') {
    return null
  }

  const suite = raw.trim()
  if (!EXPECTED_SUITES.includes(suite as ServerE2eExpectedSuite)) {
    throw new Error(
      `[server-e2e] ${SERVER_E2E_EXPECT_SUITE_ENV}="${raw}" 非法：` +
        `只接受 ${EXPECTED_SUITES.join(' / ')}`,
    )
  }
  return suite as ServerE2eExpectedSuite
}

export interface AssertServerE2eExpectedModeOptions {
  /** 本 spec 自己的准入模式 */
  specMode: ServerE2eAuthAdmissionMode
  /** 本轮子进程实际生效的模式（identity.authAdmissionMode） */
  actualMode: ServerE2eAuthAdmissionMode
}

/**
 * 专用 run 模式 sentinel：期望模式 === 本 spec 模式时，实际模式必须一致。
 *
 * 调用点放在 spec 顶层（`describe.skipIf` 之前）；不一致时抛错而不是让整组 skip。
 */
export function assertServerE2eExpectedMode(options: AssertServerE2eExpectedModeOptions): void {
  const expectedMode = readServerE2eExpectedMode()
  if (expectedMode === null || expectedMode !== options.specMode) {
    return
  }
  if (options.actualMode === expectedMode) {
    return
  }

  throw new Error(
    `[server-e2e] 专用 run 期望 AUTH_ADMISSION_MODE=${expectedMode}，` +
      `但本轮 identity.authAdmissionMode=${options.actualMode}。\n` +
      `检查 ${SERVER_E2E_EXPECT_MODE_ENV} 与 SERVER_E2E_AUTH_ADMISSION_MODE 是否成对注入；` +
      '禁止用整组 skip 冒充绿。',
  )
}

export interface AssertServerE2eSuiteFlagOptions {
  suite: ServerE2eExpectedSuite
  /** 配套开关的 env 名（报错用） */
  flagName: string
  /** 配套开关是否已显式为 1 */
  enabled: boolean
  /** 为什么必须显式打开（报错用） */
  hint: string
}

/**
 * 专用套件 sentinel：`SERVER_E2E_EXPECT_SUITE=<suite>` 时配套开关必须已打开。
 *
 * 返回本轮是否正是该专用套件（便于 spec 决定要不要多断言），缺开关时直接抛错。
 */
export function assertServerE2eSuiteFlag(options: AssertServerE2eSuiteFlagOptions): boolean {
  const suite = readServerE2eExpectedSuite()
  const active = suite === options.suite
  if (active && !options.enabled) {
    throw new Error(
      `[server-e2e] 专用 run ${options.suite} 缺少 ${options.flagName}=1：${options.hint}。\n` +
        '缺开关时套件会整组 skip，必须 fail 而不是静默绿。',
    )
  }
  return active
}

/**
 * globalSetup 用的快速版本：EXPECT_SUITE 已注入时，配套开关必须为 1。
 * 在创建 PG/Redis 资源之前 fail，避免「整轮准备完才发现专用用例全 skip」。
 */
export function assertServerE2eSuiteEnv(): ServerE2eExpectedSuite | null {
  const suite = readServerE2eExpectedSuite()
  if (suite === null) {
    return null
  }

  const required = SERVER_E2E_SUITE_FLAGS[suite]
  assertServerE2eSuiteFlag({
    suite,
    flagName: required.flagName,
    enabled: process.env[required.flagName] === '1',
    hint: required.hint,
  })
  return suite
}
