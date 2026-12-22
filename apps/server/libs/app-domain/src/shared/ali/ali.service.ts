import * as $OpenApi from '@alicloud/openapi-client'
import Sts20150401Module, * as $Sts20150401 from '@alicloud/sts20150401'
import { Injectable } from '@nestjs/common'

import { ConfigService } from '@nestjs/config'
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
  constructor(private readonly configService: ConfigService) {}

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
     * F-12：**所有用户都必须带 policy**。以前非 visitor 传 undefined → STS 继承 roleArn（默认 OSS FullAccess 角色）的全部权限，任何登录用户都能读写/删整个 bucket；visitor 虽然带 policy，但 Resource 是 *。现在 visitor 只读、非 visitor 加上传动作，资源一律收窄到本 bucket（构造与三态说明见 ali.policy.ts 头注释）。
     * Round17 应用端开放：对象键前缀按账号域解析（`resolveAliOSSObjectKeyPrefix`）——
     * app realm 一律锁到 `u/<userId>/`（对象资源 + ListObjects 的 oss:Prefix 条件），admin realm
     * 仍传 null：admin 前端对象键是 `${folder}/${fileName}`（folder 是调用方 prop，默认 'example'），
     * 不含 userId 前缀，硬收窄会把现有 admin 上传打坏。app 客户端须把对象键放在 `u/<userId>/` 下。
     * 同一份 AT 的 userId 也决定用户身份，因此不存在「换个参数越到别人前缀」的入口。
     */
    const policy = buildAliOSSStsPolicy({
      currentRoleName: user.currentRoleName,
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
