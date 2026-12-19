import type { NestExpressApplication } from '@nestjs/platform-express'
import { randomUUID } from 'node:crypto'
import { SysUserIdentitySharedService } from '@walnut-server/identity'

/**
 * 测试夹具：给账号挂一条 verified security email 作为敏感 step-up 可用方式锚点。
 * 没有可用方式时守卫按既有语义抛 40000 noVerifyMethodAvailable；给只验证业务逻辑的
 * 既有 spec 一个锚点，测试客户端的 enableSensitiveAutoStepUp 才能拿到 challenge → ticket → 重放。
 * 不要用于正在测试验证因子管理的账号（会改变可用方式集合 / 解绑兜底）。
 */
export async function seedSensitiveEmailAnchor(
  app: NestExpressApplication,
  userId: string,
  tag = 'sens-anchor',
): Promise<string> {
  const identityShared = app.get(SysUserIdentitySharedService)
  const email = `${tag}-${randomUUID().slice(0, 8)}@walnut.local`
  await identityShared.createIdentity(userId, 'emailAddress', 'security', email)
  await identityShared.verifyIdentity(userId, 'emailAddress', 'security')
  return email
}
