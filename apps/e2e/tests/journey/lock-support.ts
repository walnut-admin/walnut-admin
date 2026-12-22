/**
 * 锁屏闭环 journey 的共享 fixture（J1–J4）。
 *
 * 为什么不复用 admin 账号：锁屏用例会改 `lockMode` / 设密码 / 连续失败进 30s 退避，
 * 这些状态会污染同一轮后续用例。这里为每条用例建一个**一次性账号**（admin 角色，
 * 有 `/me` 与用户管理面的权限），并真实绑定 TOTP（之后 UI / 协议登录都要过 MFA）。
 *
 * 每台设备都走真实登记（`openDevice` / `loginAs`）并交给清理 fixture；用户行由用例
 * 的 finally 硬删（`sys_user_lock` / `user_device` / identity 全 CASCADE）。
 */
import type { Browser } from '@playwright/test'
import type { LoginableUser } from '../../lib/account-fixtures.ts'
import type { DeviceSession } from '../../lib/device-fixtures.ts'
import type { ClientType } from '../../lib/protocol/contract.ts'
import { createLoginableUser, loginAs } from '../../lib/account-fixtures.ts'
import {
  openDevice,
  resolveDeviceId,
  trackDevice,
  uniqueLocalIp,
} from '../../lib/device-fixtures.ts'
import { findRoleIdByName, withPg } from '../../lib/pg.ts'
import { WalnutProtocolClient } from '../../lib/protocol/client.ts'
import { LockModeConst, Role, SystemEndpointRoutes } from '../../lib/protocol/contract.ts'
import { loginViaUI } from '../../lib/ui.ts'

/** seed 里的非 root 管理角色：有 `/me` 与用户管理权限，MFA guard 走正常路径 */
const LOCK_TEST_ROLE = Role.ADMIN

export interface LockTestUser {
  user: LoginableUser
  totpSecret: string
  /** 建号时用于绑 TOTP 的协议设备（已登录；也作为 J4 的「设备 A」） */
  client: WalnutProtocolClient
}

/** root 建号 → 真实 OPAQUE 登录 → 绑 TOTP（绑完 mfa_setup=true，设备级已验证） */
export async function createLockTestUser(
  root: WalnutProtocolClient,
  prefix: string,
): Promise<LockTestUser> {
  const roleId = await withPg((pg) => findRoleIdByName(pg, LOCK_TEST_ROLE))
  const user = await createLoginableUser(root, { userNamePrefix: prefix, roleId })
  const client = await loginAs(user)
  const totpSecret = await client.bindTotp()

  return { user, totpSecret, client }
}

/** 打开一台全新设备并完成 UI 登录（CAP + MFA），返回已登录会话 */
export async function openLoggedInDevice(
  browser: Browser,
  user: LoginableUser,
  totpSecret: string,
): Promise<DeviceSession> {
  const session = await openDevice(browser, '/auth')
  await loginViaUI(session.page, {
    userName: user.userName,
    password: user.password,
    totpSecret,
  })
  session.deviceId = await resolveDeviceId(session.page)
  trackDevice(session.deviceId)
  return session
}

/**
 * 写锁屏偏好（协议侧）。`lockPwdHash` 非空时用服务端 RSA 公钥包成请求信封（明文 40011）。
 * Round7 起端点挂 account_critical 敏感守卫：`rootWithStepUp` 完成 40119 → verify（TOTP）
 * → 一次性 X-Sign-Ticket 重放；不改服务端校验、不写 Redis 授权键。
 */
export async function setLockPreference(
  client: WalnutProtocolClient,
  payload: Record<string, unknown>,
): Promise<void> {
  const pwd = payload.lockPwdHash
  const body =
    typeof pwd === 'string' && pwd !== ''
      ? { ...payload, lockPwdHash: await client.encryptRequestField(pwd) }
      : payload

  await client.rootWithStepUp('PATCH', SystemEndpointRoutes.USER_LOCK_PREFERENCE, body)
}

/** security 模式的最小偏好 payload（跨设备开关由调用方覆盖） */
export function securityLockPreference(
  lockPwdHash: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    lockMode: LockModeConst.SECURITY,
    lockIdleSec: 300,
    lockSecuritySec: 60,
    lockCrossDevice: false,
    lockPwdHash,
    ...overrides,
  }
}

/** 触发当前协议设备的锁屏（`PATCH /system/user/lock`） */
export async function lockDevice(client: WalnutProtocolClient, routeName = 'Me'): Promise<void> {
  await client.root('PATCH', SystemEndpointRoutes.USER_LOCK, {
    lockRoute: {
      name: routeName,
      query: {},
      params: {},
    },
  })
}

/** 用锁屏密码解除当前协议设备的锁（R4：先换成请求信封，明文会被 40011 拒绝） */
export async function unlockDevice(
  client: WalnutProtocolClient,
  lockPwdHash: string,
): Promise<void> {
  await client.root('PATCH', SystemEndpointRoutes.USER_LOCK_UNLOCK, {
    lockPwdHash: await client.encryptRequestField(lockPwdHash),
  })
}

/** 新设备 + 真实登录 + 设备级 TOTP 验证（J4 的第二台 / 第三台设备） */
export async function loginVerifiedDevice(
  user: LoginableUser,
  totpSecret: string,
  options: { clientType?: (typeof ClientType)[keyof typeof ClientType] } = {},
): Promise<WalnutProtocolClient> {
  let client: WalnutProtocolClient

  if (options.clientType === undefined) {
    client = await loginAs(user)
  } else {
    // admin-web 默认 onNewLogin=replace/same_client：同账号第二台 admin-web 设备会撤销旧会话。
    // 需要「多台设备并存」的用例显式用 admin-desktop（同 realm / 同守卫，仅端类型不同）。
    client = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
    await client.bootstrap()
    trackDevice(client.deviceId)
    await client.login(user.userName, user.password, { clientType: options.clientType })
  }

  await client.verifyTotpForDevice(totpSecret)

  // v3-only：对齐真实 admin-desktop —— MFA 后立刻登记 sk1（真实客户端走 prepareAdminSessionKeyAfterAuth）。
  // 协议客户端懒登记；若等「用户已锁屏」后才发首个请求，status 预检被 LockGuard 40118 拒 → 回退
  // v3-pre → 已认证非 pending 请求 40126（J1 otherDevice）。
  const sessionKeyRegistered = await client.ensureSessionKeyRegistered()
  if (!sessionKeyRegistered) {
    throw new Error(
      '[e2e/journey] loginVerifiedDevice：MFA 后登记会话 sk1 失败（无法以 v3 会话签名，后续请求会 40126）',
    )
  }
  return client
}
