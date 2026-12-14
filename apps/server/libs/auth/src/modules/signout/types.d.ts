import type { IWalnutAdminConstRevokeRTType } from '@walnut-server/const/app/setting'
import type { IWalnutAdminClientType } from '@walnut/contract'

declare global {
  interface IWalnutAdminUserLogoutPayload {
    trigger: 'user-logout'
    deviceId: string
    sid: string
    ip: string
    /** P1-5：同设备可并存多端会话，登出只撤当前端 */
    clientType?: IWalnutAdminClientType
  }

  interface IWalnutAdminUserKickOtherPayload {
    trigger: 'user-kick-other'
    deviceId: string
    fingerprint: string
    isOnline: boolean
  }

  interface IWalnutAdminAdminKickPayload {
    trigger: 'admin-kick'
    deviceId: string
    fingerprint: string
    revokeReason?: IWalnutAdminConstRevokeRTType
    isOnline: boolean
    /** 操作者（发起踢人的管理员）userId，写入 ADMIN_KICK 审计的 actorId */
    actorId?: string
  }

  interface IWalnutAdminSecurityPolicyPayload {
    trigger: 'security-policy'
    revokeReason: IWalnutAdminConstRevokeRTType
  }

  type IWalnutAdminSignoutPayload =
    | IWalnutAdminUserLogoutPayload
    | IWalnutAdminUserKickOtherPayload
    | IWalnutAdminAdminKickPayload
    | IWalnutAdminSecurityPolicyPayload
}

export {}
