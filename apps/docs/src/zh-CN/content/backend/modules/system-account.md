---
docType: reference
owner: backend
stability: iterating
stabilityReason: 系统账户外围域仍在演进，页内含轮次与日期注记，待收口后转稳定
---

# 系统账户外围域（device / user_device / identity / lock / mfa / preference）

系统账户外围域覆盖「设备、身份、锁屏、第二因子、界面偏好」五件事，落地为六个模块：
`system/device`、`system/user_device`、`system/user_identity`、`system/user_lock`、
`system/user_mfa`、`system/user_preference`。它们都在 [系统核心域](./system-core.md) 的
user 主行之外，通过 `user_id` / `device_id` 挂接；权限链路本身不读这些表，但登录准入、
MFA 守卫、Lock 守卫、敏感操作校验都直接依赖它们。

本文写**当前实现**（PostgreSQL 迁移后）。认证与令牌的整体链路见 [认证全链](./auth.md)，
全局守卫的职责与顺序见 [安全与 guard 链](./security.md)；已知缺陷的登记与裁决见
`apps/server/apps/api/test/api/DESIGN-ISSUES.md`（下文以 `P?-?` 引用）。
表设计依据 `apps/docs/src/zh-CN/content/plans/postgres-migration-phase2.md` §4.8 ~ §4.14。

源码入口：`apps/server/libs/identity/src/`（身份内核）与 `apps/server/libs/system/src/device/`
（设备数据面）；controller 留 app 的 `apps/server/apps/api/src/modules/system/identity/` 与
`.../device/`。接口矩阵的原始测绘在
`apps/server/apps/api/test/api/ENDPOINTS.md` §5；实测锚点在 `apps/server/apps/api/test/api/`
下的 `device` / `user-device` / `user-identity` / `user-lock` / `user-mfa` / `user-preference`
五份 api-spec（`user-mfa` 一份覆盖 totp 与 webauthn）。

## 1. 域总览

### 1.1 六个模块的职责

| 模块            | 源码目录                                                                   | 职责                                                             | 主表                  |
| --------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------- |
| device          | `libs/system/src/device/`（HTTP 面 `modules/system/device/`）              | 匿名设备登记、设备档案、设备级 lock/ban、按设备反查当前/历史用户 | `sys_device`          |
| user_device     | `libs/identity/src/user_device/`（HTTP 面 `modules/system/identity/`）     | 用户与设备的绑定行、显示名、踢下线、锁屏入口（用户-设备维度）    | `sys_user_device`     |
| user_identity   | `libs/identity/src/user_identity/`（HTTP 面 `modules/system/identity/`）   | 登录/安全身份（手机号、邮箱、口令、证件）的绑定、验证、启停      | `sys_user_identity`   |
| user_lock       | `libs/identity/src/user_lock/`（HTTP 面 `modules/system/identity/`）       | 锁屏偏好（方式、空闲秒数、跨设备）与 user_device.locked 的读写   | `sys_user_lock`       |
| user_mfa        | `libs/identity/src/user_mfa/`（HTTP 面 `modules/system/identity/`）        | TOTP / WebAuthn 凭据、备用码、MFA 状态与验证后的 RT 轮换         | `sys_user_mfa`        |
| user_preference | `libs/identity/src/user_preference/`（HTTP 面 `modules/system/identity/`） | 语言、可访问性、主题、布局四段界面偏好                           | `sys_user_preference` |

所有表都带 `id`（uuid）/ `created_at` / `updated_at`（`sys_log_*` 与 `sys_deleted` 例外，
见 [数据域](./system-data.md)）。软删统一走「写 `sys_deleted` 快照 + 硬删原行」，
实现见 `apps/server/libs/repository/src/pg-base.repository.ts` 的
`deleteSoftById`。六个模块的表**没有软删 HTTP 通道**；回收站的恢复注册表仍统一注册了
它们（含无软删路径的表），兜住任何来源的历史快照。

### 1.2 表关系

```text
sys_user 1 ── N sys_user_identity        (FK user_id CASCADE; UNIQUE user_id+type+purpose)
sys_user 1 ── N sys_user_device          (FK user_id CASCADE; UNIQUE user_id+device_id)
sys_user 1 ── 1 sys_user_lock            (FK user_id CASCADE; UNIQUE user_id)
sys_user 1 ── N sys_user_mfa             (FK user_id CASCADE)
sys_user 1 ── 1 sys_user_preference      (FK user_id CASCADE; UNIQUE user_id)

sys_device 1 ── N sys_user_device        (FK device_id → sys_device.device_id CASCADE)
sys_device 1 ── N sys_user_mfa           (device_id 松引用，不建 FK)

sys_user_device 1 ── 1 当前用户的锁屏状态  (locked 列；与 sys_device.locked 无关)
```

关键点：

- `sys_device.device_id` 是**服务端随机签发**的 `d1_` + 32 位小写 hex（`generateDeviceId`），
  也是被引用的**业务键**（phase2 Q5）。`sys_user_device` / `auth_refresh_token` 按它建 FK，因此
  该列 UNIQUE，另有同形态 CHECK `ck_device_device_id_form` 兜底。
- `sys_user_mfa.device_id` 刻意**不建 FK**：MFA 凭据不应随设备行删除而级联消失。
- `sys_user_device.locked` 是**用户-设备的锁屏状态**；`sys_device.locked` 是**设备级管理锁**，
  两者由不同守卫判定（Device guard 40606 / Lock guard 40118），互不联动。
- 用户删除时上述五张 `user_id` 子表（以及 `sys_user_oauth`）由 FK CASCADE 清空；
  P2-18 修复后 `sys_user` 删除会在主行硬删**之前**给 identity / preference /
  user_device / mfa / lock 五表逐行落 `sys_deleted` 快照，恢复用户时由组合恢复器按
  `content->>'userId'` 重放。P2-22（2026-10-29）起 `sys_user_oauth` 也进同一快照/重放
  通道（`uq_oauth` 冲突时跳过该行并告警，不阻断用户本体恢复）。设备删除时 `sys_user_device` 同理
  级联清空；菜单 / 角色的 junction（`sys_role_menu` / `sys_user_role`）仍不进快照
  （P2-18 维持登记的部分）。

## 2. 设备体系

### 2.1 initial 注册：服务端签发业务键（幂等键是 cookie）

`POST /system/device/initial`（`device.controller.ts`）：

- 守卫：Sign / JWT / CAP / Device 全 Free，Risk 仍运行；另挂 `@WalnutAdminDecoratorThrottle`
  （`SysDeviceSettingService` 硬编码 4 次 / 60 秒，tracker 为 `realIp`）。
- `device_id` 由 `generateDeviceId()`（`libs/system/src/device/device-id.ts`）**服务端随机
  签发**：`d1_` + `randomBytes(16)` 的 hex，不碰任何密钥。**幂等键是已有的合法 `DEVICE_ID`
  cookie** —— 形态合法就复用该 id，否则新签一个（这条取代了改造前的「指纹派生」；
  `getDeviceIdByFingerprint` / `hashDeviceFingerprint` 已**删除**（B5 起设备身份由服务端
  签发），别再把它们读成「还在、只是没人调」）。
- 写库前调 `SharedIpService.getLocationInfoFromFreeAPI` 取地理位置（外网 API；本地 IP 回 `LOCAL`）。
- 落库语义是**按业务键 upsert**：`findOne({ deviceId })` 命中即把整组字段覆盖（`Object.assign`
  - `save`），未命中则插入。覆盖集包含 `deviceInfo`（与 `req.os` / `req.browser` 合并、UA 推导
    `deviceType`）/ `hardwareInfo` / `sr` / `vp` / `geo*` / `locationInfo` / `locationHistory`
    （重置为单条）/ `ipHistory`（重置为单条）/ `ip` / `active=true`。
- **`deviceName` 由服务端在每次 initial 里重新生成**（`<设备类型>_<8 位随机 hex>`，新建与复用
  都走这一句），所以它虽然在覆盖集里，却不是客户端可控字段 —— 请求体带 `deviceName` 会被全局
  白名单判成 40099。唯一性由 `uq_device_name` 保证，撞 23505 在 catch-all 之前单列、收敛为受控
  40000（P3-2）。
- 并发**同 cookie**（同一台已登记设备）由 `uq_device_id` 决出唯一胜者；失败侧是受控拒绝
  （40000 冲突 / 42900 限流，均为受控拒绝），语义见 `concurrency.api-spec.ts` 的 G3。
- 事务提交后经 `registerAfterCommitHook` 回填 `SYSTEM:DEVICE:<deviceId>` 缓存（并顺手开启滑动
  续期窗口）；响应是**拍平**形态 `{ deviceId, latitude?, longitude?, countryCode? }`，并下发签名
  `DEVICE_ID` cookie（`maxAge` 30 天）。后续所有受保护端点都靠这枚 cookie 定位设备。

### 2.2 Device guard：缓存读序与 P2-2 修复后的回源

`apps/server/libs/guards/src/guards/device.guard.ts` 的判定顺序：

1. `@WalnutAdminGuardDeviceFree()` → 放行；开发态 `req.isPostman` → 放行。
2. 经统一 helper `getWalnutAdminDeviceIdWithSource` 读取设备 id（签名 `DEVICE_ID` cookie 优先；
   非浏览器端回落 `x-device-id` header）；缺失**或形态不是** `d1_` + 32 位小写 hex（旧裸 64 hex /
   伪造 / 空）→ **40605**（`WalnutAdminExceptionDeviceNotAcceptable`）。判据唯一真源是
   `apps/server/libs/const/src/app/device.ts` 的 `isValidDeviceId`。
3. 读 `SYSTEM:DEVICE:<deviceId>` 缓存（经 `AppTechCacheDeviceService`，实际 Redis 键带
   `WALNUT_CACHE_` 前缀，无 TTL）。**缓存 miss 时回源 `sys_device`**（P2-2 修复，2026-10-28）：
   查无 → 40605；命中 → 先回填缓存，再走同一判定链。DB 是 `locked` / `banned` 的真源，
   清空 Redis 不再等价于放行。
4. 设备当前 IP 与 `req.realIp` 不同 → 在 `APP:MURLOCK:DEVICE:IP_CHANGE:<deviceId>` 锁内
   double-check 后调 `updateIpAndLocation`（写 IP / 位置历史，两段按 `arrayOptions.maxSize`
   等长裁剪；提交后回填缓存）。该更新会调外网地理 API，IP 频繁变化时有外部依赖成本。
5. 先判 `banned` → **40607**，再判 `locked` → **40606**。
6. 校验**全通过**之后按续期窗口重发 cookie：`SYSTEM:DEVICE:COOKIE_RENEW:<deviceId>` 闸（TTL =
   有效期的 80%）命中就重发并拉满 `maxAge`，于是剩余寿命恒大于 20%（P0-1 的后端那一半；
   前端那一半是 40605 自愈）。被封禁 / 锁定的设备走不到这一步。

缓存回填与双写的一致性边界见 §8 的 P2-21：guard 用「读库时的整行快照」回填缓存，
与管理端 lock/ban 的 after-commit 双写存在覆盖竞态。

### 2.3 lock / ban 状态机

`sys_device.locked` 与 `sys_device.banned` 是两个独立布尔列，**没有状态迁移图**，只有四个
幂等 setter：

| 端点                              | 列             | 权限点                                         | 说明     |
| --------------------------------- | -------------- | ---------------------------------------------- | -------- |
| `PATCH /system/device/:id/lock`   | `locked=true`  | `[system:device:read, system:device:lock]` AND | 设备锁   |
| `PATCH /system/device/:id/unlock` | `locked=false` | `[read, system:device:unlock]` AND             | 解设备锁 |
| `PATCH /system/device/:id/ban`    | `banned=true`  | `[read, system:device:ban]` AND                | 封禁     |
| `PATCH /system/device/:id/unban`  | `banned=false` | `[read, system:device:unban]` AND              | 解封     |

- 四个端点都挂 `@WalnutTx()`，事务内 `findDeviceByDeviceIdAndUpdate` 更新 DB 行；
  事务提交后 `runAfterCommit` 写 `SYS_DEVICE` 缓存（P2-2 修复后的落库双写）。
- 同一设备同时 locked + banned 时 guard 先报 40607；封禁期间连 unlock 端点也会被
  Device guard 拦在路由之前（guard 全局先于方法级），只能由另一台设备/管理端操作。
- `:id` 是 `sys_device` 的行 uuid，**不是** `device_id` 业务键（路由参数走
  `WalnutAdminDecoratorParamUuid`）。`read` / `list` 同样按行 id。
- 注意 `findDeviceByDeviceIdAndUpdate` 是「findOne → Object.assign → save」的读改写，
  并发两把状态位会丢更新（P2-21）。

### 2.4 user_device 绑定

- 绑定发生在登录装配链：`AuthSharedService.generateAuthTokens` →
  `SysUserDeviceSharedService.bindDeviceForUser`，`ON CONFLICT (user_id, device_id) DO UPDATE`
  的幂等 upsert，附带 `device_name`（取 `sys_device.device_name`）。
- 全仓**没有 unbind/delete 通道**；`sys_user_device` 现存行即该设备的全部绑定历史
  （P2-3 修复后 `history-users` 直接返回这些行，按 `lastActiveAt` 降序）。
- `GET /system/user/device/list` 返回当前用户全部绑定行，逐行装回设备类型与位置，
  `current` 按业务 `deviceId` 与请求 cookie 比对，按 `lastActiveAt` 降序。
- `PUT /system/user/device/update-name/:deviceId` 只改 `sys_user_device.device_name`，
  不影响 `sys_device.device_name`（后者的 UNIQUE 约束不参与）。

### 2.5 force-quit / lock / unlock 与 RT 撤销

| 端点                                              | 前置                                           | 行为                                                                                                                              | 是否撤 RT |
| ------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `DELETE /system/user/device/force-quit/:deviceId` | 目标必须存在 `app_monitor_user` 行，否则 40401 | `AuthSignoutService.doSignout(trigger='user-kick-other', deviceId)`：按 `(userId, deviceId)` 撤销全部 RT 行 + socket 通知在线设备 | **是**    |
| `PUT /system/user/device/lock/:deviceId`          | 同上 40401                                     | 走 `SysUserLockSharedService.lockUserDevice`：写锁屏偏好 + `sys_user_device.locked` + socket `LOCK`                               | 否        |
| `PUT /system/user/device/unlock/:deviceId`        | 同上 40401；偏好行缺失 40401                   | 校验可选 `lockPwdHash` 后同上置 `locked=false` + socket `UNLOCK`                                                                  | 否        |

- lock 端点的 body 只有 `lockRoute`（可空），**不接受** `lockMode` / `lockPwdHash` /
  `lockCrossDevice`；因此 user_device 的 lock 与 me 的 lock 走同一条共享服务，语义一致。
- force-quit 的 `user-kick-other` 在撤 RT + socket 通知之外，事务提交后按设备清
  `AUTH:SESSIONS` / `AUTH:MFA:VERIFIED`（P2-12 已修复，2026-10-28；`AUTH:PERMISSIONS`
  设备缓存已被 P2-3 删除读写路径）：
  配合 JWT validate 的会话键校验，被踢设备的旧 AT 立即 40101。
- 锁屏不撤 RT：锁屏是「会话仍有效、界面被遮」的语义，由 Lock guard 在 API 层拦 40118，
  解锁后用同一 AT 继续。

## 3. 身份与敏感操作

### 3.1 四 type × 两 purpose 矩阵

`sys_user_identity` 的 `(user_id, type, purpose)` 复合唯一（`uq_identity`）。`type` 取值
`phoneNumber` / `emailAddress` / `idCard` / `password`，`purpose` 取值 `login` / `security`。
实际被业务使用的组合：

| type           | purpose=login                                    | purpose=security                 | 说明                                              |
| -------------- | ------------------------------------------------ | -------------------------------- | ------------------------------------------------- |
| `phoneNumber`  | 有（短信 OTP）                                   | 有（短信 OTP，敏感操作验证方式） | `check/bind` 可同时写 security 行                 |
| `emailAddress` | 有（邮件 OTP）                                   | 有（邮件 OTP）                   | 同上                                              |
| `password`     | 有（OPAQUE registration record，密文存 `value`） | 未写入                           | `getStatus` 只按「存在 password 行」报 `set=true` |
| `idCard`       | 声明了枚举，无专用 OTP 通道                      | 无验证方式                       | `getOtpType` 对非 phoneNumber 一律回 `email`      |

`SysUserIdentitySharedService` 的加密与查找：

- `value` 是 AES-256-GCM 密文，AAD 固定 `sys_user_identity`；列 `select: false`，
  默认查询不出，取值走仓库的显式 `addSelect` 通道。
- `valueHash = HMAC-SHA256(value, crypto.userIdentitySalt)`，登录/查重按 `(type, value_hash)`
  走 `idx_identity_type_hash`，不需要解密全表。
- `maskedValue` 由 `@walnut-server/utils/mask` 的 `maskIdentityValue` 生成（批 6 起；原 `SharedMaskService` 的委托壳已删），用于展示。

### 3.2 OTP 绑定验证闭环

所有端点都在 `/system/user/identity` 下，按 token 的 `userId` 自维度操作，其余端点
**没有** `@HasPermission`。敏感操作守卫（`account_critical`）挂在三处（P2-25，
2026-10-29）：`PUT status/:type/:purpose`（`email_status_toggle`）与
`PUT update/:type/:purpose` / `DELETE unbind/:type/:purpose`（`identity_manage`）。
验证方式：前两者支持 email + sms（`identity_manage` 可验证邮箱或手机），C10-1 起
另对已绑定启用中 TOTP 的用户下发 mfa（与 sms/email 并存，见 3.3 的 40119 描述符）。

| 步骤             | 端点                             | 行为                                                                                                                                                                                                                                       |
| ---------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0 读状态         | `GET /status/:purpose`           | 返回 `{ password: { set, lastChanged }, phoneNumber: { bound, maskedValue, verified, status }, emailAddress: {...} }`；password 不分 purpose，手机/邮箱只取匹配 purpose 的行                                                               |
| 1 预检 + 发码    | `POST /check/:type/:purpose`     | 先拒「当前用户已绑该 type+purpose」，再拒「值已被其他用户占用」，然后 `OtpSharedService.sendVerifyCode` 写 `AUTH:VERIFY_CODE:<userId>:<identifier>`（email 走 Bull 队列、从该缓存比对；sms 发送侧另有阿里云 BizId 旁路，校验走阿里云 API） |
| 2 绑定           | `POST /bind/:type/:purpose`      | 先在校验码缓存里比对 `verifyCode`；再查重；`verified=true, verifiedAt=now` 落库。`setAsSecurity=true` 且 purpose=login 时，额外 upsert 同 type 的 security 行（同样 `verified=true`，不再单独发码）                                        |
| 3 重发码         | `POST /send-code/:type/:purpose` | 对**已存在**的身份解密 `value` 取 identifier，再发码（用于未验证态的补验证）                                                                                                                                                               |
| 4 补验证         | `POST /verify/:type/:purpose`    | 校验码通过后把 `verified=true`；这是唯一允许把 `verified` 置真的 HTTP 通道                                                                                                                                                                 |
| 5 改值（rebind） | `PUT update/:type/:purpose`      | 给 `value` 时查重、重算密文/hash/mask，并强制 `verified=false`、`verifiedAt=null`；给 `verified` 一律 40000 `useVerifyEndpoint`；给 `status` 直接落库                                                                                      |
| 6 解绑           | `DELETE /unbind/:type/:purpose`  | 硬删该身份（不进回收站）。所有 login purpose 身份（**含 password**，P2-25）删除前检查「还有其他已验证且启用的 login 方式，或存在另一种 password」，否则 40000 `unbindAtLeastOneLoginMethodRequired`                                        |
| 7 启停           | `PUT status/:type/:purpose`      | 敏感操作 `account_critical` / `email_status_toggle`（`allowChoose`）；通过后才写 `status`                                                                                                                                                  |

`PUT update` 与 `PUT status` 都可改 `status`，且 `update`（rebind）与 `unbind` 现在都挂
与 `status` 同级的敏感守卫（P2-25 已修，2026-10-29）：未授权调用返回 40119，前端据
`meta.availableMethods` 走验证流程；`unbind` 的 keep-one 判据同时把 password 纳入
（仅口令用户不能把唯一登录方式解绑掉）。

### 3.3 敏感操作授权：challenge → verify → Redis 生命周期

守卫 `WalnutAdminGuardSensitive`（`@WalnutAdminGuardRequireSensitive({ level, type })`）：

1. 已登录校验（无 `req.user` → 40101 族）。
2. 读 Redis `sensitive_op:<userId>:<deviceId>:<level>`，存在即放行。
3. 不存在 → 40119，`meta` 带 `checkVerificationStatus` 的结果（是否需要验证、剩余秒数、
   可用方式、首选方式）**外加 `level` / `operationType`**（verify 端点的两个必填入参，
   客户端推导不出来 —— 见下面 `security/sensitive/verify` 一行）。验证通过后**没有
   ticket**：授权是设备级的，客户端重放原请求即可放行。

两步端点（`modules/security/sensitive/`）：

| 端点                                         | 行为                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /security/sensitive/check?level=&type=` | 有授权 → `{ needsVerification: false, remainingSeconds }`；无授权 → 按 `SECURITY_LEVEL_STRATEGIES[level].supportedMethods` 求 `availableMethods`（security purpose 的已验证手机/邮箱对应的 `sms` / `email`）；完全无可用方式 → **40000** `noVerifyMethodAvailable`（不是 40119）                                                            |
| `POST /security/sensitive/verify`            | body `{ level, operationType, method, credential }`（四项全必填 —— `operationType` 缺省被 controller 拦成 40099，取值来自 40119 的 `meta`）；method 必须在 `availableMethods` 内，credential 走 OTP 校验；成功后写 `sensitive_op:<userId>:<deviceId>:<level>`，TTL **900 秒**，值为 `{ operationType, verifyMethod, grantedAt, expiresAt }` |

策略对象里的 `minStrength` 是**策略意图声明，不由代码执行**：用户实际可选的方式由
`supportedMethods` 决定。`account_critical` 允许 email（`LOW`）通过是有意的产品现实
（email 已验证过本人身份）；强执强度闸会阻断未绑手机 / TOTP 的用户，属未来安全增强，
不是现状（D12）。

授权的生命周期与覆盖面：

- 键只以 `(userId, deviceId, level)` 为粒度；`operationType` 只写入值里，**不参与键**，
  也不在 `hasPermission` 里比对。因此同一 level 的任一敏感操作通过验证后，该 level 的
  其他操作在 15 分钟内直接放行。
- signout 会清认证后的风险结果，但**不清** `sensitive_op:*`（见 [认证全链](./auth.md) §3.3
  的清理清单）。授权按 TTL 自然过期。
- `verifyAndGrantPermission` 的 `em` 形参上游未接线（`_em`），当前只写 Redis；身份读腿
  走连接级 manager。这是迁移期原样保留的现状。

### 3.4 password 通道摘除现状

P1-5（已修，2026-10-28）后：

- `getUserAvailableMethods` 不再把 `password` 放进可用方式列表；`verifyPassword` 恒
  `false`（分支保留以维持 switch 穷举）。原因：identity 的 `value` 是 OPAQUE registration
  record，不是可直接比对的明文口令哈希。
- 探测腿改为容错：缺失某类 security 身份时跳过该方式（不再 `getIdentityOrThrow`），
  有其余可用方式即可正常进入 40119；只有一种都没有时才 40000。

## 4. 锁定（user_lock）

**定位（Q1）**：锁屏是**隐私屏障**（挡住人离开工位后的顺手翻看），**不是身份认证边界**。
会话在锁定期间仍然有效（`locked` 只影响 UI 与受锁守卫的放行，不撤销 AT / RT），
所以不要把它当「二次登录」用；真正的身份边界仍是登录凭据 + MFA。三种解锁凭据（锁屏密码 /
OPAQUE 登录口令 fallback / 一次完整登录）在「证明是本人」这一点上**不等价**，文档与实现
只承诺「都要求某条真实凭据」，不承诺同一强度 —— 这是 Q1 的分级口径，也是 fallback 可以
复用登录口令的原因。

### 4.1 双默认值

`sys_user_lock` 一行一个用户的锁屏偏好，`lock_route` 是 jsonb（默认 `{}`），
`lock_pwd_hash` 可空（bcrypt），`lock_mode` ∈ `default|idle|security`，
`lock_idle_sec` / `lock_security_sec` / `lock_cross_device` 三列在实体与 service 里各有一套
默认值：

| 场景                                                 | lockIdleSec | lockSecuritySec | lockCrossDevice | lockMode |
| ---------------------------------------------------- | ----------- | --------------- | --------------- | -------- |
| 无偏好行，service 兜底（`getDefaultLockPreference`） | 300         | 60              | false           | default  |
| 首次 lock 落行后的 DB 默认值                         | 600         | 60              | true            | default  |

所以「读到一个从未锁过的用户」与「锁过一次再读」会看到不同的空闲秒数与跨设备判据
（C 段 user-lock spec 的双默认值对拍即钉此现状）。`lockRoute` 缺失时落 DB 默认空对象。

### 4.2 lock / unlock me 与跨设备判据

| 端点                                 | 守卫                                     | 行为                                                                                                                                                                                                                           |
| ------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /system/user/lock/read`         | LockFree                                 | 无偏好行 → service 默认形态；有行且 `lockCrossDevice=true` → `locked = 任意 user_device 行 locked`；否则只看当前设备行                                                                                                         |
| `PATCH /system/user/lock`            | LockFree + `@WalnutTx()`                 | upsert 偏好（只写 `lockRoute`），再置锁                                                                                                                                                                                        |
| `PATCH /system/user/lock/unlock`     | LockFree + `@WalnutTx()`                 | 偏好行缺失 → 40401；`lockMode=security` 时密码必填（缺失 40000 `pwdRequired`），给了密码即 bcrypt 比对（失败 40000）；再解锁                                                                                                   |
| `PATCH /system/user/lock/preference` | 登录态（**非** LockFree）+ `@WalnutTx()` | 写 `lockMode` / `lockIdleSec` / `lockSecuritySec` / `lockCrossDevice` / `lockPwdHash`（wire 为请求信封、strict；解出明文后仓库侧 bcrypt）；`lockMode=security` 且既无新密码也无旧 hash → 40000；只改偏好不改 `locked`（P2-26） |

置锁/解锁的公共腿 `lockUserDeviceMainLogic`：

- `lockCrossDevice=true`：`updateLockStatusForAllDevices(userId, locked)` 更新该用户**所有**
  `sys_user_device` 行，并向该用户全部在线 monitor 发 `LOCK` / `UNLOCK` socket 事件。
- `lockCrossDevice=false`：只更新 `(userId, deviceId)` 一行，只向该设备房间发事件。
- 事务提交后写缓存：跨设备键 `SECURITY_LOCK:<userId>:global`，单设备键
  `SECURITY_LOCK:<userId>:<deviceId>`，**无 TTL**。二者不会同时存在，`checkIsLocked`
  先读全局、再读设备键。

Lock guard（`libs/guards/src/guards/lock.guard.ts`）的顺序：LockFree → 无 `req.user` 放行（未登录）→
无 deviceId 放行 → 缓存命中即判 → 未命中在 `APP:MURLOCK:LOCK_GUARD:<userId>:<deviceId>`
锁内 double-check 后调 `SysUserLockService.getLockForGuard` 回源 DB（按偏好行的
`lockCrossDevice` 选「任意设备」或「本设备」），回填缓存；锁定 → **40118**。

### 4.3 偏好写入通道与 security 模式

P2-26（2026-10-29）起新增 `PATCH /system/user/lock/preference`（登录态、非 LockFree、
`@WalnutTx()`）：wire 入参 `lockPwdHash` 是**请求信封**（Q10；R4 起 strict，见 §4.6），
服务端解出明文后由仓库写入路径 `insertOrUpdateUserLockPre` 负责 bcrypt 加盐；
`lockMode`、`lockIdleSec`、
`lockSecuritySec`、`lockCrossDevice`。`lockMode=security` 时本次必须带密码或库里已有
hash，否则 40000（`business.system.user.unLock.pwdRequired`）。端点只写偏好，不改任何
设备的 `locked` 状态。

unlock 语义随之收紧：`lockMode=security` 时 `lockPwdHash` 必填，缺失或比对失败均
40000；非 security 模式仍只在给了密码时比对。`PATCH /system/user/lock` 的 body 仍只有
`lockRoute`（置锁动作不写偏好）。端点不挂 LockFree 的原因：锁定期间不允许通过偏好端点
关掉 security 模式绕过锁屏密码。

> 与 DESIGN-ISSUES 建议的差异：条目建议「挂敏感守卫」，实现未挂 —— 该守卫的可验证方式
> 面（password/sms/mfa）在仅密码用户上不可用（P1-5 已摘除 password 通道），会让端点对
> 零配置用户恒 40000；锁屏密码本身就是解锁验证的凭据。

### 4.4 计次与退避（L1，2026-11-27）

`sys_user_lock` 新增三列（migration `1793400000000-UserLockPwdAttempts`）：
`lock_pwd_fail_count`（连续失败次数）、`lock_pwd_locked_until`（退避截止）、
`lock_pwd_updated_at`（最近设置/变更时间，**不是** bcrypt cost 版本号）。

- **共用预算**：security 模式的锁屏密码解锁与 fallback（登录口令）验证共用同一套计数 ——
  防止挑弱通道打；`default`/`idle` 的免密解锁不计数（没有可猜的凭据）。
- **曲线**：前 4 次失败只计次；第 5 次起 30s → 1m → 2m → 5m → 15m → 30m 封顶。
  唯一真源是 `apps/server/libs/identity/src/user_lock/lock-pwd-backoff.ts`（DB 只落计数与截止时间）。
- **退避期一律拒绝**（与密码对错无关）：40000 + `meta.retryAfterSec`，避免「对密码也要等」
  退化成计时侧信道；退避期被拒不计次（否则轮询会把用户永久锁死）。
- **计次写独立事务**：`recordUnlockFailure` 自开一条事务 —— 调用方随后抛 40000，请求事务
  回滚，失败次数必须留下（同一事务里写等于永远落不了库）。
- 成功解锁、fallback 成功、管理员重置三者都清零计数与退避。
- `lockPwdHash: ''` 视为**不修改**（D2）：仓库写入路径摘除空串，DTO 的 `IsNotEmpty` 也会
  拒绝；`security` 模式且既无新密码也无旧 hash → 40000。密码长度 6–64（Q4）。

### 4.5 解锁凭据分级与兜底（L1）

`locked` 只有一条写入腿（`lockUserDeviceMainLogic`），解锁凭据有三种，语义同构：

| 入口                 | 端点                                               | 说明                                                                                                                    |
| -------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 锁屏密码             | `PATCH /system/user/lock/unlock`                   | security 模式必填；bcrypt 比对 + 计次                                                                                   |
| 登录口令（fallback） | `POST /system/user/lock/verify/{start,finish}`     | 复用 OPAQUE 登录交换（`scope='unlock'` 独立缓存命名空间）；LockFree、**不** MFAFree；**不签发 token**，验证通过就地解锁 |
| 一次完整登录         | 登录漏斗（`AuthSharedService.generateAuthTokens`） | 按 `lockCrossDevice` 自动解锁（跨设备=全解，单设备=只解本台）；无锁态时不广播                                           |

fallback 细节：`verify/finish` 成功后写一枚「解锁授权」缓存
（`SECURITY:LOCK:<uid>:<did>:UNLOCK_AUTH`，60s、单次消费、设备作用域）—— 只给「响应在
网络上丢了」的客户端留一次免密重试；它与登录共用 `startLogin/finishLogin` 内核，密码永不
离开客户端。失败一律 40103（与登录同码）+ `meta.failCount/retryAfterSec`。

**与 DuplicateSignIn 的组合**：同一 `(userId, deviceId)` 已有现役 RT 时
`generateRefreshToken` 会先抛 40109，所以「同设备重新登录」不可达；方案②可达的只有
「换设备登录」或「先 signout 再登录」，两者都是真实的新凭据证明。

管理员重置（Q6）：`PUT /system/user/lock/reset/:userId`，权限 `system:user:lock:reset`
（root 短路），**非** LockFree（管理员自己被锁时不能用它给自己开后门）。只清全部
`user_device.locked` + 计次 + 锁缓存并广播 UNLOCK，**不读不碰 `lock_pwd_hash`**；
审计落 `sys_log_operate`（`user.lock.reset`）。

不变量：**I1** `locked` 只有一条写入腿；**I2** 持有有效 AT 不是解锁凭据；**I3** 登录成功
即按偏好解锁（与①同构）。

### 4.6 请求体加密信封（Q10，锁屏密码是第一个消费端点；R4 起严格）

`PATCH lock/preference`、`PATCH lock/unlock`、`PUT /system/user/device/unlock/:deviceId`
的 `lockPwdHash` 支持请求信封：`base64(JSON{ enc:'AES_256_GCM', key, iv, ct, tag })`，
`key = RSA-OAEP-SHA256(服务端 RSA 公钥, aesKey)`。服务端
`@WalnutAdminDecoratorDecryptRequest` 用 app key 私钥解出 AES key，再 AES-GCM 还原，
**把明文真的写回 `request.body`**（`@Body()` + ValidationPipe 因此拿到明文）。

- **R4 严格信封**：上述三个端点用 `@WalnutAdminDecoratorDecryptRequest(['lockPwdHash'], { strict: true })`。
  字段**非空且不是信封**（明文 / 坏信封 / 非字符串）⇒ **40011**（`WalnutAdminExceptionRsaDecryptFailed`，
  与「信封解不开」同一客户端自愈语义；不是静默透传，也不是普通 40000）。缺省 / `null` / `''`
  视为未提交（非 security 模式可不带密码）→ 放行。
- 拦截器缺省仍是**非严格**（未传 `strict` 时非信封原样透传，供存量调用 / 灰度）；锁屏三端点已全部启用严格。
  `PATCH /system/user/lock`（触发锁屏）body 只有 `lockRoute`，不挂请求解密。
- `isPostman` 跳过（含严格校验）仍保留：它只用于 Postman 调试（dev 噪声过滤，**不是安全边界**）；
  生产 `isPostman` 恒 false。
- 信封可识别但解不开 ⇒ 40011（客户端清公钥缓存 → 重拉 → 重放，自愈协议不变）。
- **签名覆盖密文**：admin 拦截器先加密再算 Sign（服务端 sign.guard 签的是网络形态的
  `req.body`）；旧顺序「先签名后加密」会让两侧原文错位、恒 40112。
- `lock_pwd_hash` 永不出现在任何响应里；`GET lock/read` 只回布尔 `lockPwdSet`（G4）。
- 目前只有 admin / desktop（复用 admin 构建）调用；admin 的 `_autoEncryptRequestData` 对非空
  `lockPwdHash` 自动加密。miniapp / mobile 没有服务端锁屏口令调用（mobile 的本机指纹锁是本地
  Keystore 门禁，不走这些端点），不依赖 native RSA；未来 native 若接入，须先具备请求字段加密能力。

### 4.7 idle 服务端兜底：本期不做（Q9 = B）

现状：`lockIdleSec` 只被客户端 `useIdle` 消费，服务端没有定时器、没有 `last_active_at`，
「空闲锁」不是安全边界（挡的是人离开工位后的顺手翻看）。

若将来要做（独立议题），设计思路：

1. `sys_user_device` 增 `last_active_at timestamptz`，由 DeviceGuard 在**受控频率**下更新
   （不是每请求一写：按 `now() - last_active_at > 1min` 才写，避免写放大）；
2. 判定放在 `getLockForGuard`：`lockMode ∈ {idle, security}` 且
   `now() - last_active_at >= lock_idle_sec` ⇒ 视同锁定，与 `user_device.locked` 做**或**
   运算，仍然走 40118 与同一条解锁执行腿（不新增「锁定真源」列）；
3. 必须先解决三个坑：后台标签页 / 媒体播放会被误判空闲（需要可见性与心跳语义参与）；
   socket 断开后 `last_active_at` 停更会让所有设备被判锁（需要心跳兜底与 grace）；
   多实例时钟偏差要求判定只用 DB `now()`。

结论：**接受现状**（客户端为主），把上面这段作为立项时的前置约束，不放进本期。

## 5. MFA（user_mfa）

### 5.1 表形态与密文列

`sys_user_mfa` 一行一个凭据（`type` ∈ `totp|webauthn`），`device_id` 松引用。
四个密文列 `select: false`：`totp_secret_ciphertext`、`webauthn_public_key`、
`phone_number_ciphertext`、`backup_codes_ciphertext`。默认查询不出，读取走仓库的显式
`addSelect` 通道：

| 方法                                               | 用途                              | 带回的密文列                                                                                 |
| -------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------- |
| `findTotpWithSecretByUserId`                       | TOTP verify（旧通道，保留）       | `totpSecretCiphertext`（且 `status=true`）                                                   |
| `findTotpWithSecretAndBackupCodesByUserId`         | TOTP + 备用码回落 verify（P3-23） | `totpSecretCiphertext` + `backupCodesCiphertext`（且 `status=true`；可选 `FOR UPDATE` 行锁） |
| `findWebauthnWithPublicKeyByUserIdAndCredentialId` | WebAuthn authenticate/verify      | `webauthnPublicKey`（且 `status=true`）                                                      |
| `findTotpWithBackupCodesByUserId`                  | 备用码列表读取                    | `backupCodesCiphertext`                                                                      |
| 其余 `findTotpByUserId` / `findWebauthnBy*`        | 状态、查重、列表                  | 无（密文列不查）                                                                             |

响应面不序列化实体：`user/me/mfa-status` 只回 `{ status, verified }`；
`SysUserMfaDTOBase` 里的密文字段仅作为 DTO 元数据基座，实际请求 DTO 只 pick
`name` / `status` / `trusted`。generate 返回的 TOTP `secret` 与 bind 返回的备用码是
**一次性的明文展示**，落库始终是密文/hash。暴露面复盘见 §8 的 P3-23。

### 5.2 TOTP 真闭环

| 步骤 | 端点                                  | 关键行为                                                                                                                                                                                                                                                                                                                                                                                            |
| ---- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 生成 | `POST /system/user/mfa/totp/generate` | 已有**启用中**的 totp 行 → 40001 DataExists；`otplib.generateSecret` + `generateURI` + QR dataURL；secret 加密后写 `AUTH:MFA:TOTP:<userId>:<deviceId>`（TTL 30 秒）；返回 `{ totpId: "<userId>,<deviceId>", secret, qrCode, account }`                                                                                                                                                              |
| 绑定 | `POST /system/user/mfa/totp/bind`     | body `{ name, code, tempTotpId }`；`tempTotpId` 必须与 token 的 `userId,deviceId` 一致；查重按 `(userId, deviceId, type=totp)`（**不看 status**）；从缓存取加密 secret，`otplib.verify`（`epochTolerance: 30`，即 ±30 秒）；成功后生成 10 枚备用码（明文返回一次，`SHA-256(固定域:userId:code)` 确定性哈希再逐项 AES-GCM 加密，写入同一 totp 行的 `backup_codes_ciphertext`）；事务提交后删缓存     |
| 验证 | `POST /system/user/mfa/totp/verify`   | body `{ trusted, code }`：6 位数字先走 TOTP；失败（或非 6 位数字）回落备用码（逐项解密哈希 + 常量时间比对，命中即移除；列表空置 `status=false`）。两条成功路径同形态：更新 `lastUsedAt` → `AuthMfaPostVerificationService.handlePostVerification`（写 `sys_user_device.trusted`、事务后写 `AUTH:MFA:VERIFIED`、轮换 RT 并回种新 `RT_JTI` cookie）。全失败统一 40000 `business.auth.verifyCodeError` |
| 启停 | `PUT /system/user/mfa/totp/status`    | 权限点 `system:user:mfa:totp:updateStatus`；按 `(userId, type=totp)` 改 `status`，无行 40401                                                                                                                                                                                                                                                                                                        |
| 解绑 | `DELETE /system/user/mfa/totp/unbind` | 按 `(userId, type=totp)` 物理删除整行；备用码随行同删（没有独立 backup_codes 行）；删除 0 行 40401；**同一事务**把 `sys_user.mfa_setup` 置 false（2026-11 F2 起，此前等 cron 收敛）                                                                                                                                                                                                                 |

备用码并入 totp 行是 phase2 §4.12 的定案：PG 的 `type` CHECK 只放行 totp/webauthn，
`varchar(8)` 也容不下 `backup_codes`。P3-23 修复后（2026-10-29）备用码校验**复用**
`POST /system/user/mfa/totp/verify`（无新路由），旧 `verifyBackupCode` 私有化为
`consumeBackupCode`；`phone_number_ciphertext` 仍无写入路径（SMS MFA 未实现，实体注释
标注预留）。**存量绑定注意**：旧实现用随机盐 `cryptoService.hash` 存备用码，校验时必然
miss；这类行无法迁移，**已绑定用户需 `unbind` 后重新 `bind`** 才能获得可用备用码。

`generate` 用「启用中的 totp 行」判重，`bind` 用「任意 totp 行」判重：`PUT status=false`
后再次 generate 会成功并缓存新 secret，但 bind 必定 40000 `alreadyBound`，必须解绑后重绑。

### 5.3 WebAuthn 形状边界

| 端点                        | 形状 / 边界                                                                                                                                                                                                                                                                                                           |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST register/options`     | body `{ name }`；`generateRegistrationOptions`：`rpName=app.name`、`rpID`/`origin` 取 env `auth.mfa.webauthn.rpId                                                                                                                                                                                                     | origin`，`authenticatorAttachment=platform`、`residentKey/userVerification=preferred`，算法 `ES256(-7)`/`RS256(-257)`，`excludeCredentials`为已有启用 webauthn 行；challenge 写`AUTH:MFA:WEBAUTN:<userId>:<deviceId>:registration`（30 秒）；返回 `{ options, deviceName }` |
| `POST register/verify`      | body `{ name, response }`；challenge 缓存缺失 40000；`verifyRegistrationResponse` 抛错统一包装 40000（P3-5）；`registrationInfo.credential` 的 `id/publicKey/counter` 落库，公钥用 `crypto.mfaKey` 加密；凭据 id 全局唯一（`uq_user_mfa_credential` partial unique），重复 40000 `alreadyBound`                       |
| `POST authenticate/options` | 无启用 webauthn 行 → 40401；`allowCredentials` 列出凭据；challenge 写 `...:authentication`（30 秒）                                                                                                                                                                                                                   |
| `POST authenticate/verify`  | body `{ trusted, response }`；challenge 缺失 40000；按 `(userId, credentialId)` + `status=true` 取行与公钥；`verifyAuthenticationResponse` 校验 origin/rpID/userVerification，失败统一 40000；成功后更新 `webauthn_counter` 与 `lastUsedAt`，删 challenge，走同一个 post-verification（trusted + MFA 缓存 + RT 轮换） |

正向注册/认证需要浏览器真实凭证，API 回归只覆盖形状与错误路径（ENDPOINTS §5 的
user_mfa/webauthn 行）。

### 5.4 auth/mfa 与 user_mfa 两套端点的分工

| 端点                                                 | 是否校验第二因子                           | 职责                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/mfa/status`                               | 否                                         | 当前用户/当前设备可用的方法：`[{ type: totp, enabled }, { type: webauthn, enabled }]`；totp 按用户、webauthn 按当前设备                                                                                                                                                                                       |
| `POST /auth/mfa/verify`                              | **否**（只消费 ticket 并检查已绑定类型数） | **P0-1（2026-12-10）起必须先消费一次性 ticket**（`AUTH:MFA:TICKET:<userId>:<deviceId>:<sessionId>`，120s，`GETDEL`；没有 ticket → 40115）；再比较 `methodsRequiredCount` 与**用户维度已启用的类型数**（跨设备按 type 去重），满足后写 `sys_user.mfa_setup=true`、设备 trusted、`AUTH:MFA:VERIFIED`，并轮换 RT |
| `POST /system/user/mfa/totp/verify`                  | 是（TOTP 码）                              | 验码成功后同一 post-verification                                                                                                                                                                                                                                                                              |
| `POST /system/user/mfa/webauthn/authenticate/verify` | 是（WebAuthn 断言）                        | 验签成功后同一 post-verification                                                                                                                                                                                                                                                                              |

因此 `/auth/mfa/verify` 不是通用第二因子输入端点，而是**首次绑定流程的收尾动作**（凭 ticket）；
新设备登录后的第二因子校验走 system 模块两个通道（TOTP / WebAuthn verify）。两条链最终都落到
同一 `handlePostVerification`（trusted 落库、`AUTH:MFA:VERIFIED`、RT revoke-and-insert、
回种新 jti cookie）。

MFA 成立判据已统一（P2-24，2026-10-29）：`getIsCurrentUserMfaVerified` 与 cron 的
`updateMfaSetupStatusForCronJob` 都按**用户 + 类型集合**计算
（`COUNT(DISTINCT type)`，totp / webauthn 各算一种，`status=true`），跨设备登记多个
webauthn 只算一种。`getCurrentUserMfaSetupStatus` 仍是「当前设备可用方法」的展示腿
（totp 按用户、webauthn 按当前设备），不参与就绪判定。

## 6. 偏好（user_preference）

`sys_user_preference` 一行一个用户，`user_id` UNIQUE。读写面：

- `GET /system/user/preference/read`：`JwtOptional` + Lock/Sign/MFA/Device/Ip Free；
  匿名或未登录时 `userId` 为空，直接返回 service 默认形态（locale `zh_CN`、
  `fontSize=14`、`colorMode=default`、`CVD=default`、`dark=false`、`layoutMode=left-menu`、
  一份带 header/tabs/breadcrumb/menu/footer 的默认 layout）。
- `PATCH /basic` / `accessibility` / `theme` / `layout`：分别 pick `[locale]`、
  `[fontSize, reducedMotion, CVD, colorMode]`、`[dark]`、`[layoutMode, layout]`；
  均为**登录态双域自助**（`@AuthenticatedOnly()`，admin / app 双 realm，仅作用于当前 `userId`），
  **不挂管理权限点**；`MePermissions` 与 `system:user:preference:update*` 权限点已移除，
  seed 菜单元素与角色授权同步清理。
- 四段共用同一条 upsert：`INSERT ... ON CONFLICT (user_id) DO UPDATE`，
  只回写本次 payload 携带的列；未给列首次插入走 DB 默认值，冲突路径保留旧值。
  因此四段 PATCH 可以并发（G4 实测：行锁自然串行，四段齐落、无丢段）。
- 空 payload 时走 `ON CONFLICT DO NOTHING`（首插语义，对齐 Mongo 版）。
- 读形态是「四段分组」而不是实体平铺：`{ basic, accessibility, theme, layout }`。
- 默认值有细微差异：service 默认 `CVD='default'`，而 DB 列默认 NULL；用户行由首插
  建立且未带 CVD 时，read 返回的 `CVD` 是 `null`。

## 7. 接口表

统一响应壳 HTTP 200 + `body.code`（成功 20000）。「守卫链」只写与默认全链不同的部分；
未列出的全局守卫照常执行。`list` 端点的请求体是分页 / 过滤 / 排序 DTO。

### 7.1 device

| 方法 / 路径                                  | 守卫链                                    | 权限点                                                   | 请求 → 响应                                                                                                                                              |
| -------------------------------------------- | ----------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST `/system/device/initial`                | Sign/JWT/CAP/Device Free + Throttle 4/60s | 无                                                       | `{ private, sr, vp, hardwareInfo, deviceInfo }` → `{ deviceId, latitude?, longitude?, countryCode? }` + DEVICE_ID cookie（body 带 `deviceName` ⇒ 40099） |
| GET `/system/device/:id`                     | 全链                                      | `system:device:read`                                     | 行 uuid → 设备行（sr/vp/geoLocation 组装回嵌套）                                                                                                         |
| POST `/system/device/list`                   | 全链                                      | `system:device:list`                                     | list DTO（`location` 走 jsonb ILIKE）→ 裁剪行                                                                                                            |
| GET `/system/device/:id/current-active-user` | 全链                                      | `[system:device:read, system:device:getCurrentUser]` AND | 行 uuid → 当前活跃用户或 `{}`                                                                                                                            |
| GET `/system/device/:id/history-users`       | 全链                                      | `[read, system:device:getHistoryUsers]` AND              | 行 uuid → `[{ id, userName, nickName, lastActiveAt }]`                                                                                                   |
| PATCH `/system/device/:id/lock`              | 全链 + `@WalnutTx()`                      | `[read, system:device:lock]` AND                         | — → `true`（DB + 缓存）                                                                                                                                  |
| PATCH `/system/device/:id/unlock`            | 全链 + `@WalnutTx()`                      | `[read, system:device:unlock]` AND                       | — → `true`                                                                                                                                               |
| PATCH `/system/device/:id/ban`               | 全链 + `@WalnutTx()`                      | `[read, system:device:ban]` AND                          | — → `true`                                                                                                                                               |
| PATCH `/system/device/:id/unban`             | 全链 + `@WalnutTx()`                      | `[read, system:device:unban]` AND                        | — → `true`                                                                                                                                               |

### 7.2 user_device

| 方法 / 路径                                       | 守卫链               | 权限点                          | 请求 → 响应                                                                                                  |
| ------------------------------------------------- | -------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| GET `/system/user/device/list`                    | 全链                 | `system:user:device:list`       | — → `{ data: [{ deviceId, deviceName, locked, lastActiveAt, deviceType, current, auth, location }], total }` |
| PUT `/system/user/device/update-name/:deviceId`   | 全链                 | `system:user:device:updateName` | `{ deviceName }` → `true`                                                                                    |
| DELETE `/system/user/device/force-quit/:deviceId` | 全链 + `@WalnutTx()` | `system:user:device:forceQuit`  | — → `true`（撤 RT）                                                                                          |
| PUT `/system/user/device/lock/:deviceId`          | 全链 + `@WalnutTx()` | `system:user:device:lock`       | `{ lockRoute? }` → `true`                                                                                    |
| PUT `/system/user/device/unlock/:deviceId`        | 全链 + `@WalnutTx()` | `system:user:device:unlock`     | `{ lockPwdHash? }` → `true`                                                                                  |

### 7.3 user_identity

| 方法 / 路径                                           | 守卫链                                                                                            | 权限点 | 请求 → 响应                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------- |
| POST `/system/user/identity/list`                     | 全链                                                                                              | 无     | `{}` → `{ data: 身份行（无 value 密文）, total }`                 |
| GET `/system/user/identity/status/:purpose`           | 全链 + `@WalnutTx()`                                                                              | 无     | purpose 枚举 → `{ password, phoneNumber, emailAddress }`          |
| POST `/system/user/identity/check/:type/:purpose`     | 全链 + OtpSendFunctionalGuard(`sendEnable`) + VisitorDeny + 动态限流                              | 无     | `{ identifier }` → `true`（恒接受，不发码时也不暴露目标是否存在） |
| POST `/system/user/identity/bind/:type/:purpose`      | 全链 + `@WalnutTx()` + 用户级 keep-one advisory lock                                              | 无     | `{ identifier, verifyCode, setAsSecurity? }` → `true`             |
| DELETE `/system/user/identity/unbind/:type/:purpose`  | 全链 + `@WalnutTx()` + Sensitive(`account_critical` / `identity_manage`) + keep-one advisory lock | 无     | — → `true`（硬删）                                                |
| PUT `/system/user/identity/update/:type/:purpose`     | 全链 + `@WalnutTx()` + Sensitive(`account_critical` / `identity_manage`) + keep-one advisory lock | 无     | 身份行部分字段 → `true`                                           |
| POST `/system/user/identity/send-code/:type/:purpose` | 全链 + `@WalnutTx()` + OtpSendFunctionalGuard(`sendEnable`) + VisitorDeny + 动态限流              | 无     | — → `true`                                                        |
| POST `/system/user/identity/verify/:type/:purpose`    | 全链 + `@WalnutTx()`                                                                              | 无     | `{ verifyCode }` → `true`                                         |
| PUT `/system/user/identity/status/:type/:purpose`     | 全链 + `@WalnutTx()` + Sensitive(`account_critical`)                                              | 无     | `{ status }` → `true`                                             |

`type` / `purpose` 由 `WalnutAdminPipeParamEnum` 校验，枚举外 40099。

**2026-12-17 复审修复**：

- `check` / `send-code` 复用 OTP 的 `sendEnable` 通道开关、防滥用 / 日预算与 visitor 拒绝，
  并挂与 OTP send 同款动态限流（tracker = `identifier:ip`）；`check` 对已绑定 / 已占用的
  标识**不发真码**但执行同形 Redis 往返以缓解计时侧信道，HTTP 层恒返回接受（`true`），
  不暴露标识是否存在或已绑定。admin 自服务发码提示改为条件式中性文案：新增
  `app.selfService.identity.codeRequested` / `app.selfService.identity.codeHint` 本地
  fallback-only locale key（尚未入 seed；待 `sys_locale` 补齐后自动切换）。
- keep-one 判据（至少保留一条可用登录身份）在 `update` / `updateStatus` / `unbind` /
  `unbindOAuth` 上共用同一把用户级 advisory xact lock，锁内重读并校验可用凭据，避免并发
  双解绑让账号零可用方式。
- `gender: null` 为受控 40000（不落库、不退化 50000）。

### 7.4 user_lock

| 方法 / 路径                          | 守卫链                                 | 权限点 | 请求 → 响应                                                                              |
| ------------------------------------ | -------------------------------------- | ------ | ---------------------------------------------------------------------------------------- |
| GET `/system/user/lock/read`         | LockFree                               | 无     | — → `{ locked, lockRoute, lockCrossDevice, lockMode, lockIdleSec, lockSecuritySec }`     |
| PATCH `/system/user/lock`            | LockFree + `@WalnutTx()`               | 无     | `{ lockRoute? }` → `true`                                                                |
| PATCH `/system/user/lock/unlock`     | LockFree + `@WalnutTx()`               | 无     | `{ lockPwdHash? }` → `true`（偏好行缺失 40401；security 模式密码必填）                   |
| PATCH `/system/user/lock/preference` | 全链（**非** LockFree）+ `@WalnutTx()` | 无     | `{ lockMode?, lockPwdHash?, lockIdleSec?, lockSecuritySec?, lockCrossDevice? }` → `true` |

read / lock / unlock 三个端点是 LockFree，因此**不能**用它们验证 Lock guard；验证锁定态
必须用非 LockFree 端点（如 `GET /auth/permissions`）。`preference` 刻意不 LockFree：
锁定期间不能免密关掉 security 模式。

### 7.5 user_mfa

| 方法 / 路径                                           | 守卫链                                 | 权限点                              | 请求 → 响应                                                |
| ----------------------------------------------------- | -------------------------------------- | ----------------------------------- | ---------------------------------------------------------- |
| POST `/system/user/mfa/totp/generate`                 | 类级 MFAFree + LockFree；`@WalnutTx()` | 无                                  | — → `{ totpId, secret, qrCode, account }`                  |
| POST `/system/user/mfa/totp/bind`                     | 同上                                   | 无                                  | `{ name, code, tempTotpId }` → `{ backupCodes }`           |
| DELETE `/system/user/mfa/totp/unbind`                 | 同上；`@WalnutTx()`                    | 无                                  | — → `true`                                                 |
| POST `/system/user/mfa/totp/verify`                   | 同上；`@WalnutTx()`                    | 无                                  | `{ trusted, code }` → `{ accessToken }` + 新 RT cookie     |
| PUT `/system/user/mfa/totp/status`                    | 同上；`@WalnutTx()`                    | `system:user:mfa:totp:updateStatus` | `{ status }` → `true`                                      |
| POST `/system/user/mfa/webauthn/register/options`     | 类级 MFAFree + LockFree                | 无                                  | `{ name }` → `{ options, deviceName }`                     |
| POST `/system/user/mfa/webauthn/register/verify`      | 同上                                   | 无                                  | `{ name, response }` → `true`                              |
| POST `/system/user/mfa/webauthn/authenticate/options` | 同上                                   | 无                                  | — → `{ options }`                                          |
| POST `/system/user/mfa/webauthn/authenticate/verify`  | 同上；`@WalnutTx()`                    | 无                                  | `{ trusted, response }` → `{ accessToken }` + 新 RT cookie |

### 7.6 user_preference

| 方法 / 路径                                   | 守卫链                                     | 权限点 | 请求 → 响应                                            |
| --------------------------------------------- | ------------------------------------------ | ------ | ------------------------------------------------------ |
| GET `/system/user/preference/read`            | JwtOptional + Lock/Sign/MFA/Device/Ip Free | 无     | — → `{ basic, accessibility, theme, layout }`          |
| PATCH `/system/user/preference/basic`         | 登录态（双域自助，无权限点）               | 无     | `{ locale }` → `true`                                  |
| PATCH `/system/user/preference/accessibility` | 登录态（双域自助，无权限点）               | 无     | `{ fontSize, reducedMotion, CVD, colorMode }` → `true` |
| PATCH `/system/user/preference/theme`         | 登录态（双域自助，无权限点）               | 无     | `{ dark }` → `true`                                    |
| PATCH `/system/user/preference/layout`        | 登录态（双域自助，无权限点）               | 无     | `{ layoutMode, layout }` → `true`                      |

## 8. 已知行为注记

以下均已在 `apps/server/apps/api/test/api/DESIGN-ISSUES.md` 登记，这里只写现状与指向：

- **P2-2（已修复）**：device lock/ban 从「只写缓存」改为 DB 事务更新 + after-commit 缓存
  双写；Device guard 缓存 miss 回源库，清 Redis 不再放行。
- **P2-3（已修复）**：`history-users` 从「只回 user 缺失行」改为返回真实绑定用户，
  按 `lastActiveAt` 降序。
- **P3-2（已修复）**：initial 重名 `device_name` 的 23505 收敛为受控 40000。
- **P3-5（已修复）**：webauthn register/verify 的 simplewebauthn 未受控异常包装为 40000。
- **P1-5（已修复）**：sensitive 的 password 通道摘除；可用方式探测改为容错。
- **P1-6（已修复）**：identity 的 `POST list` 空 DTO、bind 的 `setAsSecurity` 缺省、
  `update` 的 null 判据、`update/status` 的探测腿四簇已处理。
- **P2-12（已修复，2026-10-28）**：force-quit / admin-kick 撤 RT 之外，事务提交后按设备清
  会话 / MFA verified（`AUTH:PERMISSIONS` 设备缓存已随 P2-3 删除读写路径），旧 AT 立即失效。
- **P2-21（C 段新登记）**：device 的 lock/ban 是 read-modify-write，无行锁；并发两把状态位
  会丢更新。Device guard 缓存 miss 时用「读库时的整行快照」回填缓存，若与 lock/ban 的
  after-commit 双写交错，旧快照会覆盖新缓存，DB 的 locked/banned 在缓存无 TTL 的情况下
  可被长期遮蔽（只有下一次缓存 miss 才回源）。
- **P2-22（已修复，2026-10-29）**：删除用户只快照 `sys_user` 主行的问题随 P2-18 覆盖
  identity / preference / user_device / mfa / lock 五表；本批把 `sys_user_oauth` 绑定也
  纳入删除前快照与恢复时重放（唯一约束冲突跳过并告警）。
- **P2-24（已修复，2026-10-29）**：MFA 成立判据统一为「用户 + 类型集合」——
  `getIsCurrentUserMfaVerified` 与 cron 都用 `COUNT(DISTINCT type)`（跨设备去重），
  `getCurrentUserMfaSetupStatus` 只作当前设备可用方法展示。
- **P2-25（已修复，2026-10-29）**：`PUT update` 与 `DELETE unbind` 挂
  `account_critical` 敏感守卫（`identity_manage`，email/sms 可选），未授权返回 40119；
  `update` 不再能绕过 status 的守卫。unbind 的 keep-one 判据把 password 纳入 ——
  仅口令用户解绑 password 也 40000，不再产生无登录方式的账号。
- **P2-26（已修复，2026-10-29）**：新增 `PATCH /system/user/lock/preference` 写
  `lockMode` / `lockPwdHash` / 空闲与跨设备配置（wire 为请求信封、strict；服务端解出明文后仓库侧 bcrypt）；
  `lockMode=security` 写入需密码，unlock 时密码必填并比对。
- **P3-21（C 段新登记）—— 已修复 2026-10-28**：`system:deleted:recover:mine` 已接线，
  `POST me/recover` 与 `POST recover` 权限点解耦（后者仍带 `@HasRole` 管理角色闸）。
- **P3-23（已修复，2026-10-29）**：备用码改为「确定性哈希（固定域 + userId）→ AES-GCM
  逐项加密」存储；校验复用 `totp/verify`（TOTP 优先、备用码回落、命中即消费、一次性），
  错误统一 40000；spec 覆盖正确码 20000→二次 40000、错误码、TOTP 优先、列表递减。
  旧随机盐 HMAC 存量不可迁移 —— **需 unbind 后重新 bind**。`phone_number_ciphertext`
  仅登记确认「预留、无写入路径」，SMS MFA 未实现。
