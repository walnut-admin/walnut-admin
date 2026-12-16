import { randomBytes } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { AppTechCacheRsaService, AppTechCacheSignService } from '@walnut-server/cache'
import { WalnutAdminConstCryptoHKDFInfo } from '@walnut-server/const/app/setting'
import isNil from 'lodash/isNil.js'
import { SecuritySignHandShakeRequestDTO } from './sign.dto'

@Injectable()
export class SecuritySignService {
  constructor(
    private readonly cacheSignService: AppTechCacheSignService,
    private readonly cacheRsaService: AppTechCacheRsaService,
  ) {}

  /**
   * @description initial sign
   */
  async initial(deviceId: string, payload: SecuritySignHandShakeRequestDTO) {
    const { rsaPubKey, force } = payload

    // 必须用探测版：首次握手时「缓存里没有公钥」是正常分支，不能抛 40012
    const cached = await this.cacheRsaService.findRsaPubKeyCache(deviceId)
    if (!isNil(cached) && !force) return cached

    await this.cacheRsaService.setRsaPubKeyCache(deviceId, rsaPubKey)
    return true
  }

  /**
   * @description get session key
   */
  async getAesKey(deviceId: string) {
    // 1. should have rsa pubkey in cache
    await this.cacheRsaService.getRsaPubKeyCache(deviceId)

    // HKDF info 属于签名 / 加密不变量（ADR 0045），由代码常量拥有，不再读 app_setting
    const API_SIGN = WalnutAdminConstCryptoHKDFInfo.API_SIGN

    const cached = await this.cacheSignService.getAesKeyCache(deviceId)
    if (!isNil(cached)) {
      return {
        aesKey: cached,
        hkdfInfo: API_SIGN,
      }
    }

    const newAesKey = randomBytes(32).toString('base64url')

    // set into cache
    await this.cacheSignService.setAesKeyCache(deviceId, newAesKey)

    return {
      aesKey: newAesKey,
      hkdfInfo: API_SIGN,
    }
  }
}
