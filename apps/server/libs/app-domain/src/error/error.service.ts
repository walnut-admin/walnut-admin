import type { IWalnutAdminConstAppEnv } from '@walnut-server/const/app/env'
import type { IWalnutAdminErrorReporter } from '@walnut-server/exceptions'
import type { AppErrorEntity } from './entity/error.entity'
import { InjectQueue } from '@nestjs/bull'
import { Injectable, Logger } from '@nestjs/common'
import { isProd, isStage, WalnutAdminConstAppEnv } from '@walnut-server/const/app/env'
import { IWalnutAdminConstAppHTTPMethods } from '@walnut-server/const/app/methods'
import { WalnutAdminConstAppProcess } from '@walnut-server/const/app/process'

import type { Queue } from 'bull'
import { WalnutAdminConstAppQueue } from '@walnut-server/const/app/queue'
import { maskRequestSensitiveFields, scrubSensitiveLogText } from '@walnut-server/utils/mask'
import { IWalnutAdminConstAppResponseCode, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { SharedMaskService } from '../shared/mask/mask.service'
import { AppErrorBasicRepository } from './error.basic.repository'
import { AppErrorDTOSafe } from './error.dto'

/**
 * F-30：运行环境走 const 叶子判定（`@walnut-server/const/app/env`），不再直读 `process.env.NODE_ENV`
 * —— 直读绕过了 const 的单一入口，NODE_ENV 一旦不是三值之一（test / 未设置）就会写进
 * `app_error.env`，而库侧 CHECK 只认 development / stage / production，INSERT 必撞约束。
 * 归一规则与 `isDev` 同义：非 prod / 非 stage 一律 development。
 */
function resolveErrorEnv(): IWalnutAdminConstAppEnv {
  if (isProd) {
    return WalnutAdminConstAppEnv.PROD
  }
  if (isStage) {
    return WalnutAdminConstAppEnv.STAGE
  }
  return WalnutAdminConstAppEnv.DEV
}

@Injectable()
export class AppErrorService implements IWalnutAdminErrorReporter {
  constructor(
    private readonly appErrorBasicRepo: AppErrorBasicRepository,

    @InjectQueue(WalnutAdminConstAppQueue.ERROR) private readonly errorQueue: Queue,

    private readonly maskService: SharedMaskService,
  ) {}

  private readonly logger = new Logger(AppErrorService.name)

  // custom response code white list
  private readonly whiteListResponseCode: IWalnutAdminConstAppResponseCode[] = [
    WalnutAdminConstAppResponseCode.BAD_REQUEST,
    WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR,
    WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR_DATABASE,
  ]

  private readonly whiteListPath = ['/', 'app/error']

  async addErrorQueue(
    req: IWalnutAdminExpressRequest,
    resData: IWalnutAdminResponseBase,
    statusCode: number,
    error: Error,
  ) {
    // filter white list response code
    if (!this.whiteListResponseCode.includes(resData.code!)) {
      this.logger.log(`WhiteListCode recived: ${resData.code}`)
      return
    }

    if (this.whiteListPath.includes(req.path)) {
      this.logger.log(`WhiteListPath recived: ${req.path}`)
      return
    }

    const payload: Partial<AppErrorDTOSafe> = {
      // message / stack 可能带 PG 唯一键 detail（(jti)=(...)），入库前清洗
      message: scrubSensitiveLogText(error.message),
      stack: scrubSensitiveLogText(error.stack ?? ''),
      statusCode,
      // path 不带 query：query 里的 resetToken / code 不能进 app_error
      path: req.path,
      method: req.method as IWalnutAdminConstAppHTTPMethods,
      headers: this.maskService.maskHeaders(req.headers),
      payload: {
        body: JSON.stringify(maskRequestSensitiveFields(req.body ?? {})),
        params: JSON.stringify(maskRequestSensitiveFields(req.params ?? {})),
        query: JSON.stringify(maskRequestSensitiveFields(req.query ?? {})),
      },
      errorType: error.name,
      userId: req?.user?.userId,
      responseCode: resData.code!,
      responseMsg: resData.msg,
      ip: req.realIp,
      env: resolveErrorEnv(),
    }

    await this.errorQueue.add(WalnutAdminConstAppProcess.APP_ERROR, payload, {
      removeOnComplete: true,
      removeOnFail: true,
      attempts: 3,
      priority: 10,
    })

    return true
  }

  async insertToDB(payload: Partial<AppErrorDTOSafe>) {
    // schema（Mongo 元数据基座）与 PG 实体的字段形态差异在此收口：
    // - response_code 列是 varchar(16)（phase2 4.22），AppResponseCode const 是数值型，落列转 text；
    // - userId 松引用 uuid 直传（B1：删去原 processor 里的 ObjectId 包装）。断言只桥接 DTO 侧的 ObjectId/object 宽类型，不改字段集
    await this.appErrorBasicRepo.create({
      ...payload,
      responseCode: payload.responseCode == null ? null : String(payload.responseCode),
    } as Partial<AppErrorEntity>)
  }
}
