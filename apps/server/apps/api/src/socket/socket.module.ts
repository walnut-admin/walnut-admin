import { Global, Module } from '@nestjs/common'
import { AuthClientModule } from '@walnut-server/auth'
import { AppMonitorUserHttpModule } from '@/modules/app/monitor/user/user-http.module'
import { SocketReconcileService } from './socket-reconcile.service'
import { SocketGateway } from './socket.gateway'
import { SocketAuthMiddleware } from './socket.middleware'
import { SocketService } from './socket.service'

/**
 * AppMonitorUserModule 的数据面已下沉 `@walnut-server/app-domain`，
 * controller + wire DTO 留在 app 的 `AppMonitorUserHttpModule`。本模块改 import
 * app 的 HTTP 组合根（其 exports 再导出 lib 模块），`/app/monitor/user/*` 的
 * 路由仍然在这里（SocketModule 在根模块中先于 AppAppModule）注册 —— 顺序不变。
 */
@Global()
@Module({
  imports: [AuthClientModule, AppMonitorUserHttpModule],
  // R3-B1：SocketReconcileService 只在 api（有 gateway/namespace）注册；
  // worker 走 SocketCoreModule，不扫描连接。
  providers: [SocketGateway, SocketService, SocketAuthMiddleware, SocketReconcileService],
  exports: [SocketService, SocketAuthMiddleware],
})
export class SocketModule {}
