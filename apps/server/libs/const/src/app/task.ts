// app cron task name
// C0 死物清理：`AUTH_STATE`（AppAuthState）/ `SYS_INIT_DEVICE_ID_LIST`
// （SystemInitDeviceIdListTask）全仓零注册（没有任何 @Cron 消费），已删除；
// 新增任务名时先接上真实调度再登记，别让本表再次长出「声明了但没人跑」的条目。
export const WalnutAdminConstAppCronTaskNames = {
  APP_INIT_SETTINGS: 'AppInitSettingsTask',
  APP_ROTATE_KEY: 'AppRotateKeyTask',
  AUTH_MFA_SETUP: 'AppAuthMfaSetupTask',
  AUTH_DELETE_REFRESH: 'AppAuthDeleteRefreshTask',
  // PG 版过期 refresh token 物理清理（phase2 第 6 节 Q10-b：Nest schedule 交付物）
  AUTH_DELETE_REFRESH_PG_PURGE: 'AppAuthDeleteRefreshPgPurgeTask',
  SYS_INIT_LOCALE_MESSAGES: 'SystemInitLocaleMessageTask',
  SYS_UPDATE_DEVICE_ACTIVE_STATUS: 'SystemUpdateDeviceActiveStatusTask',
  // 90 天设备留存清理（物理删除，独立任务 —— 不挂在被 isDev 门住的 active 状态任务上）
  SYS_DEVICE_RETENTION_PURGE: 'SystemDeviceRetentionPurgeTask',
  // R3-B2 清理任务（dry-run / 锁 / 指标见 libs/cache 的 cleanup-task.runner）
  AUTH_PURGE_ORPHAN_SESSIONS: 'AppAuthPurgeOrphanSessionsTask',
  AUTH_REPORT_LEGACY_RT: 'AppAuthReportLegacyRefreshTokenTask',
  AUTH_PURGE_LOGS: 'AppAuthPurgeAuthLogsTask',
  AUTH_AUDIT_CLIENT_POLICY: 'AppAuthAuditClientPolicyTask',
} as const
