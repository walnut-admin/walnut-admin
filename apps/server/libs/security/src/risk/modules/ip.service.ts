import { Injectable } from '@nestjs/common'
import { AppTechRedisService } from '@walnut-server/cache'
import { SharedIpService } from '@walnut-server/ip'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import isNil from 'lodash/isNil.js'
import {
  calcScoreAndLevel,
  SecurityRiskConfigService,
  WalnutAdminConstRiskFactor,
  WalnutAdminConstRiskLevel,
  WalnutAdminConstRiskType,
} from '../risk.config.service'

@Injectable()
export class SecurityRiskIPService {
  constructor(
    private readonly redisService: AppTechRedisService,
    private readonly configService: SecurityRiskConfigService,
    private readonly sharedIpService: SharedIpService,
  ) {}

  private get redis() {
    return this.redisService.getClient()
  }

  /**
   * @description evaluate ip risk
   */
  async evaluateIP(
    ip: string,
  ): Promise<IWalnutAdminRiskEvaluationResult<IWalnutAdminIpBlacklistInfo>> {
    const infoKey = await this.sharedIpService.getTempBlackListRedisKey(ip)
    const cached = (await this.redis.hGetAll(infoKey)) as unknown as IWalnutAdminIpBlacklistInfo

    if (isNil(cached) || Object.keys(cached).length === 0) {
      return {
        type: WalnutAdminConstRiskType.IP,
        score: 0,
        level: WalnutAdminConstRiskLevel.LOW,
        factors: [],
        evaluatedAt: AppDayjs().valueOf(),
        details: undefined,
      }
    }

    let score = 0
    const factors: string[] = []

    if (cached.permanent) {
      score = this.configService.getWeight(WalnutAdminConstRiskFactor.IP_BLACKLIST_PERMANENT)
      factors.push(WalnutAdminConstRiskFactor.IP_BLACKLIST_PERMANENT)
    } else {
      score = this.configService.getWeight(WalnutAdminConstRiskFactor.IP_BLACKLIST_TEMPORARY)
      factors.push(WalnutAdminConstRiskFactor.IP_BLACKLIST_TEMPORARY)
    }

    const { riskLevel } = await this.configService.resolveThresholds()
    const { score: finalScore, level } = calcScoreAndLevel(score, riskLevel)

    return {
      type: WalnutAdminConstRiskType.IP,
      score: finalScore,
      level,
      factors,
      evaluatedAt: AppDayjs().valueOf(),
      details: cached,
    }
  }
}
