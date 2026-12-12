import { Module } from '@nestjs/common'

/**
 * AuthContext 组织模块（K0）。
 *
 * writer 是**纯函数模块**（见 `auth-context.writer.ts`），不注册 provider：
 * middleware / DeviceGuard / JWT strategy / finalize interceptor 直接 import 函数，
 * 不需要在 `AppMiddlewareModule` 与 `AuthModule` 之间做模块导入，也没有装配顺序问题。
 * 本模块只作为 auth 域的聚合点被 `SysAuthModule` 引用，便于 K1+ 把 admission 相关
 * provider 挂进来；当前**零 provider、零行为**。
 */
@Module({})
export class AuthContextModule {}
