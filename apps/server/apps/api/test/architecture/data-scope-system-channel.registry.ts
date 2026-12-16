/**
 * 数据权限「系统通道」豁免登记。
 * 判据（`data-scope-system-channel.drift.spec.ts`）：`apps/api/src/**` 与 `libs/**` 下任何文件出现下列用法，必须在本表登记 owner + reason：
 * `withWalnutSystemManager(`（repo 级系统通道：绕过 ALS 描述符 / RLS 天花板）；
 * `WalnutAdminDecoratorDataScopeSystemChannel()`（handler 级系统通道标记）；
 * `withWalnutRlsTransaction(` + `WALNUT_DATA_SCOPE_RLS_SYSTEM_SETTINGS`（guard / 登录前置阶段自管 RLS system 事务，绕过请求事务的 actor 天花板）；
 * `runAsSystem(`（ALS 系统通道标记；仅测试/定义处出现时不需要登记）。
 * 约束（A4 验收口径）：系统通道只允许用于**登录前置**与**系统任务**；管理面「按 id 操作用户」的端点必须走 `DataScopeService.assertUserInScope`（应用层收口），不得以系统通道绕过部门天花板。新增登记必须写清「为什么这里没有登录上下文 / 为什么必须读全量」，管理面业务写路径一律不接受。
 */
export interface IDataScopeSystemChannelExemption {
  /** 相对 `apps/server/` 的路径（正斜杠） */
  file: string
  /** 用法形态 */
  kind: 'with-walnut-system-manager' | 'with-walnut-rls-transaction' | 'run-as-system' | 'decorator'
  /** 资源所有者（模块 / 责任方） */
  owner: string
  /** 为什么必须绕过数据权限（登录前置 / 系统任务 / 全局组织数据） */
  reason: string
}

export const DATA_SCOPE_SYSTEM_CHANNEL_EXEMPTIONS: IDataScopeSystemChannelExemption[] = [
  {
    file: 'libs/identity/src/user/repo/user.repo.service.ts',
    kind: 'with-walnut-system-manager',
    owner: 'identity/user',
    reason:
      '登录前置：按 userName / userId 查用户发生在登录与会话上下文之外（尚无 ALS 描述符），且 JWT 校验需要读账号状态',
  },
  {
    file: 'libs/identity/src/user_device/repo/user_device.repo.service.ts',
    kind: 'with-walnut-system-manager',
    owner: 'identity/user_device',
    reason:
      '设备→用户反查是安全面系统任务（设备踢人 / 封禁要按 deviceId 找全部受影响用户），设备侧没有行级 owner 语义',
  },
  {
    file: 'libs/app-domain/src/monitor/user/repo/user.repo.service.ts',
    kind: 'with-walnut-system-manager',
    owner: 'app-domain/monitor',
    reason:
      '在线心跳写在线表发生在匿名/未登录请求（JwtOptional），此时不存在 ALS 描述符；监控行不是业务数据',
  },
  {
    file: 'libs/system/src/deleted/repo/deleted.repo.pg.service.ts',
    kind: 'with-walnut-system-manager',
    owner: 'system/deleted',
    reason:
      '回收站恢复是跨用户系统任务（管理员恢复被删快照），恢复对象可能属于已删用户，无法以操作者描述符过滤',
  },
  {
    file: 'libs/system/src/dept/dept.basic.repository.ts',
    kind: 'with-walnut-system-manager',
    owner: 'system/dept',
    reason: '部门树是全局组织数据（数据权限的解析输入），递归子树查询不能按操作者行级过滤',
  },
  {
    file: 'libs/system/src/employee/employee.basic.repository.ts',
    kind: 'with-walnut-system-manager',
    owner: 'system/employee',
    reason:
      '职工组织数据是数据权限的行级归属输入（创建者部门回填 / 绑定用户），读取发生在判定前，不能反过来受判定影响',
  },
  {
    file: 'libs/system/src/post/post.basic.repository.ts',
    kind: 'with-walnut-system-manager',
    owner: 'system/post',
    reason: '岗位是全局组织数据（平表），不参与行级过滤',
  },
  {
    file: 'apps/api/src/modules/app/monitor/user/user.controller.ts',
    kind: 'decorator',
    owner: 'app-domain/monitor',
    reason: '在线心跳（JwtOptional）允许匿名上报，请求可能没有登录用户',
  },
  {
    file: 'libs/auth/src/modules/google/google.service.ts',
    kind: 'with-walnut-rls-transaction',
    owner: 'auth/google',
    reason:
      'Google 登录链（loginWithGoogle / validateGoogle）由 auth 服务自有显式 system RLS 事务完成账号解析/建号/绑定与令牌签发；strategy guard 阶段只验签不落库，不在请求事务拦截器内（无 ALS 描述符）',
  },
  {
    file: 'libs/auth/src/modules/oauth/gitee/gitee.service.ts',
    kind: 'with-walnut-rls-transaction',
    owner: 'auth/oauth/gitee',
    reason:
      'Gitee 登录链（loginWithOAuth / validateIdentity）由 auth 服务自有显式 system RLS 事务完成解析/建号/绑定/签发；strategy guard 阶段只解析外部 profile，不在请求事务拦截器内（无 ALS 描述符）',
  },
  {
    file: 'libs/auth/src/modules/oauth/github/github.service.ts',
    kind: 'with-walnut-rls-transaction',
    owner: 'auth/oauth/github',
    reason:
      'GitHub 登录链（loginWithOAuth / validateIdentity）由 auth 服务自有显式 system RLS 事务完成解析/建号/绑定/签发；strategy guard 阶段只解析外部 profile，不在请求事务拦截器内（无 ALS 描述符）',
  },
  {
    file: 'libs/auth/src/modules/otp/otp.service.ts',
    kind: 'with-walnut-rls-transaction',
    owner: 'auth/otp',
    reason:
      'OTP 登录前置：passport strategy（guard 阶段）早于请求事务，按 identifier 查/建用户必须走独立 system RLS 事务',
  },
  {
    file: 'apps/api/src/modules/auth/modules/google/google.controller.ts',
    kind: 'decorator',
    owner: 'auth/google',
    reason: 'Google 登录回调是未登录前置（JwtFree），写入账号/审计发生在登录入参之后',
  },
  {
    file: 'apps/api/src/modules/auth/modules/oauth/gitee/gitee.controller.ts',
    kind: 'decorator',
    owner: 'auth/oauth/gitee',
    reason: 'OAuth 回调是未登录前置（JwtFree），按 provider 身份查/建用户',
  },
  {
    file: 'apps/api/src/modules/auth/modules/oauth/github/github.controller.ts',
    kind: 'decorator',
    owner: 'auth/oauth/github',
    reason: 'OAuth 回调是未登录前置（JwtFree），按 provider 身份查/建用户',
  },
  {
    file: 'apps/api/src/modules/auth/modules/opaque/user/opaque.user.controller.ts',
    kind: 'decorator',
    owner: 'auth/opaque/user',
    reason: 'OPAQUE 登录 / 注册 start 在认证前执行（JwtFree），需要读账号与身份记录',
  },
  {
    file: 'apps/api/src/modules/auth/modules/otp/otp.controller.ts',
    kind: 'decorator',
    owner: 'auth/otp',
    reason: 'OTP 发送 / 验证是未登录前置（JwtFree），按 identifier 查/建用户',
  },
  {
    file: 'apps/api/src/modules/auth/modules/app/app-password.controller.ts',
    kind: 'decorator',
    owner: 'auth/app-password',
    reason:
      'app 账号密码登录在 guard 阶段（passport strategy）读账号 / 身份行，早于请求事务；handler 级系统通道只服务登录入口（set/change/reauth 仍走请求上下文）',
  },
  {
    file: 'apps/api/src/modules/auth/modules/refresh/refresh.controller.ts',
    kind: 'decorator',
    owner: 'auth/refresh',
    reason: 'RT 刷新凭 RT 认人（JwtFree），在 AT 失效 / 无 ALS 描述符时读写会话行',
  },
  {
    file: 'apps/api/src/modules/auth/modules/wechat/wechat.controller.ts',
    kind: 'decorator',
    owner: 'auth/wechat',
    reason:
      '微信登录 / 手机号首登是未登录前置（JwtFree）且按手机号查/建 app 用户 —— 与 OTP 登录同一条系统通道；绑定类端点保持已登录上下文，仅沿用同一 controller 的声明',
  },
]
