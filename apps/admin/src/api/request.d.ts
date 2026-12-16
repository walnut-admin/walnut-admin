import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/browser'
import type {
  AuthMfaWebauthnAuthenticateVerifyRequest,
  AuthMfaWebauthnRegisterVerifyRequest,
  components,
} from '@walnut/api-types'

/**
 * 客户端**登录表单模型** —— 不是 wire 类型，因此不在 `IRequestPayload` 里。
 *
 * OPAQUE 链路里明文 `password` 只用于本地派生 `startLoginRequest` / `finishLoginRequest`：
 * server 永远收不到它（`AuthOpaqueUnifiedStartLoginDTO` 收 identifier + start，
 * `AuthOpaqueFinishSignInDTO` 收 canonical userName + finish）。早先放在
 * `IRequestPayload.Auth.Password` 里会让人误以为服务端有 password 入参 —— 移到顶层并改名。
 *
 * 统一 OPAQUE 之后 `userName` 字段承载用户输入的登录标识（账号名 / 已验证邮箱 / 已验证手机号，
 * 兼容既有表单模型 / 记住我存储）；服务端 start 返回 canonical userName 后才用于协议 finish。
 * 「记住我」保存的也是用户输入的标识（下次可直接用邮箱 / 手机号登录）。
 */
export interface LoginFormModel {
  userName: string
  password: string
  rememberMe?: boolean
}

/**
 * 请求面**手写残留**容器。
 *
 * 判据沿用 `System.Deivce.Initial` 的先例（见其注释）：**请求面就是生成物本身，不再有 shim**。
 * 本容器的成员按来源分三类：语义别名（`@walnut/api-types` 的 `AuthXxxRequest`）为主；
 * `System.Deivce.Initial` 从生成物 `components` 直取（生成 schema 本体）；`Google` 是**无
 * server 真源**的例外（controller 无 `@Body()`，原 DTO 在 C1 已删）。保留的每一条都带
 * 「为什么推导不了」的理由；新增成员前先确认两件事：server 是否真的读这个 body、
 * 生成物是否真的缺这块形状。
 *
 * 范围限定：这条判据只说**本容器成员**。容器之外的请求面例外（如 `/auth/mfa/verify` 的内联
 * `{ trusted }`、`clearPasswordAPI` 手写的 `{ id }`）不在本容器/本批范围内，别据此反推它们也
 * 该生成化。
 */
export namespace IRequestPayload {
  export namespace Auth {
    export namespace MFA {
      export namespace Webauthn {
        /**
         * **三方类型交集**（保留理由）：生成 schema 的 `response` 是 `{ [key: string]: unknown }`
         * ——server DTO 只做 `@WalnutAdminDecoratorFieldObject(Object, { any: true })` 把整个
         * WebAuthn 响应当不透明对象收下，不复制它的字段表（那是 W3C / @simplewebauthn 的
         * 外部协议，不该在 server DTO 里再写第三份）。而浏览器 `startRegistration()` 的产出是
         * `@simplewebauthn/browser` 的 `RegistrationResponseJSON`，比 wire 松类型精确得多。
         *
         * 形态是「生成物去掉松 `response`」∩「三方精确 response」：`name` 等 wire 字段来自
         * 生成物，`response` 来自三方包 —— 调用点因此能直接把 `startRegistration` 的返回值
         * 塞进来，也能被 `satisfies` 机械检查。
         *
         * 为什么用 `Omit` 而不是裸 `A & { response: B }`：三方类型是 interface，TS 的
         * interface 没有隐式 index signature，`B` 不满足生成物的 `{ [key: string]: unknown }`
         * ⇒ 裸交集会让「B 的实例」不可赋值，只能靠 `as` 硬塞（本批禁止新增断言）。`Omit`
         * 明确表达同一件事：wire 键集取自生成物、`response` 取自三方包。
         */
        export type RegisterVerify = Omit<AuthMfaWebauthnRegisterVerifyRequest, 'response'> & {
          response: RegistrationResponseJSON
        }

        /** 同 RegisterVerify：`response` 收窄为 `AuthenticationResponseJSON`。 */
        export type AuthenticateVerify = Omit<
          AuthMfaWebauthnAuthenticateVerifyRequest,
          'response'
        > & {
          response: AuthenticationResponseJSON
        }
      }
    }

    /**
     * Google FedCM 登录（保留理由）：body 由 passport strategy 经 `usernameField` 消费，
     * server 的 controller **没有** `@Body()`、也没有请求 DTO 参与校验（原
     * `libs/auth/src/modules/google/google.dto.ts` 是死 DTO，C1 已删）—— wire 形状没有
     * server 真源可生成，只能手写。改字段前先改 `google.strategy.ts` 的读取键。
     */
    export interface Google {
      credential: string
      select_by: string
    }
  }

  export namespace System {
    export namespace Deivce {
      /**
       * `POST /system/device/initial` 的请求体 —— wire 真源是 server 的 `SysDeviceDTOInitialRequest`
       * （`RealPickType(SysDeviceDTOSafe, ['sr', 'vp', 'hardwareInfo', 'deviceInfo', 'private'])`，
       * 见 `apps/server/libs/system/src/device/dto/device.dto.ts`），生成形态在
       * `packages/generated/api-types/src/schema.d.ts` 的 `components['schemas']` 里（按名检索，
       * 不引行号 —— 本注释只指向判据，避免生成物重排后行号腐烂）。
       *
       * 为什么不再用 `Omit<SystemDevice, 'id' | 'deviceName'>`：SystemDevice 是**实体 / 响应**面，
       * 会凭空要求 deviceId / ip / locationInfo / locationHistory … 这些只有服务端才填的键，
       * 请求面永远差一截 —— 旧的 `as` 正是靠断言把这层差异盖住的。请求面与实体面在这里分开。
       *
       * `deviceName` 不在这份契约里（服务端生成，device.service.ts:94-96）：多带一个就是
       * excess property，调用点写 `satisfies` 会直接红 —— 这就是该契约要的机械守卫
       * （此前 `as` 会吞掉它：多带 deviceName 时 tsc 零报错，只能靠服务端 40099 兜住）。
       *
       * 请求面就是生成物本身，不再有 shim：这里曾额外摊平 `deviceInfo` 只为把 `type` 掰回可选 ——
       * openapi.json 的 `SharedUserAgentDTOPartial` 没有 required 数组（class-validator 侧
       * `RealPartialType` 给每个字段挂的是 `IsOptional`），是 openapi-typescript 的
       * defaultNonNullable 把带 `default: 'bot'` 的字段抬成了必填。`pnpm generate` 已加
       * `--default-non-nullable=false`，失真消失，shim 删除；现在生成物的可选性与
       * openapi.json 一一对应，调用点不必再靠断言遮掩。
       */
      export type Initial = components['schemas']['SysDeviceDTOInitialRequest']
    }
  }
}
