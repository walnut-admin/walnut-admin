import { Logger, Module } from '@nestjs/common'
import { APP_GUARD, APP_INTERCEPTOR, DiscoveryModule } from '@nestjs/core'

import { JwtAccessGuard } from '@walnut-server/auth'
import { WalnutConfigModule } from '@walnut-server/config'
import { WalnutModule } from '@walnut-server/db'
import {
  ALSRequestInterceptor,
  AuthContextFinalizeInterceptor,
  WalnutAdminAuthorizationModule,
  WalnutAdminGuardAuthorization,
  WalnutAdminGuardDevice,
  WalnutAdminGuardIP,
  WalnutAdminGuardLock,
  WalnutAdminGuardMFA,
  WalnutAdminGuardRealm,
  WalnutAdminGuardRisk,
  WalnutAdminGuardSecurity,
  WalnutAdminGuardSign,
  WalnutAdminGuardThrottler,
  WalnutAdminInterceptorResponseSign,
  WalnutAdminInterceptorResponseSuccess,
} from '@walnut-server/guards'
// CAP guard 的**类**只能从子路径取：barrel 只导出装饰器面，目的是把 cap.service（new Cap()
// 的求值期副作用）挡在 worker 的 import 闭包之外。顺序与注册位置一字未动（拍板）。
import { WalnutAdminGuardCap } from '@walnut-server/guards/guards/cap.guard'

// F-33（ARCH-07）：组合根的**跨目录** import 一律走 `@/*`（= apps/api/src/*），与 socket.module.ts 同款 —— 相对路径在这里看不出「这个符号属于哪一层」，目录调整时集体断链。
// 同目录的 `./app.controller` / `./app.service` / `./schedule.composition` 仍用相对路径
// （code-style.md「相对路径只在同一模块内部使用」）。worker / cli 的跨 app 相对路径是 ADR 认可的（它们直接复用具名文件，不经别名解析）。
import { AppI18nModule } from '@/i18n/i18n.module'
import { AppMiddlewareModule } from '@/middleware/middleware.module'
import { AppAppModule } from '@/modules/app/app.module'
import { AuthModule } from '@/modules/auth/auth.module'
import { SecurityModule } from '@/modules/security/security.module'
import { SharedModule } from '@/modules/shared/shared.module'
import { SysDeviceKickModule } from '@/modules/system/device/shared/device.kick.module'
import { SystemModule } from '@/modules/system/system.module'
import { AppBootstrapTaskModule } from '@/modules/techniques/task/bootstrap-task.module'
import { AppTechModule } from '@/modules/techniques/tech.module'
import { SocketModule } from '@/socket/socket.module'
import { AppController } from './app.controller'
import { AppService } from './app.service'
import { AppScheduleModule, isWorkerStandalone } from './schedule.composition'

@Module({
  imports: [
    // Middleware
    AppMiddlewareModule,

    // Config
    WalnutConfigModule,

    // ALS（请求上下文 + logger 上下文，@Global）不在这里单装：两套 ALS 已合一到
    // `AppALSRequestModule`，随下面的 SharedModule 进图 —— 同一个模块只该有一个家。

    // I18n
    AppI18nModule,

    // Database
    WalnutModule,

    // 授权端口绑定：permission / role guard 与 app-domain key guard 只认端口。
    // 无 controller，不改变路由装配顺序。
    WalnutAdminAuthorizationModule,

    // Cron 归属：默认在此注册 ScheduleModule；WORKER_STANDALONE=true 时让位给独立 worker
    AppScheduleModule,

    AppTechModule,

    SocketModule,

    AuthModule,

    SecurityModule,

    // 拍板-4：封禁 = 踢下线的端口绑定（@Global；消费方是 libs/system 的 SysDeviceService）。
    // 放在 SystemModule 之前，与 SocketModule 同款：绑定先于消费方注册。
    SysDeviceKickModule,

    AppAppModule,

    SystemModule,

    SharedModule,

    // bootstrap 任务归属（W2-A）：默认归 api；WORKER_STANDALONE=true 时归 worker
    // （apps/worker/src/worker.module.ts 恒加载），与 AppScheduleModule 的 cron
    // 条件注册同一判据。放在 imports 末尾是为了不改变既有模块/路由注册顺序（openapi.json 的 paths 顺序依赖 RouterExplorer 的模块遍历顺序）。
    ...(isWorkerStandalone() ? [] : [AppBootstrapTaskModule]),

    // OpenAPI 组装点要按 guard 元数据批量注入 bearer 声明，用 DiscoveryService 遍历控制器
    // （common/swagger/swagger.document.ts）。该模块只提供 DiscoveryService / MetadataScanner，
    // 不注册任何 controller —— 放在 imports 末尾同样不改变既有路由注册顺序。
    DiscoveryModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    Logger,

    // order: top to bottom, different when used in controller decorator which is bottom to top
    // some endpoint has device/capToken free decorator, so cannot remove to middleware
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardIP,
    },
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardSecurity,
    },
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardDevice,
    },

    // risk guard (pre-auth)
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardRisk,
    },
    // cap guard (pre-auth)
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardCap,
    },

    // jwt guard
    {
      provide: APP_GUARD,
      useClass: JwtAccessGuard,
    },
    // realm guard（K1 observe）：必须紧跟 JWT 之后、post-auth Risk/CAP 之前。
    // K1 任何分支都放行，只写 would_deny/observe 指标；删除本注册即完全回滚。
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardRealm,
    },
    // risk guard (post-auth)
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardRisk,
    },
    // cap guard (post-auth)
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardCap,
    },

    // mfa guard
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardMFA,
    },

    // sign guard, must be after jwt guard cause sign is different after user logged in
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardSign,
    },

    // lock guard need to execute after jwt access guard
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardLock,
    },

    // throttler：K5 从 tech.module.ts 迁回组合根，作为「准入链最后一个」；
    // 资源授权必须排在它之后（未授权请求同样消耗配额，40105/40106 不抢 429）。
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardThrottler,
    },
    // authorization：@HasPermission / @HasRole 的唯一全局执行点（K5）。
    // 严格在 Throttler 之后；方法级 AppKeyCurrentGuard 等显式动态授权仍在最内层。
    {
      provide: APP_GUARD,
      useClass: WalnutAdminGuardAuthorization,
    },

    // 高价值响应签名（Round7 task-54）：注册在拦截器列表**最前** → 响应 map 链最后，看到的是
    // success 壳 + @EncryptResponse 字段加密之后的最终 body；发送点 patch res.json 对实际 wire
    // 文本取 hash。白名单 / v2 dual-factor / 成功信封 / 2xx 才签；错误壳与 @FreeResponse 不签。
    {
      provide: APP_INTERCEPTOR,
      useClass: WalnutAdminInterceptorResponseSign,
    },
    // success interceptor
    {
      provide: APP_INTERCEPTOR,
      useClass: WalnutAdminInterceptorResponseSuccess,
    },
    // AuthContext finalize interceptor（K0）：handler 前冻结 + 断言；
    // 必须在 ALS 之前，K0 无 stage 写入者故断言 no-op。
    {
      provide: APP_INTERCEPTOR,
      useClass: AuthContextFinalizeInterceptor,
    },
    // ALS request interceptor
    {
      provide: APP_INTERCEPTOR,
      useClass: ALSRequestInterceptor,
    },
  ],
})
export class AppModule {}
