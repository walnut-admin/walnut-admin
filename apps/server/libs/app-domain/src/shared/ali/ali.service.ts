import * as $OpenApi from '@alicloud/openapi-client'
import Sts20150401Module, * as $Sts20150401 from '@alicloud/sts20150401'
import { Inject, Injectable, Optional } from '@nestjs/common'

import type { IWalnutAdminAuthorizationProvider } from '@walnut-server/guards'
import { ConfigService } from '@nestjs/config'
import { WALNUT_ADMIN_AUTHORIZATION_PROVIDER } from '@walnut-server/guards'
import { cjsDefault } from '@walnut-server/utils/cjs-interop'
import { buildAliOSSStsPolicy, resolveAliOSSObjectKeyPrefix } from './ali.policy'

/**
 * 同一个 CJS 默认导出互操作问题：Node ESM 拿到的是 module.exports，类在 `.default` 上；
 * Vite/Vitest/SWC 会先解一层 —— 用共享的 `cjsDefault` 收敛（见 libs/utils/src/cjs-interop.ts）。
 */
const Sts20150401 = cjsDefault<typeof Sts20150401Module>(Sts20150401Module)

async function generateSTSToken(
  accessKeyId: string,
  accessKeySecret: string,
  endpoint: string,
  roleArn: string,
  roleSessionName: string,
  policy?: string,
) {
  const config = new $OpenApi.Config({
    accessKeyId,
    accessKeySecret,
    endpoint,
  })

  const client = new Sts20150401(config)

  const assumeRole = new $Sts20150401.AssumeRoleRequest({
    roleArn,
    roleSessionName,
    policy,
  })

  const res = await client.assumeRole(assumeRole)

  return res
}

@Injectable()
export class SharedAliService {
  constructor(
    private readonly configService: ConfigService,
    /**
     * 角色显式属性来源（`readOnlyOnly`）：MFA/permission guard 同源 provider。
     * 缺失 / 读取失败按只读处理（fail-closed：只给只读动作）。
     */
    @Optional()
    @Inject(WALNUT_ADMIN_AUTHORIZATION_PROVIDER)
    private readonly authorizationProvider?: IWalnutAdminAuthorizationProvider,
  ) {}

  async getSTSToken(user: IWalnutAdminAccessTokenPayload) {
    const { id, secret, region, bucket, endPoint, roleArn, roleSessionName } =
      this.configService.get<{
        region: string
        bucket: string
        id: string
        secret: string
        endPoint: string
        roleArn: string
        roleSessionName: string
      }>('vendor.ali.OSS')!

    /*
     * F-12：**所有用户都必须带 policy**。动作集由显式角色属性决定（只读角色只给只读动作，
     * 其余加上传动作）；所有用户一律收窄到本人前缀 `u/<userId>/`（对象资源 + ListObjects
     * 的 oss:Prefix 条件），不再有 bucket 级自动权限。读不到角色属性时按只读 fail-closed。
     * 同一份 AT 的 userId 也决定用户身份，因此不存在「换个参数越到别人前缀」的入口。
     */
    let readOnly = true
    if (this.authorizationProvider !== undefined) {
      try {
        const snapshot = await this.authorizationProvider.getRoles(user.userId, user.ct)
        readOnly = snapshot.readOnlyOnly
      } catch {
        // 读取失败：保留 fail-closed 的只读动作集
        readOnly = true
      }
    }

    const policy = buildAliOSSStsPolicy({
      readOnly,
      bucket,
      objectKeyPrefix: resolveAliOSSObjectKeyPrefix(user),
    })

    const res = await generateSTSToken(id, secret, endPoint, roleArn, roleSessionName, policy)

    return {
      accessKeyId: res.body?.credentials?.accessKeyId,
      accessKeySecret: res.body?.credentials?.accessKeySecret,
      stsToken: res.body?.credentials?.securityToken,
      region,
      bucket,
    }
  }
}
