/**
 * Shared validation limits (校验常量) — the single source of truth for both ends.
 *
 * 本模块只收**约束值**（长度 / 范围 / 数量上限），不收 wire 值集：值集继续住在
 * 各领域模块（`mfa.ts` / `user-lock.ts` / `domain.ts` …）。两者的区别是：
 * 值集是「合法取值有哪些」，本模块是「一个取值允许多长 / 多大 / 落在哪个区间」。
 *
 * 为什么必须上收（C6）：这些数字原先同时手抄在 server 的 class-validator 选项、
 * server 的 OpenAPI 声明与 admin 的表单规则里。三处各自漂移的后果不是编译错误，
 */

// ---------------------------------------------------------------- 列表分页

/** pageSize 上限 —— server `normalizeListPage` 的 clamp 与 list DTO 的 `max` 同源 */
export const MAX_PAGE_SIZE = 9999

/** pageSize 缺省值（list DTO 的 `default` 与 admin 表格的初始分页同源） */
export const DEFAULT_PAGE_SIZE = 10

/** page 缺省值（list DTO 的 `default` 与 admin 表格的初始分页同源） */
export const DEFAULT_PAGE = 1

// ---------------------------------------------------------------- 口令 / 验证码长度

/**
 * 登录口令长度下限（拍板 8..80）。
 *
 * OPAQUE 链路里 server 只收 `start` / `finish` 协议消息、**永远收不到明文口令**
 * （见 admin `api/request.d.ts` 的说明）—— 所以本常量没有 server DTO 消费点：
 * 执行面是持有明文的 admin 设置口令 / 改密表单（C6 三处引用），server 侧只在
 * 文档上与前端对齐。若要求服务端硬约束，需改变 OPAQUE 前提（客户端上报明文或
 * 长度），属安全拍板项，见计划 C6 的偏差记账。
 */
export const LOGIN_MIN_LENGTH = 8

/** 登录口令长度上限（拍板 8..80） */
export const LOGIN_MAX_LENGTH = 80

/** 锁屏密码长度下限（server `SysUserLockDTOBase.lockPwdHash` 与 admin 锁屏设置同源） */
export const LOCK_PASSWORD_MIN_LENGTH = 6

/** 锁屏密码长度上限（同上） */
export const LOCK_PASSWORD_MAX_LENGTH = 64

/**
 * TOTP 动态码长度：**绑定端点**严格 6 位（minLen = maxLen）；
 * **验证端点**下限 6、上限 `BACKUP_CODE_MAX_LENGTH`（兼容 `XXXX-XXXX-XXXX` 备用码）。
 */
export const VERIFY_CODE_LENGTH = 6

/**
 * 备用码最大长度（绑定时生成的 `XXXX-XXXX-XXXX` 可带分隔符，最长 20；
 * `SysUserMfaDeviceVerifyTotpDTO` 与 admin 验证码输入框共用）
 */
export const BACKUP_CODE_MAX_LENGTH = 20

// ---------------------------------------------------------------- 端级认证策略

/** 每用户每端最大会话数下限（`auth_client_policy.max_sessions`） */
export const CLIENT_POLICY_MAX_SESSIONS_MIN = 1

/** 每用户每端最大会话数上限 */
export const CLIENT_POLICY_MAX_SESSIONS_MAX = 100

/** 绝对会话上限（秒）下限：1 分钟 */
export const CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS = 60

/** 绝对会话上限（秒）上限：365 天 */
export const CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS = 365 * 24 * 60 * 60

/** 策略变更原因最短长度（审计的 why） */
export const CLIENT_POLICY_REASON_MIN_LENGTH = 4

/** 策略变更原因最长长度 */
export const CLIENT_POLICY_REASON_MAX_LENGTH = 200

// ---------------------------------------------------------------- 其他数量 / 范围上限

/** 角色 CUSTOM 数据权限的部门清单上限（`sys_role_dept` 的输入防脏数据阈值） */
export const ROLE_DEPT_IDS_MAX_SIZE = 200

// ---------------------------------------------------------------- 用户资料（自助编辑）

/**
 * 昵称最大长度（`PUT /system/user/me/profile` DTO 与 admin / miniapp 表单同源）。
 * 昵称是展示字段，不是登录标识，不参与账号查找或合并。
 */
export const USER_NICKNAME_MAX_LENGTH = 64

/** 个人简介最大长度（同上；纯展示文本，不入审计 / 不参与登录） */
export const USER_DESCRIPTION_MAX_LENGTH = 500

/** 头像 URL 最大长度（同上；仅允许 https/http 或站内相对路径，按展示字段处理） */
export const USER_AVATAR_MAX_LENGTH = 1024

/** 年龄下限（`sys_user.age` 的 DB CHECK 是 > 0；契约收口到 1..150 防越界） */
export const USER_AGE_MIN = 1

/** 年龄上限（展示资料；超界按 40099 拒绝，不写库） */
export const USER_AGE_MAX = 150

/** 设备 IP 历史保留条数（server 写路径裁剪与 DTO 数组 maxSize 同源） */
export const DEVICE_IP_HISTORY_MAX_SIZE = 5

/** 经度下限（WGS84 / GCJ-02 通用） */
export const GEO_LONGITUDE_MIN = -180

/** 经度上限 */
export const GEO_LONGITUDE_MAX = 180

/** 纬度下限 */
export const GEO_LATITUDE_MIN = -90

/** 纬度上限 */
export const GEO_LATITUDE_MAX = 90

/** geo 坐标元组长度（`[longitude, latitude]` 二元组） */
export const GEO_COORDINATES_LENGTH = 2

/**
 * 行政区划层级值集：0 省 / 1 市 / 2 区县 / 3 街道 / 4 村居。
 * server `SharedAreaDTO.depth` 的 `onlyIn` 值集 —— 这个数组就是完整真源，
 * 新增层级只改这里（不另设 MIN/MAX 常量再派生）。
 */
export const AREA_DEPTH_VALUES = [0, 1, 2, 3, 4] as const
