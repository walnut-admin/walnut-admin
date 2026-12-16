import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common'
import type { IWalnutAdminDataScopeDescriptor } from '@walnut-server/db'
import type { IWalnutAdminAuthorizationProvider } from '../../authorization/authorization.port'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { ALSRequestService } from '@walnut-server/als'
import { buildWalnutDataScopeRlsSettings, DataScopeService } from '@walnut-server/system'
import { Observable } from 'rxjs'
import { WALNUT_ADMIN_AUTHORIZATION_PROVIDER } from '../../authorization/authorization.port'
import { getWalnutAdminAuthContextMemo } from '../../context/auth-context.memo'
import { WALNUT_DATA_SCOPE_SYSTEM_CHANNEL_METADATA_KEY } from '../../decorators/dataScope.decorator'

/**
 * 请求级 ALS 上下文（数据权限一期扩展）。时序：全局 guard → 本拦截器 → handler；
 * JWT guard 已挂 request.user，这里解析描述符（Redis 缓存优先）连同 userId 种进 ALS，
 * 基类仓库从 ALS 读 scope 注入行级谓词；注册表只放业务表（登录链不能带 scope）。
 * R2-B5：描述符走 WALNUT_ADMIN_AUTHORIZATION_PROVIDER.getDataScope（AT 权威 realm/ct）；
 * 端口抛错 → undefined → RLS anonymous（fail-closed），不静默 ALL。
 * resolveUserDeptId 仍走 DataScopeService（RLS 的账号部门输入，不是授权决策）。
 */
@Injectable()
export class ALSRequestInterceptor implements NestInterceptor {
  private readonly logger = new Logger(ALSRequestInterceptor.name)

  constructor(
    private readonly asyncContext: ALSRequestService,
    private readonly dataScopeService: DataScopeService,
    private readonly reflector: Reflector,
    @Inject(WALNUT_ADMIN_AUTHORIZATION_PROVIDER)
    private readonly authorizationProvider: IWalnutAdminAuthorizationProvider,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler<any>) {
    const request =
      context.getType() === 'http'
        ? context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()
        : undefined

    // JwtOptional 端点在匿名请求下可能把 req.user 置成 null / false（passport 形态不统一），
    // 只有拿到真实 userId 才解析 —— 否则会以 undefined 去查 sys_user（TypeORM 直接抛错）。
    const userId = request?.user?.userId
    const hasUser = typeof userId === 'string' && userId !== ''

    const authMemo =
      hasUser && request !== undefined
        ? getWalnutAdminAuthContextMemo(request, this.authorizationProvider)
        : null

    const [dataScope, userDeptId]: [
      IWalnutAdminDataScopeDescriptor | undefined,
      string | null | undefined,
    ] = hasUser
      ? await Promise.all([
          // 端口失败 → anonymous（build 设置拿 undefined 时按 anonymous），不静默 ALL。
          // 与 guard 共用请求级 AuthContextMemo（同一请求内 getDataScope 单次计算）。
          (authMemo === null
            ? this.authorizationProvider.getDataScope(
                userId,
                request?.user?.realm,
                request?.user?.ct,
              )
            : authMemo.getDataScope()
          ).catch((error: unknown) => {
            this.logger.warn(
              `authorization provider getDataScope failed for ${userId}; falling back to anonymous`,
              error,
            )
            return undefined
          }),
          this.dataScopeService.resolveUserDeptId(userId),
        ])
      : [undefined, undefined]

    // 数据权限三期：把描述符翻译成事务级 RLS 设置，挂到 request 上供
    // WalnutTxInterceptor 在 startTransaction 后写入（基类自动事务直接读 ALS）。
    // 无描述符的处理器分两类：显式标记的登录链/心跳系统通道 → system（放行）；其余匿名请求 → anonymous（策略拒绝）。已登录请求永远按描述符，标记不降级。
    const systemChannel =
      this.reflector.getAllAndOverride<boolean>(WALNUT_DATA_SCOPE_SYSTEM_CHANNEL_METADATA_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) === true

    // fail-closed：system 通道只对**匿名**请求生效。已登录但描述符缺失（端口抛错 /
    // 返回 undefined）必须落 anonymous —— 否则「登录用户 + 系统通道路由 + provider
    // 故障」会把 RLS 天花板抬到 system（全放行），比匿名更危险。
    const rlsSettings = buildWalnutDataScopeRlsSettings(dataScope, userId, {
      systemChannel: systemChannel && !hasUser,
      userDeptId,
    })

    if (request !== undefined) {
      request.dataScopeRls = rlsSettings
    }

    return new Observable((subscriber) => {
      this.asyncContext.run(() => {
        if (hasUser) {
          this.asyncContext.set('userId', userId)

          if (dataScope !== undefined) {
            this.asyncContext.set('dataScope', dataScope)
          }
        }

        // 基类自动事务从 ALS 直接取同一份设置（含 userDeptId），避免二次推导
        this.asyncContext.set('rlsSettings', rlsSettings)

        next.handle().subscribe(subscriber)
      })
    })
  }
}
