import { Module } from '@nestjs/common'
import { TypeOrmModule } from '@nestjs/typeorm'
import { WalnutPGConnectionName } from '@walnut-server/db'

import { SysUserWechatEntity } from './entity/user-wechat.entity'
import { SysUserWechatRepoModule } from './repo/user_wechat.repo.module'

/**
 * 小程序微信绑定模块。
 * 实体注册走 `TypeOrmModule.forFeature(..., WalnutPGConnectionName)`（autoLoadEntities 通道），
 * 不另建 pg.module。controller 不在这里（微信 HTTP 面在 auth 域）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([SysUserWechatEntity], WalnutPGConnectionName),
    SysUserWechatRepoModule,
  ],
  controllers: [],
  providers: [],
  exports: [SysUserWechatRepoModule],
})
export class SysUserWechatModule {}
