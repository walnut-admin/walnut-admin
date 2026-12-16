import { Global, Module } from '@nestjs/common'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import { PolicyCenterRuntimeService } from './policy-center-runtime.service'
import { AuthPolicyCenterModule } from './policy-center.module'

/**
 * Policy Center 运行期消费的全局端口绑定。
 *
 * 消费方横跨 identity / system / auth / security / observability（低层 lib 不能反向
 * import auth），因此这里把窄接口 token 以 @Global 暴露；实现是 auth 域的
 * PolicyCenterRuntimeService（内部只做非安全运行期调参的 preview/enforce 决策）。
 * 在 SysAuthModule 导入一次即可；worker 经 AppCoreModule → SysAuthModule 同样可见。
 */
@Global()
@Module({
  imports: [AuthPolicyCenterModule],
  providers: [
    PolicyCenterRuntimeService,
    {
      provide: WALNUT_ADMIN_POLICY_RUNTIME,
      useExisting: PolicyCenterRuntimeService,
    },
  ],
  exports: [PolicyCenterRuntimeService, WALNUT_ADMIN_POLICY_RUNTIME],
})
export class AuthPolicyRuntimeModule {}
