/**
 * OpenAPI 生成类型的消费入口 —— 生成物 `./schema.d.ts` 由 `pnpm generate`
 * （openapi-typescript）从 `apps/server/openapi.json` 产出，**不许手改**；
 * 本文件只做 re-export 与「模块别名」。
 *
 * 别名命名对齐 admin 侧原 `IModels.X` / `IResponseData.X.Y` 名称（OpenAPI codegen
 * 二期全模块替换）：逐名平移，`X` 即 server Safe/响应 DTO 的 wire 真源。
 * 请求面别名见文件末尾的 `AuthXxxRequest` / `SystemXxxRequest` 段（C1 契约收口）。
 *
 */
import type { components, paths } from './schema'

export type { components, paths } from './schema'

/**
 * 响应别名直接指向 server 的**响应面 DTO**（`*DTOResponse`），不再手写 `& { id: string }`
 * 垫层（契约收口 C2 /）：server 侧对每个「Safe DTO 兼任请求派生基座」的模块派生了
 * 响应子类，把主键 `id` 在 swagger 面标成必填 —— 响应恒有 id 这件事现在只有一处真源，
 * `BaseAPI<T extends { id: string }>` 的泛型约束照旧成立。
 *
 * 无数据库主键的组装行（AppLogger / AppMonitorCache）由 server 补真实稳定 id，
 * 别名同样直连生成 schema。生成类型的 `createdAt`/`updatedAt` 是 string（ISO），与
 * 旧手写镜像的 Date 形态不同 —— 替换后以生成为准。
 */

// ---------------------------------------------------------------- system menu

/**
 * server `SysMenuDTOResponse`（menu 响应面 DTO：Safe 字段 + 主键 id 必填）的生成别名 ——
 * admin 侧 menu 链路的 wire 真源。
 */
export type SystemMenu = components['schemas']['SysMenuDTOResponse']

/**
 * server `SysMenuDTOTree`（menu 树节点：Safe 剔 pid/createdAt/updatedAt + children）的生成别名。
 * 生成形态自带 `children?: SystemMenuTree[]`，与前端 `TreeNodeItem<T>` 的包装同构，
 * tree 接口响应直接可用。
 */
export type SystemMenuTree = components['schemas']['SysMenuDTOTree']

/** menu meta（SysMenuDTOSafe.meta 引用的子对象，生成侧全字段必填）。 */
export type SystemMenuMeta = components['schemas']['SysMenuMetaDTOBasePartial']

/** `GET /system/menu/tree` 响应载荷（fullTree / treeWithoutTypeElement / menuActiveNamesOptions）。 */
export type SystemMenuTreeResponse = components['schemas']['SysMenuDTOTreeResponse']

// ---------------------------------------------------------------- system role

export type SystemRole = components['schemas']['SysRoleDTOResponse']

// ---------------------------------------------------------------- system dept

/**
 * server `SysDeptDTOResponse`（dept 响应面 DTO）的生成别名 —— 部门平表行
 * （数据权限二期批 2 起 admin 的部门树选择器消费）。
 */
export type SystemDept = components['schemas']['SysDeptDTOResponse']

/**
 * `GET /system/dept/tree` 的树节点（server `SysDeptDTOTree` 自带递归 children），
 * 可直接作为 `Base:TreeSelect` 的 options。
 */
export type SystemDeptTree = components['schemas']['SysDeptDTOTree']

// ---------------------------------------------------------------- system user

export type SystemUser = components['schemas']['SysUserDTOResponse']

/**
 * `GET /system/user/{id}`（以及 `/system/device/{id}/current-active-user`）响应。
 * 生成形态与 `SysUserDTOResponse` 一致（server 的 `SysUserDTOReadResponse` 就是它的
 * 响应子类），复用 SystemUser。
 */
export type SystemUserReadResponse = SystemUser

/**
 * user identity 的类型/用途 —— admin 只暴露 phoneNumber / emailAddress 两条路径
 * （生成 `SysUserIdentityListItemDTO.type` 还含 idCard/password，是 server 实体全集，
 * 非 admin UI 面）。
 *
 * C5：窄化改为**显式派生**而不是手写镜像 ——
 * - `type` 用 `Extract<生成物, 'phoneNumber' | 'emailAddress'>`：server 增删 wire 值集
 *   时这里立即跟着变（值被删 → 联合变窄 / 变 never，编译可见），admin 的 UI 面值
 *   （两条路径）由本别名自己声明，不是第二份 wire 真源；
 */
export type SystemUserIdentityType = Extract<
  components['schemas']['SysUserIdentityListItemDTO']['type'],
  'phoneNumber' | 'emailAddress'
>
export type SystemUserIdentityPurpose =
  components['schemas']['SysUserIdentityListItemDTO']['purpose']

/** `POST /system/user/identity/list` 行形态（wire 安全字段子集：value/valueHash 密文面永不出接口），admin 暂无直连消费，铺齐备用。 */
export type SystemUserIdentity = components['schemas']['SysUserIdentityListItemDTO']

// ------------------------------------------------------------ system user device

/** `GET /system/user/device/list` 行形态（自定义聚合 DTO，无 id，rowKey 用 deviceId）。 */
export type SystemUserDeviceListItem = components['schemas']['SysUserDeviceListItemDTO']

/** `GET /system/user/device/list` 响应载荷（data + total）。 */
export type SystemUserDeviceListResponse = components['schemas']['SysUserDeviceListDTO']

// ---------------------------------------------------------------- system lock

/**
 * `GET /system/user/lock/read` 响应（SysUserLockPreferenceDTO：lock 偏好 + device.locked 交集）。
 * server 该端点装饰曾谎报 `primitive: 'boolean'`（真实返回是本对象），已按
 * codegen 二期例外流程改为 `DTO: SysUserLockPreferenceDTO` 并重新 export/generate。
 */
export type SystemUserLockStatus = components['schemas']['SysUserLockPreferenceDTO']

// ---------------------------------------------------------------- system device

export type SystemDevice = components['schemas']['SysDeviceDTOResponse']

/**
 * `GET /system/device/{id}/history-users` 行形态（userName/nickName/id/lastActiveAt 摘要）。
 * 已补 `isArray: true`：端点响应 data 在生成 schema 里就是本类型的数组。
 */
export type SystemDeviceHistoryUser = components['schemas']['SysDeviceDTOHistoryUsersResponse']

/**
 * `POST /system/device/initial` 响应 —— 设备注册回显的公开面（codegen 收尾批校正）：
 * `deviceId` 恒有，经纬度 / countryCode 来自 IP 定位（本地 IP 时缺省），旧别名曾错指
 * 全量 `SystemDevice`（Safe 形态），与实际 wire 不符。
 */
export type SystemDeviceInitialResponse = components['schemas']['SysDeviceDTOInitialResponse']

// ---------------------------------------------------------------- system lang / locale
// list 行的 process 已由 server 文档化（声明在 SysLangDTO / SysLocaleDTO 基类，
// required: false）—— 生成 schema 自带该键，不再手工补声明。lang 的 process 可空

export type SystemLang = components['schemas']['SysLangDTOResponse']

/**
 * locale **list 行**（按 key 分组的聚合行）：`groupKey` 是分组键（= key），不是主键 id（②）；
 * 行上**没有 id**（repo 聚合映射 + 单测钉死）。单行响应（create/update/delete 的实体行，
 * `SysLocaleDTOResponse`）与 read 的语言映射（`{ [langId]: value, key }`）是另外两种 wire
 * 形态，不能共用这一个别名 —— 详见 server 的 locale.dto.ts / locale.controller.ts。
 *
 * 生成侧 schema 名是 server 的**具名**类 `SysLocaleDTOListRow`（C6 rider）—— 此前指向
 * `RealPartialType(RealPickType(...))` 的派生类名，改 pick 顺序就会换名，别名稳定性被
 * 实现细节绑架。字段集不变（groupKey 必填、key/process/createdAt/updatedAt 可选）。
 */
export type SystemLocale = components['schemas']['SysLocaleDTOListRow']

/** `GET /system/lang/list/public` 行形态（order / lang / description 三列 raw 投影）。 */
export type SystemLangPublicListItem = components['schemas']['SysLangDTOListPublicResponse']

// ---------------------------------------------------------------- system dict

export type SystemDictType = components['schemas']['SysDictTypeDTOResponse']

export type SystemDictData = components['schemas']['SysDictDataDTOResponse']

/** dict type 携带 dictData 的聚合响应（`GET /system/dict/type/s`，MapDictValue）。 */
export type SystemDictTypeWithDictData = components['schemas']['SysDictTypeDTOWithDictDataResponse']

/** dict type 聚合响应里的 dictData 行（无 createdAt/updatedAt/typeId 的瘦身形态）。 */
export type SystemDictDataPopulated = components['schemas']['SysDictDataDTOPopulatedDictData']

// ---------------------------------------------------------------- system log

export type SystemLogOperate = components['schemas']['SysLogOperateDTOResponse']

/** `GET /system/log/operate/{id}/snapshot` 响应（前后镜像对象）。 */
export type SystemLogOperateSnapshot = components['schemas']['SysLogOperateDTOSnapshotResponse']

export type SystemLogAuth = components['schemas']['SysLogAuthDTOResponse']

// ---------------------------------------------------------------- system deleted

export type SystemDeleted = components['schemas']['SysDeletedDTOResponse']

// ---------------------------------------------------------------- app

export type AppSettings = components['schemas']['AppSettingDTOResponse']

/**
 * app logger 行。`id` 是 server 下发的**稳定派生标识**（= 日志文件相对路径，见
 * `AppLoggerDTO` 注释）—— 行由日志文件列表组装、没有数据库主键，但响应恒有该键，
 * 别名直连生成 schema，不再手写 `& { id: string }` 垫层。admin CRUD 仍用 filePath 做 rowKey。
 */
export type AppLogger = components['schemas']['AppLoggerDTO']

/**
 * app monitor cache 行。`id` 是 server 下发的**稳定派生标识**（= Redis 全量 key，见
 * `AppMonitorCacheDTO` 注释）；`key` 仍是展示键（admin 的 rowKey 用法不变）。
 * 别名直连生成 schema，约束性虚构已随 消掉。
 */
export type AppMonitorCache = components['schemas']['AppMonitorCacheDTO']

export type AppMonitorUser = components['schemas']['AppMonitorUserDTOResponse']

/** `GET /app/logger/{logType}/{fileName}?page=n` 响应（30 行/页，与 list 行不同形）。 */
export type AppLoggerReadResponse = components['schemas']['AppLoggerReadResponseDTO']

/** `GET /deps` 响应（server package.json 的 dependencies / devDependencies）。 */
export type AppBackendDeps = components['schemas']['AppBackendDepsResponseDTO']

/**
 * `GET /app/key/current/{type}` 响应 —— 按 type 二选一：RSA_PAIR 只含 `publicKeyPem`，
 * AES_KEY_URL 只含 `keyB64`（swagger 无法按路由参数分叉，两个字段在生成侧都是 optional）。
 */
export type AppKeyCurrent = components['schemas']['AppKeyCurrentResponseDTO']

// app monitor/server 八个端点（systeminformation 子集，server DTO 逐字段投影）

export type AppMonitorServerCpu = components['schemas']['AppMonitorServerDTOCPU']

export type AppMonitorServerMem = components['schemas']['AppMonitorServerDTOMem']

export type AppMonitorServerOs = components['schemas']['AppMonitorServerDTOOS']

export type AppMonitorServerSystem = components['schemas']['AppMonitorServerDTOSystem']

export type AppMonitorServerDisk = components['schemas']['AppMonitorServerDTODisk']

export type AppMonitorServerBattery = components['schemas']['AppMonitorServerDTOBattery']

export type AppMonitorServerTime = components['schemas']['AppMonitorServerDTOTime']

export type AppMonitorServerNetwork = components['schemas']['AppMonitorServerDTONetwork']

// ---------------------------------------------------------------- shared

export type SharedArea = components['schemas']['SharedAreaDTO']

/** `GET /shared/ali/sts` 响应（三敏感字段是 RSA 信封字符串）。 */
export type SharedAliStsToken = components['schemas']['SharedAliOSSDTO']

// ---------------------------------------------------------------- auth / me

/** 登录成功响应（OPAQUE / OTP / Google；server `AuthSuccessDTO`，含一次性 `sessionKey`）。 */
export type AuthTokenPayload = components['schemas']['AuthSuccessDTO']

/**
 * 令牌轮换响应（refresh / MFA / TOTP / WebAuthn；server `AuthTokenRotationDTO`）。
 * 与登录响应不同：**没有 `sessionKey`**，非浏览器端才带 `refreshToken` / `clientType`。
 */
export type AuthTokenRotation = components['schemas']['AuthTokenRotationDTO']

/** `GET /auth/mfa/status` 响应（可用 MFA 方式列表）。 */
export type AuthMfaAvailableMethod = components['schemas']['AuthMfaStatusDTO']

/** totp 生成响应（secret + qrCode）。 */
export type AuthMfaTotpGenerate = components['schemas']['SysUserMfaGenerateTotpResponseDTO']

/** totp 绑定响应（backupCodes）。 */
export type AuthMfaTotpBind = components['schemas']['SysUserMfaBindTotpResponseDTO']

/** totp 备用码重新生成响应（新 backupCodes 仅展示一次，旧码立即失效）。 */
export type AuthMfaTotpBackupCodes =
  components['schemas']['SysUserMfaRegenerateBackupCodesResponseDTO']

/**
 * `GET /system/user/identity/status/{purpose}` 响应（password/phoneNumber/emailAddress 三段状态）。
 * 注意 server 字段名是 `lastChanged`（旧手写镜像曾写 `lastChangedAt`，属镜像漂移，已纠正）。
 */
export type MeSecurityTab1Status = components['schemas']['SysUserIdentityStatusResponseDTO']

/**
 * `GET /system/user/me/mfa-status` 响应（totp / webauthn 两种 MFA 因子的总状态）。
 * 对应 server DTO `SysUserMeMfaStatusResponseDTO`。
 */
export type MeMfaStatus = components['schemas']['SysUserMeMfaStatusResponseDTO']

/** `GET /auth/keys` 响应（`B` 是百度 AK 的 RSA 信封字符串）。 */
export type AuthSecretKeys = components['schemas']['AuthSecretKeysResponseDTO']

/** `POST /security/sign/aes-key` 响应（`aesKey` 是 RSA 信封字符串 + hkdfInfo）。 */
export type SecuritySignAesKey = components['schemas']['SecuritySignSessionKeyResponseDTO']

/**
 * `POST /security/sign/challenge` 响应（R2 PoP 挑战：`challenge` 是提交公钥的 RSA-OAEP 密文，
 * `force` 换钥时另有 `previousChallenge` 旧公钥密文；一次性、短 TTL）。
 */
export type SecuritySignChallenge = components['schemas']['SecuritySignChallengeResponseDTO']

// ---------------------------------------------------------------- auth / mfa webauthn

/**
 * `POST /system/user/mfa/webauthn/register/options` 响应。`options` 的生成形态按
 * @simplewebauthn/server 的 PublicKeyCredentialCreationOptionsJSON 逐字段文档化，
 * 与 @simplewebauthn/browser 的 `startRegistration({ optionsJSON })` 入参结构等价。
 */
export type AuthMfaWebauthnRegisterOptions =
  components['schemas']['SysUserMfaWebauthnRegisterResponseDTO']

/**
 * `GET /system/user/mfa/webauthn/list` 响应（当前用户 WebAuthn 凭证管理元数据，
 * 不含公钥密文）。对应 server DTO `SysUserMfaWebauthnListDTO`。
 */
export type AuthMfaWebauthnList = components['schemas']['SysUserMfaWebauthnListDTO']

/** `GET /system/user/mfa/webauthn/list` 行形态。 */
export type AuthMfaWebauthnCredential = components['schemas']['SysUserMfaWebauthnCredentialDTO']

/**
 * `POST /system/user/mfa/webauthn/authenticate/options` 响应。`options` 的生成形态按
 * @simplewebauthn/server 的 PublicKeyCredentialRequestOptionsJSON 逐字段文档化，
 * 与 @simplewebauthn/browser 的 `startAuthentication({ optionsJSON })` 入参结构等价。
 */
export type AuthMfaWebauthnAuthenticateOptions =
  components['schemas']['SysUserMfaWebauthnAuthenticateOptionsDTO']

// ---------------------------------------------------------------- request DTOs
//
// 请求面语义别名（C1 契约收口）：命名 `AuthXxxRequest` / `SystemXxxRequest`，与上面的

export type AuthOtpSendRequest = components['schemas']['OtpSendDTO']

export type AuthOtpVerifyRequest = components['schemas']['OtpVerifyDTO']

export type AuthMfaTotpBindRequest = components['schemas']['SysUserMfaBindTotpDTO']

export type AuthMfaTotpVerifyRequest = components['schemas']['SysUserMfaDeviceVerifyTotpDTO']

export type AuthMfaTotpRegenerateBackupCodesRequest =
  components['schemas']['SysUserMfaRegenerateBackupCodesDTO']

export type AuthMfaWebauthnRegisterOptionsRequest =
  components['schemas']['SysUserMfaWebauthnRegisterOptionsDTO']

/**
 * WebAuthn 注册校验的 wire 面。`response` 在生成侧是 `{ [key: string]: unknown }`
 * （server DTO 不复制 WebAuthn 的全部字段），admin 侧与 `@simplewebauthn/browser` 的
 * `RegistrationResponseJSON` 取交集后使用 —— 见 `apps/admin/src/api/request.d.ts`。
 */
export type AuthMfaWebauthnRegisterVerifyRequest =
  components['schemas']['SysUserMfaWebauthnRegisterVerifyDTO']

/** WebAuthn 认证校验的 wire 面（`response` 同 RegisterVerify 的说明）。 */
export type AuthMfaWebauthnAuthenticateVerifyRequest =
  components['schemas']['SysUserMfaWebauthnAuthenticateVerifyDTO']

export type AuthOpaqueStartSignInRequest = components['schemas']['AuthOpaqueStartSignInDTO']

export type AuthOpaqueFinishSignInRequest = components['schemas']['AuthOpaqueFinishSignInDTO']

/**
 * 客户端错误上报（passwordError / serverStaticKeyMismatch）。
 * 值集真源在 `@walnut/contract/identity` 的 `OpaqueClientError`（C5 已上收）；
 * 本别名保持生成物形态，两侧值集逐字一致（contract 快照 + openapi 零 diff 双闸）。
 */
export type AuthOpaqueClientErrorRequest = components['schemas']['AuthOpaqueClientErrorDTO']

export type AuthOpaqueStartChangePasswordRequest =
  components['schemas']['AuthOpaqueStartChangePasswordDTO']

export type AuthOpaqueFinishChangePasswordRequest =
  components['schemas']['AuthOpaqueFinishChangePasswordDTO']

export type AuthOpaqueStartChangePasswordForAdminRequest =
  components['schemas']['AuthOpaqueStartChangePasswordForAdminDTO']

export type AuthOpaqueFinishChangePasswordForAdminRequest =
  components['schemas']['AuthOpaqueFinishChangePasswordForAdminDTO']

export type SystemDeletedRecoverRequest = components['schemas']['SysDeletedDTORecoverRequest']

export type SystemUserIdentityCheckRequest = components['schemas']['SysUserIdentityCheckRequestDTO']

export type SystemUserIdentityBindRequest = components['schemas']['SysUserIdentityBindRequestDTO']

export type SystemUserIdentityVerifyRequest =
  components['schemas']['SysUserIdentityVerifyRequestDTO']

export type SystemUserIdentityStatusRequest =
  components['schemas']['SysUserIdentityStatusRequestDTO']

export type SystemUserDeviceUpdateNameRequest = components['schemas']['SysUserDeviceUpdateNameDTO']

/** `PUT /system/user/device/unlock/{deviceId}` 的 body（`lockPwdHash` 可缺省）。 */
export type SystemUserLockUnLockRequest = components['schemas']['SysUserLockUnLockDto']

// ---------------------------------------------------------------- paths 推导工具
//
// admin API 函数的 url / query 直接由生成物的 `paths` 推导（e2e

/** 协议方法名（大写，与 axios / fetch 的 method 同形） */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** 生成物里的路径表用小写方法名（`paths['/system/user/list']['post']`） */
type MethodKey<M extends HttpMethod> = Lowercase<M>

/**
 * 生成物里的合法路径（`paths` 的字符串键）。
 *
 * 手写路径不存在于 `paths` 时，把它用作 `ApiPath` 实参（或 `satisfies ApiPath`）
 * 会在类型检查处直接报错（TS2344 / TS1360），而不是静默退化成宽类型。
 */
export type ApiPath = keyof paths & string

/** 某路径 + 方法的操作对象；方法不在生成物里就是 `never` */
type OperationAt<P extends ApiPath, M extends HttpMethod> =
  MethodKey<M> extends keyof paths[P] ? NonNullable<paths[P][MethodKey<M>]> : never

/**
 * 端点声明的 query 参数类型（生成物的 `parameters.query`）。
 *
 * 端点没有 query 时是 `never` —— 调用点写 `params` 会立刻不满足约束；
 * query 全可选的端点保留生成物的可选性（与 openapi.json 一一对应）。
 */
export type EndpointQuery<P extends ApiPath, M extends HttpMethod> =
  OperationAt<P, M> extends { parameters: { query?: infer Query } } ? NonNullable<Query> : never

/** 操作对象的 JSON 响应壳（`{ data?, code?, msg? }`） */
type JsonBodyOf<Op> = Op extends {
  responses: { 200: { content: { 'application/json': infer Body } } }
}
  ? Body
  : never

/**
 * 壳里的 `data`。生成侧把它标成可选（同一个 DTO 有时兼任入参），但成功响应必然带
 * `data`（非 20000 的壳在客户端已经抛错），所以这里去掉 optional。
 */
type DataOf<Body> = Body extends { data?: infer Data } ? NonNullable<Data> : never

type BodyOf<P extends ApiPath, M extends HttpMethod> = JsonBodyOf<OperationAt<P, M>>

/**
 * 某端点成功响应的 `data` 类型（与 e2e `lib/protocol/api-types.ts` 同一推导）。
 *
 * 条件写成分发关闭的元组（`[T] extends [never]`）：直接用 `T extends never` 在 `T` 是
 * 未解析的泛型时会得到 `never` 而不是分支结果。
 */
export type EndpointData<P extends ApiPath, M extends HttpMethod> = [BodyOf<P, M>] extends [never]
  ? Record<string, unknown>
  : [DataOf<BodyOf<P, M>>] extends [never]
    ? Record<string, unknown>
    : DataOf<BodyOf<P, M>>

/**
 * 动态拼接路径的**显式降级**：`P` 是含运行时 id 的模板串（如
 * `` `${SystemRoutes.USER}/${id}` ``）时不在 `paths` 键集里，按既有口径回落宽类型。
 *
 * 与 {@link EndpointData} 的分工：**手写字面量**请用 `EndpointData`（路径拼错 = 编译红）；
 * 只有真的拼不出来才用本别名 —— 它不是静默吞错的逃生门，是动态拼接这一类的显式 API。
 */
export type DynamicEndpointData<P extends string, M extends HttpMethod> = P extends ApiPath
  ? EndpointData<P, M>
  : Record<string, unknown>

/**
 * 动态尾段 URL 的静态前缀集合：`paths` 里**以占位段收尾**的路径去掉尾部占位段后的
 * 前缀（`/system/user/device/update-name/{deviceId}` → `/system/user/device/update-name`）。
 *
 * contract 的尾参端点常量（`USER_DEVICE_UPDATE_NAME` 等）与 CRUD 前缀（`SystemRoutes.USER`
 * 等）都落在这一联合里；admin 的动态拼接收敛到它，「前缀拼错 / 端点改名」在类型实参处
 * 直接报错。中间参模板（`/system/device/{id}/lock`）**不是**前缀 —— 它整条就是 `paths`
 * 键，用 `ApiPath` 本身约束。
 */
export type ApiPathPrefix = StripTrailingPlaceholders<Extract<ApiPath, `${string}{${string}}`>>

/** 去掉尾部连续占位段（`{...}`）后的静态前缀；中间参模板原样保留 */
type StripTrailingPlaceholders<P extends string> = P extends `${infer Head}/{${string}}`
  ? StripTrailingPlaceholders<Head>
  : P
