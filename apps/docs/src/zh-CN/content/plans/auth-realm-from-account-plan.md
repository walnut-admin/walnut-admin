# 账号定 realm（K7）：realm 权威、载体中立与 admin-mobile 收敛

> **状态**：已完成 · K7a / K7b / K7c 都已完成（2026-12-14；K7c 为自动化完成，真机 / DevTools 证据待补）。K7c 已放开
> miniapp / mobile-app 的 admin realm（管理员 OTP + MFA）、补齐 MFA / 扫码允许集，并**完全移除
> `admin-mobile`**（无兼容层，不再签发，只保留审计历史值）。实现进度以仓库代码与批次记录为准。
>
> **定位**：回答四个问题：realm 为什么不能由 clientType 决定；同一次登录如何按账号定 realm；
> 管理员账号在小程序 / 手机 APP 上如何经 MFA 获得 admin realm 会话；`admin-mobile` 如何在 K7c
> 无兼容层移除。批次、验收、回滚与风险门禁都写在这里。
>
> **边界**：只写设计与批次，不改业务代码、不 commit / push。不写会腐烂的计数；需要数量时以
> 对应门禁或扫描结果为准。正文不写原始 Vue 插值语法。
>
> **前置阅读**：[路线图总览](../roadmap/index.md) ·
> [权限与认证（Auth）路线图](../roadmap/auth.md) ·
> [移动端路线图](../roadmap/mobile-app.md) ·
> [小程序路线图](../roadmap/miniapp.md) ·
> [Auth 内核重构计划](./auth-kernel-refactor-plan.md) ·
> [Auth 全链路交付路线图](./auth-full-chain-delivery-roadmap.md) ·
> [App realm 登录计划](./auth-app-realm-otp-plan.md) ·
> [自建扫码 + 本机桌面端一键登录计划](./self-built-qr-device-login-plan.md) ·
> [登录与账号域](../backend/permissions/login-account.md) ·
> [Token 与会话](../backend/permissions/token-session.md) ·
> [错误码目录](../backend/permissions/error-codes.md)。
>
> **一句话目标**：让 `admin` / `app` 成为**账号的权限域**，让 `clientType` 只描述**载体与传输能力**；
> 一个载体只维护一份客户端；管理员账号在小程序 / APP 上经 MFA 后获得 admin realm 会话，
> 不再靠新造 clientType、双构建形态或第二套权限模型。

## 0. 结论速查

| #   | 问题                        | 结论                                                                                                                               |
| --- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1   | realm 是什么                | **账号域 / 权限域**（`admin` / `app`）。它回答「这个账号属于哪套权限模型」，不回答「从哪个客户端进来」。                           |
| 2   | clientType 是什么           | **载体 / 传输形态**（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）。它只决定 RT 交付方式、签名 / CAP 能力与审计标签。 |
| 3   | 登录页让用户选 realm 吗     | **不让**。登录页只提供账号标识与登录方式；realm 由账号在服务端决定。                                                               |
| 4   | 一个载体几份客户端          | **一份**。不做「管理员包 / 用户包」双包，也不为同一载体维护两套 UI、路由或发布链。                                                 |
| 5   | realm 由谁决定              | 登录身份校验通过后读 `sys_user.realm`；会话 / AT / RT 的 realm 都写这个值。                                                        |
| 6   | K7a 做什么                  | 契约与**登录 / 会话权威**切换：realm 不再由 clientType 推导；**零用户可见变化、无 DB 迁移**。                                      |
| 7   | K7b 做什么                  | 策略 / 守卫 / 义务：`auth_client_policy` 变成 realm 感知；realm floor、MFA / CAP / Sign / Device、数据权限按账号域判定。           |
| 8   | K7c 做什么                  | 放开 miniapp / mobile-app 的 admin realm；补小程序 MFA / 扫码页；移除 admin-mobile；客户端单载体化。                               |
| 9   | K7a 前能放开 admin realm 吗 | **不能**。K7a / K7b 完成前，管理员账号在 miniapp / mobile-app 仍按现有 40137 拒绝；不得用前端旁路或测试开关在生产绕过。            |
| 10  | 小程序扫码什么时候可用      | **K7c 之后**。扫码页、确认页、端点允许集与 MFA 前置都属于 K7c；K7a / K7b 不提供小程序扫 admin-web 二维码的能力。                   |

> **口径钉死**：K7a 前不放开 miniapp / mobile-app 的 admin realm。小程序扫码是 K7c 后能力，
> 不是 K7a 的验收项，也不是 K7b 的预埋 UI。任何「先做扫码页、等 K7 再接」的实现都属于提前开工。

## 1. 背景：为什么 realm 不能由 clientType 决定

### 1.1 两个维度必须分开

| 维度         | 回答的问题                                   | 取值                                                                                  | 谁决定                         |
| ------------ | -------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------ |
| `realm`      | 这个账号属于哪套权限模型 / 角色轴 / 数据边界 | `admin` / `app`                                                                       | 账号（`sys_user.realm`）       |
| `clientType` | 请求从什么载体、以什么传输能力进来           | `admin-web` / `admin-desktop` / `mobile-app` / `miniapp`（K7c 前另有 `admin-mobile`） | 客户端形态（服务端签发并核验） |
| `deviceId`   | 请求来自哪台设备                             | 服务端签发的设备标识                                                                  | 设备登记 / 验证                |

realm 与 clientType 是**正交**的。把 realm 做成 clientType 的属性，等价于规定「手机只能登录用户账号、
小程序只能登录用户账号」；这与「一个载体一份客户端」「管理员也可能用手机处理事务」直接冲突。

### 1.2 当前实现为什么撑不住目标形态

当前登录入口沿用了「先由 clientType 推导 realm，再要求账号 realm 与入口 realm 相等」的过渡模型：

- `packages/platform-any/contract/src/client.ts` 的 `getRealmByClientType` 维护
  `CLIENT_TYPE_REALM_MAP`，把每个 clientType 硬映射到一个 realm；
- `apps/server/libs/auth/src/modules/client/client-context.ts` 解析请求时直接把
  `realm: getRealmByClientType(clientType)` 放进端上下文；
- `apps/server/libs/auth/src/modules/admission/auth-policy.service.ts` 的
  `assertLoginEntryRealm` 在身份解析点比较 `user.realm` 与入口 realm，不一致抛 **40137**；
- `apps/server/libs/auth/src/modules/shared/shared.service.ts` 的 `generateAuthTokens` 再用
  `assertLoginIdentity` 做纵深比较，不一致抛 40121。

这套模型在「一个 clientType 只服务一个 realm」时是自洽的，但目标形态要求：

1. `miniapp` 既能登录 app 账号，也能在管理员账号登录后成为 admin realm 客户端；
2. `mobile-app` 同一个安装包既能登录 app 账号，也能登录管理员账号；
3. 不再为「管理员手机端」维护第二个 clientType（`admin-mobile`）和第二个构建目标。

只要 realm 仍由 clientType 决定，上述三条就都无法成立；继续加 `admin-mobile` 只是在复制第二套
载体、策略、签名通道与发布链，正是 [路线图总览](../roadmap/index.md) 明确要避免的「双包 / 双客户端」。

### 1.3 现有数据面已经存了 user.realm，不需要新列

K7a 之所以能做到**无 DB 迁移**，是因为权威数据已经落库：

| 层         | 已存字段                                                       | 证据                                                                       |
| ---------- | -------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 用户       | `sys_user.realm`（`admin` / `app`，带 `ck_sys_user_realm`）    | `apps/server/libs/identity/src/user/entity/user.entity.ts`                 |
| AT claims  | `realm` + `ct`（还有 `sid` / `av`）                            | `generateJwtAccessToken` 调用点与 JWT 校验链                               |
| Redis 会话 | `realm` + `clientType` + 绝对上限                              | `apps/server/libs/auth/src/modules/session/session.service.ts`             |
| RT 行      | `realm` + `client_type`（`ck_rt_realm` / `ck_rt_client_type`） | `apps/server/libs/auth/src/modules/refresh/entity/refresh-token.entity.ts` |
| 审计       | `realm` + `client_type` 分列                                   | `sys_log_auth` 与 `AuthAuditService`                                       |

所以 K7a 不需要加列、不需要回填，只需要把**写入来源**从「入口推导值」切换为「账号权威值」，
并把读侧的「clientType 推导 realm 必须等于行 realm」这类一致性检查改成「AT / 会话 / RT 的 realm 必须相等」。

### 1.4 真正的 blocker 是推导式一致性检查

| 位置                                                         | 现在的行为                                                                                                      | 目标                                                                                     |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `access-payload.validator.ts`                                | `evaluateIdentityConsistency` 计算 `derivedRealm = getRealmByClientType(session.clientType)`，再与行 realm 比较 | 只比较 AT realm 与 session realm；clientType 只比较相等或 shareToken 放宽                |
| `refresh.shared.service.ts`                                  | 刷新时用 RT 行 `client_type` 推导 realm，与行 `realm` 比较                                                      | RT 行 `realm` 是签发快照；与当前用户 realm 不一致则撤销会话 / 要求重登                   |
| `client-policy.service.ts` / `client-policy.repo.service.ts` | `loadRows` / `findByRealm` / `applyRealmFloor` / 缓存键都用 `getRealmByClientType` 推导                         | 策略解析显式接收 `(realm, clientType)`；`auth_client_policy` 增加 realm 维度             |
| `session-maintenance.basic.repository.ts`                    | `CASE rt.client_type WHEN ... THEN 'app' / 'admin'` 推导期望 realm                                              | 只比较 `rt.realm <> u.realm`；不再按 clientType 推导                                     |
| `auth-policy.service.ts` 的 native CAP 分支                  | native 免 CAP 的 realm floor 限定 `declaredRealm === app`                                                       | realm floor 按**会话 / 账号 realm** 判定；admin native 走带 owner / expiresAt 的等价门禁 |
| `auth_client_policy`                                         | 唯一键只有 `client_type`，一行只能表达一个 realm                                                                | 增加 `realm` 维度；同一 clientType 可以分别有 admin / app 策略行                         |
| `apps/mobile-app`                                            | 构建期 `VITE_MOBILE_APP_TARGET` 产出 `admin-mobile` / `mobile-app` 两种包                                       | 只产出 `mobile-app` 一种包；admin realm 由账号决定                                       |

这些检查在 K7a / K7b 分批处理：K7a 先切登录与会话权威，K7b 再切策略 / 守卫 / 义务，K7c 才放开账号。

## 2. 目标模型与不变量

### 2.1 三维身份

| 维度         | 目标语义                                                            | 禁止                                           |
| ------------ | ------------------------------------------------------------------- | ---------------------------------------------- |
| `realm`      | 账号的权限域；会话 / AT / RT 的 realm 始终等于 `sys_user.realm`     | 由 clientType 推导；由登录页选择；由客户端自报 |
| `clientType` | 载体与传输能力；决定 cookie / body RT、签名通道、CAP 能力、审计标签 | 决定账号域；决定权限模型；按 realm 拆成两个值  |
| `deviceId`   | 设备维度；服务端签发，用于设备策略与签名绑定                        | 由客户端随意生成后当身份；跨会话复用绕设备策略 |

### 2.2 不变量

1. **I1 账号权威**：登录成功后，`session.realm = AT.realm = RT.realm = user.realm`。
2. **I2 载体中立**：clientType 只描述传输 / 能力，不参与「这个账号是 admin 还是 app」的判定。
3. **I3 不可选择**：登录页不提供 realm 选择器；同一账号不能通过换登录入口改变自己的 realm。
4. **I4 单载体单客户端**：一个载体一份客户端；不按 realm 拆包，不为 admin-mobile 保留第二套发布链。
5. **I5 管理员原生强制 MFA**：admin realm 在 miniapp / mobile-app 上必须完成 MFA（TOTP / 备用码），
   未完成 MFA 不签发 AT / RT，不建立可用会话。
6. **I6 原生 CAP 等价门禁**：原生端没有 cap.js；admin native 的 CAP 义务用「设备已验证 + 风险评分 +
   请求签名 + MFA」作为等价门禁，登记**带 owner / expiresAt 的短期限例外**；不得按 app 档位直接免 CAP。
7. **I7 失败关闭**：admin realm 在策略读取失败、行停用、字段缺失 / 非法、设备未验证、风险命中时
   一律拒绝或升级验证，不静默回落到 app 默认档位。
8. **I8 realm 变更失效会话**：账号 realm 变更必须撤销既有会话（或至少阻止刷新并要求重登），
   不允许旧 realm 的 AT 在 TTL 内继续使用。
9. **I9 授权与数据权限只看账号**：Permission / Role / 数据权限 / RLS 由用户身份、角色与 realm 决定，
   不因 clientType 变化而扩大或缩小。
10. **I10 跨 realm 边界不变**：app 账号永远不能获得 admin realm 会话；app 账号不能确认 admin-web 二维码。
    管理员账号在小程序 / APP 上获得的是 admin realm 会话，不是「跨 realm 桥接」。

### 2.3 登录通道矩阵

> 判据是「通道能服务哪个 realm」，不是「clientType 属于哪个 realm」。矩阵由 contract 常量与
> 服务端 metadata 共同表达；端侧只声明自己具备哪些传输能力。

| 登录 / 验证通道               | admin realm | app realm | 允许的载体（K7c 目标）                                                        | 备注                                                            |
| ----------------------------- | ----------- | --------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 手机 OTP                      | 是          | 是        | admin-web / admin-desktop；miniapp / mobile-app（管理员需 MFA）               | 同一端点、同一 DTO；realm 由账号决定                            |
| 邮箱 OTP                      | 是          | 是        | 同上                                                                          | 同上                                                            |
| OPAQUE（admin 口令）          | 是          | 否        | admin-web / admin-desktop                                                     | 小程序 / 原生 OPAQUE 另立批次（WASM / 包体风险），不在 K7c 承诺 |
| app 账号密码                  | 否          | 是        | miniapp / mobile-app                                                          | 只服务 app realm；不得被管理员账号复用                          |
| 微信 openid（基础能力）       | 否          | 是        | miniapp                                                                       | 默认关闭；高级生态已取消                                        |
| Google / GitHub / Gitee OAuth | 是          | 否        | admin-web                                                                     | 既有 admin 登录方式，保持现状                                   |
| 自建扫码确认（admin-web）     | 是          | 否        | admin-desktop / admin-web 第二会话；K7c 起 miniapp / mobile-app（admin 会话） | 确认端必须持有 admin realm 会话；app 账号不能确认 admin-web     |
| 桌面快捷登录                  | 是          | 否        | admin-desktop                                                                 | 设备密钥 + 原生确认；app realm 不进入桌面壳                     |
| TOTP / 备用码                 | 是          | 否        | 任意 admin 会话载体（含 K7c 的 miniapp / mobile-app）                         | 管理员 MFA 因子；app realm 不要求                               |
| 设备登记 / 风险 / 签名        | 是          | 是        | 所有原生载体                                                                  | 传输能力，不决定 realm                                          |

**矩阵的读法**：

- 管理员账号在 miniapp / mobile-app 上只能走「OTP + MFA」；app 账号仍走「OTP / 密码」。
- 管理员账号在小程序上**不能**用 app 账号密码通道，也不能用 OPAQUE（K7c 阶段）；OPAQUE 另立批次。
- 同一张登录页不出现 realm 选择；登录后由服务端返回的会话 realm 决定进入哪套权限模型。

### 2.4 载体与 realm 的组合

| 载体           | clientType      | 可承载 realm（K7c 目标） | 说明                                                               |
| -------------- | --------------- | ------------------------ | ------------------------------------------------------------------ |
| 浏览器端       | `admin-web`     | admin                    | 现有 admin 站点；C 端 Web 暂不做                                   |
| 桌面端         | `admin-desktop` | admin                    | Electron 壳；扫码 / 快捷登录确认端                                 |
| 移动端         | `mobile-app`    | admin / app              | **一个安装包**；登录后按账号进入 admin 或 app 权限模型             |
| 小程序         | `miniapp`       | admin / app              | 一个微信小程序；管理员账号登录后成为 admin realm 客户端（K7c）     |
| 管理员手机 APP | `admin-mobile`  | admin                    | **K7c 完全移除**；不再作为载体、不再作为小程序管理员登录的替代路径 |

### 2.5 登录判定顺序（目标形态）

1. 解析请求的 **clientType 传输事实**：是否浏览器、RT 交付方式、是否支持原生签名 / CAP / OPAQUE；
   **不解析 realm**。
2. 执行登录方式对应的身份校验（OTP / OPAQUE / app 密码 / openid / OAuth）。
3. 读取 `sys_user.realm`（自动注册的新用户按通道的默认域写入，仍由服务端决定）。
4. 校验「通道 × realm」矩阵：该通道是否允许服务该账号域；不允许时按现有错误码语义拒绝
   （K7a 保留 40137，避免用户可见变化）。
5. 若为 admin realm 且载体为原生端（miniapp / mobile-app）：进入 MFA 前置，未完成 MFA 不签发会话。
6. 若为 admin native：核对 CAP 等价门禁（设备已验证 + 风险评分 + 请求签名 + MFA）与该例外的
   owner / expiresAt；任一条件不满足则拒绝或要求升级验证，不回落到 app 档位。
7. 签发会话：`session.realm = user.realm`，AT claim `realm = user.realm`，RT 行
   `realm = user.realm`，clientType 仍为实际载体。
8. 后续请求由端点 metadata 校验「会话 realm 是否在允许域」与「clientType 是否在允许集」；
   两者分开判定，不再互相推导。

## 3. 用户已拍板决策（原样记录）

> 以下 6 条即 K7 的拍板口径：前 4 条是方向性决策，后 2 条是执行性约束。后续批次不得改写语义；
> 如需调整，必须先改本节并说明影响面。

1. **realm / clientType**：realm 是账号权限域，clientType 是载体/传输形态；登录页不让用户选 realm；
   一个载体一份客户端，不做双包。
2. **管理员账号在小程序/APP 登录**：**强制 MFA**；小程序先补 TOTP/备用码验证页，MFA 页完成前不
   放开 admin 登录。
3. **原生端没有 cap.js**：管理员在 native 的 CAP 义务用「设备已验证 + 风险评分 + 请求签名 + MFA」
   作为等价门禁，登记**带 owner/expiresAt 的短期限例外**；不得按 app 档位直接免 CAP。
4. **手机 APP**：**admin-mobile 完全移除，不做兼容层/老会话兼容**；统一使用 `mobile-app`
   clientType。开发阶段直接删，不保留过渡。
5. **小程序管理员密码**：**先 OTP + MFA；OPAQUE 另立批次**（WASM/包体风险）。
6. **分三段**：K7a 契约+登录/会话权威（零用户可见变化、无 DB 迁移）→ K7b 策略/守卫/义务
   （realm floor、MFA/CAP/sign/device、数据权限）→ K7c 放开 miniapp/mobile-app 的 admin realm、
   补小程序 MFA/扫码页、移除 admin-mobile、客户端单载体化。

## 4. 批次总览

| 批次 | 主题                                                               | 用户可见变化                         | DB 迁移                                  | 依赖                                                   | 退出条件                                                                   |
| ---- | ------------------------------------------------------------------ | ------------------------------------ | ---------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------- |
| K7a  | 契约 + 登录 / 会话权威：realm 从账号来，clientType 只做传输        | 无（登录页、错误码、响应形状都不变） | 无                                       | K0–K6、B2–B4、Q1 / Q3、T（真实测试底座）               | AT / 会话 / RT 三方 realm 一致；既有端全绿；drift spec 通过                |
| K7b  | 策略 / 守卫 / 义务：realm 感知策略、realm floor、MFA / CAP / 签名  | 对 admin-web / admin-desktop 无变化  | 有：`auth_client_policy` 增加 realm 维度 | K7a                                                    | 策略与守卫按账号 realm 判定；admin native 门禁关闭时仍 40137；数据权限回归 |
| K7c  | 放开 admin realm、补小程序 MFA / 扫码、移除 admin-mobile、单客户端 | 有：管理员可用 miniapp / mobile-app  | 有：admin-mobile 清理 + 策略行启停       | K7a、K7b、小程序 MFA / 扫码页、mobile-app 单客户端改造 | 管理员 OTP + MFA 登录、扫码确认、app realm 零回归、admin-mobile 全链移除   |

> 批次顺序是硬约束：**K7a → K7b → K7c**。K7b 的 admin native 门禁默认关闭；K7c 才打开并删除开关。
> 不允许把 K7b 的「策略表 realm 化」与 K7c 的「放开登录」合并成一个不可评审的变更。

## 5. K7a · 契约 + 登录 / 会话权威

### 5.1 目标

把「realm 由 clientType 推导」切换为「realm 由账号决定」，同时保持**零用户可见变化**：

- 登录页、错误码文案、响应体形状、cookie / body RT 交付方式都不变；
- admin-web / admin-desktop / 现有 mobile-app app 形态 / 现有 miniapp app 形态全部零回归；
- 管理员账号在 miniapp / mobile-app 上仍被 40137 拒绝（K7a 不放开）；
- 不新增表、不加列、不回填数据。

### 5.2 范围

#### A. 契约：realm 不再是 clientType 的属性

- 在 `packages/platform-any/contract/src/client.ts` 增加**载体画像** `IWalnutAdminClientProfile` /
  `CLIENT_PROFILES`：声明 RT 交付（cookie / body）、CAP 能力（`cap-js` / 无）、签名通道
  （browser / session）、MFA / QR 能力、`allowedRealms` 与 `registrationRealm`。K7a 的
  `allowedRealms` 仍保持历史的单域（admin 端只承载 admin、app 端只承载 app）；K7b 只准备策略与
  门禁，K7c 才扩为双域。
- 现有 `CLIENT_TYPE_REALM_MAP` / `getRealmByClientType` 降级为显式 **legacy** 导出，只允许
  「注册默认值 / 策略表历史解释 / 迁移 parity / 测试」使用；登录、会话、刷新、守卫、维护任务禁止调用。
- 新增「登录通道 × realm」常量 `LOGIN_CHANNEL_ALLOWED_REALMS`（OTP 双域、OPAQUE admin、app 密码 app、
  openid app、扫码 admin、桌面快捷登录 admin），并用 `getRegistrationRealm` /
  `assertCarrierAllowsRealm` / `assertChannelAllowsRealm` 收口注册默认值与拒绝信号。
- 契约快照测试更新；新增 drift spec 断言 legacy 映射不出现在权威路径。

#### B. 登录：身份解析点改为「通道是否支持账号 realm」

- `client-context.ts` 的 `IWalnutAdminClientContext` 去掉 `realm` 字段，只保留
  `clientType` / `isBrowser` / `declared`；`resolveClientTransportFacts` 不再计算 realm。
- `auth-policy.service.ts`：
  - `assertLoginEntryRealm` 的判据从「`user.realm === getRealmByClientType(clientType)`」改为
    「该 clientType 的登录通道矩阵是否允许 `user.realm`」；
  - K7a 的矩阵仍保持现有允许集，因此管理员在 miniapp / mobile-app 仍得到 40137，app 账号在
    admin-web 仍被拒绝；错误码与文案不变；
  - `assertLoginIdentity`（`generateAuthTokens` 的纵深断言）改为同一矩阵判定；不再比较入口 realm。
- 自动注册的新用户：按通道允许的 realm 写入 `sys_user.realm`；K7a 仍由服务端决定，不由客户端选择。
  现有行为（miniapp / mobile-app 新用户为 app）保持不变。

#### C. 会话 / AT / RT：三方 realm 都写账号权威值

- `shared.service.ts` 的 `generateAuthTokens`：`userRealm` 取登录 payload 中的用户 realm（必须来自
  用户实体），写会话、AT claims、RT 行；clientType 仍取传输事实。
- `session.service.ts` 创建会话时显式写 `realm: userRealm`；不再从 clientContext 取 realm。
- RT 行 `realm` 与 `client_type` 分别写入；`ck_rt_realm` / `ck_rt_client_type` 不变。
- AT claims 的 `realm` / `ct` 保持现有形状，端侧无需改动。
- 审计继续分列 `realm` 与 `client_type`，不合并成一个字段。

#### D. 读侧一致性：只比较 realm 与 realm

- `access-payload.validator.ts`：
  - 删除 `derivedRealm` / `realmMismatch` 的 clientType 推导；
  - `realmFacts.consistent` 只要求 AT realm 与 session realm 相等；
  - clientType 仍要求相等，`shareToken` 只放宽同 realm 的 clientType 不一致；跨 realm 永远不一致。
- `refresh.shared.service.ts`：
  - 删除「RT 行 client_type 推导 realm 与行 realm 比较」；
  - RT 行 realm 是签发快照；刷新时若当前 `sys_user.realm` 与行 realm 不一致，撤销该会话并要求重登；
  - 轮换保持行 realm / client_type 不变，不因为一次刷新改写域。
- `session.service.ts` / `session-management.service.ts`：会话列表的 realm 取行值，不从 clientType 推导。
- `session-orphan.purge.service.ts` 与维护任务：K7a 直接删除 `CASE rt.client_type` 的 realm 推导，
  只比较 `rt.realm <> u.realm`；未知 clientType 单独分类。K7b 只做合成行回归与 dry-run 验收，
  不再保留推导式清理 SQL（见 §9.1 风险 2）。

#### E. realm 变更失效

- 账号 realm 变更时撤销该用户全部会话（复用现有撤销 / `authzVersion` 递增路径）。
- 若当前用户更新路径没有该钩子，K7a 在用户 realm 变更处补一个最小、可审计的会话撤销；
  不允许「旧 realm AT 在 TTL 内继续使用」。
- 刷新侧再做一次兜底：行 realm 与当前用户 realm 不一致时拒绝并撤销。

#### F. 测试与 drift spec

- 新增 `realm-authority.drift.spec.ts`（与既有 `realm-decision-source.drift.spec.ts` 互补；
  前者管 `getRealmByClientType` 使用点，后者管 4012x 抛出点）：
  - 登录 / 会话 / 刷新 / 守卫 / 维护路径不得调用 `getRealmByClientType`；
  - `session.realm` / `AT.realm` / `RT.realm` 的赋值来源必须是用户 realm；
  - 不得新增「clientType → realm」分支；
  - K7a 的登录通道矩阵与 contract 常量一致。
- 契约快照、OpenAPI、i18n 与错误码快照只允许出现**预期的** diff；不得新增用户可见错误码。

### 5.3 不做

- 不加 `auth_client_policy.realm` 列（K7b 做）。
- 不放开 miniapp / mobile-app 的 admin realm。
- 不移除 `admin-mobile`（K7c 做）。
- 不新增 / 删除登录方式。
- 不改登录页、不改错误码文案、不改 RT 交付方式。
- 不写扫码页、不写 MFA 页（K7c 做）。

### 5.4 依赖

- K0–K6 已完成（`AuthContext` / `RealmGuard` / `AuthPolicyService` 已是唯一准入路径）。
- B2–B4 已完成（app realm OTP / 小程序 UI / app 密码）。
- Q1 / Q3 已完成（扫码端点与审计）；H / D 主路径已完成（桌面快捷登录）。
- T 真实测试底座可用；真实 HTTP + 测试 PG / Redis 是验收前提。

### 5.5 验收

| 类别     | 判据                                                                                                                    |
| -------- | ----------------------------------------------------------------------------------------------------------------------- |
| 权威性   | 真实 HTTP 登录后：`sys_user.realm` = 会话 realm = AT `realm` = RT 行 `realm`；admin / app 两种账号都成立                |
| 零回归   | admin-web、admin-desktop、miniapp（app）、mobile-app（app）、admin-mobile（admin）既有登录 / 刷新 / 踢人 / 绝对过期全绿 |
| 边界     | 管理员账号在 miniapp / mobile-app 仍 40137；app 账号在 admin-web / admin-desktop 仍被拒绝；错误码与文案不变             |
| 读侧     | AT × 会话 × RT 的 realm 一致；clientType 不一致仍按 shareToken 规则处理；跨 realm 永远拒绝                              |
| 刷新     | 轮换不改 realm / clientType；用户 realm 变更后刷新被拒绝且会话撤销                                                      |
| 维护     | 维护任务删除 `CASE rt.client_type` 推导；现有数据 dry-run 不误报；只比较行 realm 与用户 realm                           |
| 静态     | drift spec 通过；contract 快照 diff 可解释；OpenAPI 无非预期变化；无新增 DB 迁移                                        |
| 测试层级 | unit + integration + server-e2e 真实链路；不得用 mock 替代认证链                                                        |

### 5.6 回滚

- 无 DB 迁移，直接部署上一版即可。
- AT / RT 形状未变，旧 token 仍可读；回滚后按旧推导逻辑继续工作。
- 若发现读侧一致性误杀，可临时把「realm 推导检查」降为 observe（仅日志）一个发布周期；
  不得把 40137 放宽成放行。
- 回滚不涉及数据修复；若已有 realm 变更导致的会话撤销，用户重登即可。

### 5.7 风险

| 风险                       | 说明                                                                | 处置                                                                     |
| -------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 旧数据不一致               | 历史 RT / 会话行可能由旧推导写入，行 realm 与 clientType 推导不一致 | 上线前 dry-run 扫描；有异常行先由维护任务报告并人工确认，不静默删除      |
| 读侧误杀                   | 去掉推导检查后，旧行可能被新规则接受或拒绝                          | AT / 会话 / RT 三方断言 + 真实 e2e；先 observe 后 enforce（仅 K7a 读侧） |
| 自动注册写错域             | 新用户注册时把入口域当成账号域                                      | 注册路径显式写 realm；测试覆盖 admin / app 两种通道                      |
| 刷新快照与用户变更冲突     | 用户 realm 变更后旧 RT 仍可刷新                                     | 刷新时比对当前用户 realm；不一致撤销并重登                               |
| 契约 legacy 映射被重新使用 | 后续代码图省事继续 `getRealmByClientType`                           | drift spec 禁止；K7b 策略迁移后删除调用；K7c 删除导出                    |

> **实现说明注记（2026-12-14）**：上表末行写的是原设计目标，K7c 实际**未删除** legacy 映射——
> `getRealmByClientType` 仍从 `@walnut/contract` 导出并在 JSDoc 标 `@deprecated`；
> `CLIENT_TYPE_REALM_MAP` 保留为 `packages/platform-any/contract/src/client.ts` 的模块内私有常量
> （不再对外导出，仅供 `getRealmByClientType` 使用）。`realm-authority.drift.spec.ts` 的 allowlist
> 约束 `getRealmByClientType` 只允许用于注册默认 / 历史解释 / 策略面（诊断 / 管理）/ 匿名入口与匿名
> 审计回退 / 测试；登录、会话、刷新、守卫、维护等决策链新增使用即红。realm 权威仍以账号
> `user.realm` / AT `realm` 为准。

### 5.8 K7a 实施记录（已完成，2026-12-14）

> 本段只记录**本批实际落地范围与测试**。K7a 已完成：security / integration / e2e 套件绿
> （2026-12-14 全量证据见文末「2026-12-14 K7c 独立复审与修复」）。状态以 §11 为准。

**已落地**

- contract：`CLIENT_PROFILES`（RT 通道 / CAP / 签名 / MFA / QR / `allowedRealms` /
  `registrationRealm`）、`LOGIN_CHANNEL_ALLOWED_REALMS`、`getClientProfile` /
  `getRegistrationRealm` / `assertCarrierAllowsRealm` / `assertChannelAllowsRealm`；
  `getRealmByClientType` 保留并标 `@deprecated`（只允许注册默认 / 历史解释 / 策略面 / 测试）。
- 类型收口：删除 `IWalnutAdminClientContext.realm`、`IWalnutAdminAuthDeclarationFacts.derivedRealm`、
  `IWalnutAdminAuthRealmFacts.derivedRealm`；`derivedRealm` / `realmMismatch` 从 JWT / 刷新决策中移除。
- 登录：OTP 已有账号按「载体允许域 + OTP 通道」判定；新账号按 `getRegistrationRealm` 建号；
  app-password（app-only）、wechat（app-only）、OAuth（admin-only 常量）改用通道矩阵。
- 会话 / 刷新：`generateAuthTokens` 的会话 realm 只取 payload（账号签发快照），保留载体纵深断言；
  `evaluateIdentityConsistency` / `evaluateRefresh` 比较 realm / ct **且**校验
  `(realm, clientType)` 命中载体矩阵；QR / device exchange 不再推导 realm。
- 维护与数据权限：删除 `CASE rt.client_type`，只比较 `rt.realm <> u.realm`；删除
  `client_realm_mismatch`；`getDataScope` 不再用 clientType 否决账号域。

**测试**

- `packages/platform-any/contract/src/client.test.ts`：载体画像 / 通道矩阵 / 断言矩阵；
- `login-realm.golden.spec.ts`：五端登录 golden（admin 端 × OTP/OPAQUE/OAuth/QR；app 端 ×
  OTP/APP_PASSWORD/WECHAT；交叉 40137）；
- `access-payload.validator.spec.ts` / `jwt-access.strategy.spec.ts` / `refresh.reuse.spec.ts`：
  admin×miniapp、app×admin-mobile 等非法载体组合 40121；合法组合（admin-web+admin /
  miniapp+app）通过；token/session realm 不一致仍 40121；
- `session-maintenance.*.spec.ts`：admin×miniapp 行不被判 legacy，分类只保留 user realm 判据；
- `rbac-authorization.provider.spec.ts`：admin×miniapp 数据权限不再被 ct 否决；
- `realm-authority.drift.spec.ts`：登记 `getRealmByClientType` 允许使用点，决策文件新增使用即红。

**完成情况**

- 契约 / 登录 / 会话 / 维护 / 数据权限已切账号 realm；security / integration 套件绿，
  e2e 已确认（六模式，见文末 2026-12-14 证据）。
- `getRealmByClientType` 的策略面使用已在 K7b 收紧为 `(realm, clientType)` 显式策略；
  drift spec allowlist 继续守住剩余历史解释点。

## 6. K7b · 策略 / 守卫 / 义务

### 6.1 目标

把「策略、守卫、义务」从「按 clientType 推导 realm」切换到「按账号 realm + 载体能力」判定，
为 K7c 放开 admin native 做好准备，但**K7b 本身不放开**：

- `auth_client_policy` 能表达同一 clientType 在 admin / app 两个域下的不同档位；
- realm floor 由账号 realm 决定，admin native 不得被 app 默认档位降级；
- MFA / CAP / Sign / Device 义务按「会话 realm + clientType 能力」计算；
- 数据权限与 RLS 不因 clientType 变化；
- admin native 的 CAP 等价门禁具备 owner / expiresAt 的短期限例外；
- 生产默认关闭 admin native 登录（gate off），e2e 可显式打开验证。

### 6.2 范围

#### A. 策略表 realm 化（DB 迁移）

- `auth_client_policy` 增加 `realm` 列（`admin` / `app`，带 CHECK），唯一键从 `client_type`
  改为 `(realm, client_type)`；`version` 乐观锁保留。
- 迁移回填：既有行按**当时的 legacy 映射**回填 realm（admin-web / admin-desktop / admin-mobile → admin，
  miniapp / mobile-app → app）；回填只发生一次，迁移后 legacy 映射不再参与运行期判定。
- 种子：为 `(admin, miniapp)` / `(admin, mobile-app)` 建行，但 **`status=false`**；K7c 才启用。
  `(app, miniapp)` / `(app, mobile-app)` 保持现有行；admin-web / admin-desktop 行不变。
- admin native 行的默认值：`require_device=true`、`require_sign=true`、`require_mfa=true`；
  `require_cap` 不得作为「免 CAP」依据（见 §6.3）。
- DOWN：删除新增 realm 列与新唯一键，恢复 `client_type` 唯一；admin-mobile 行在 K7c 前仍存在，
  DOWN 不删业务数据。迁移与 `client-policy-seed.parity.spec.ts` 的 `// -- row:` 真源同步。

#### B. 策略解析与 realm floor

- `AuthClientPolicyService.resolve(realm, clientType)`：显式接收账号 realm；缓存键
  `${realm}:${clientType}`；`loadRows` 只读 `(realm, clientType)` 行与同 realm 行，不再推导。
- `createDefaultClientPolicy(realm, clientType)`：默认值按 realm 决定；admin native 的默认
  `requireMfa=true`、`requireDevice=true`、`requireSign=true`，且不能被「缺失行」回落到 app 默认。
- `applyRealmFloor`：以策略行的 `realm` 过滤，不再用 `getRealmByClientType`；floor 只能收紧，
  不能放宽。admin realm 的 floor 至少包含 MFA / Device / Sign；app realm 保持既有基线。
- 策略读取失败 / 行 `status=false` / 字段非法：admin realm 按**最严档位**处理（MFA + Device +
  Sign；CAP 按等价门禁或拒绝），app realm 保持既有行为。`sources` 继续暴露 `row` / `env` /
  `default` / `invalid`，运维能看出降档来源。
- 策略管理 API / 诊断：按 `(realm, clientType)` 展示，不再把 clientType 当 realm；admin-mobile 行
  在 K7c 删除。

#### C. 守卫与义务

- `RealmGuard` / `AuthPolicyService`：
  - 端点 metadata 的 `realms` 与 `clientTypes` 分开校验；`session.realm` 是唯一账号域事实；
  - `clientType` 只用于能力（CAP / Sign / Device / RT 交付）与允许集；
  - 禁止新增「clientType === X 就按 admin / app 档位」的短路。
- MFA 义务：admin realm 在 miniapp / mobile-app 上恒为必需；登录第一因子通过后只发 MFA ticket，
  不建可用会话；MFA 完成后才签发 AT / RT。app realm 不新增 MFA 要求。
- Device 义务：admin native 必须设备已验证；设备未验证时拒绝，不因 app 策略 `require_device=false` 放宽。
- Sign 义务：admin native 的业务请求必须走 native 签名；登录入口按现有 native 预认证规则，
  登录后的请求不得 SignFree。签名通道由 AT `ct` 决定，不由请求头自报。
- CAP 义务：见 §6.3。admin native 不得按 app 的 `require_cap=false` 直接跳过；策略读取失败时
  fail-closed（要求 CAP 或拒绝），不回落到「免 CAP」。
- 登录入口 gate：新增服务端开关（例如 `AUTH_ADMIN_REALM_NATIVE`），默认关闭；关闭时
  miniapp / mobile-app 的 admin 账号仍 40137，与 K7a 一致；e2e 显式打开验证全链。K7c 删除该开关。

#### D. 数据权限与授权

- 审计 `AuthorizationProvider` / `PermissionMatcher` / data-scope / RLS 路径中的 clientType 分支：
  授权与数据范围只由用户、角色、realm 决定；clientType 不得扩大或缩小数据范围。
- admin 会话在 native 上获得与 admin-web 相同的角色轴 / 菜单 / 数据权限；不得因 clientType 变成
  app-user 或 visitor。
- 增加回归用例：同一 admin 用户分别用 admin-web 与 admin native 会话访问同一受保护端点，
  权限与数据范围一致；app 用户用 native 会话访问 admin 端点仍 40122 / 40121。
- 数据权限的 RLS / `assertUserInScope` 不新增第二套判定；如发现 clientType 条件，按「删除条件 +
  依赖用户身份」处理，并登记 drift spec。

#### E. 维护任务与运维

- K7a 已删除 `CASE rt.client_type` 推导；K7b 只做回归与运维验收，不重新引入推导。
- 维护任务对「admin realm + miniapp / mobile-app」的合成行必须判定为**非 legacy**，dry-run
  不得把它们列为待清理；K7b 用测试库造行验证。
- 清理任务不得按 clientType 推断 realm；发现行 realm 与用户 realm 不一致时只报告，不自动删除，
  除非运维显式 apply。
- 指标 / 诊断增加 realm floor 命中与 CAP 等价例外命中计数，便于观察降档是否发生。

### 6.3 admin native 的 CAP 等价门禁

原生端没有 cap.js。目标不是「免 CAP」，而是用一组**可验证的替代控制**满足同等安全目标，
并把这个替代登记成短期限例外：

| 条件       | 要求                                                                                | 失败处置                                     |
| ---------- | ----------------------------------------------------------------------------------- | -------------------------------------------- |
| 设备已验证 | 请求携带服务端签发的设备标识，且设备处于 verified 状态                              | 拒绝登录 / 要求先完成设备验证                |
| 风险评分   | 风险服务返回通过（非高风险、无需挑战）                                              | 拒绝或升级验证（step-up / MFA / 人工）       |
| 请求签名   | 登录后的请求使用 native per-session signKey 签名；登录入口使用设备证明 / 预认证通道 | 40112 / 40113；不得签发票据                  |
| MFA        | admin realm 在 native 上必须完成 TOTP / 备用码；未完成不签发 AT / RT                | 只返回 MFA ticket；不建立可用会话            |
| 策略读取   | 策略读取成功且行启用；读取失败 / 行停用不得按「免 CAP」处理                         | fail-closed：拒绝或要求 CAP 等价门禁全部满足 |
| 例外登记   | 每条例外必须有 `owner` / `reason` / `expiresAt`；到期即门禁失败，不得静默续期       | drift spec / 启动检查失败                    |

**例外边界**：

- 例外只覆盖「admin realm + 非浏览器 native 载体」的登录入口与必要的会话建立端点；不覆盖普通业务
  端点，也不覆盖 app realm。
- 例外不是「按 app 档位免 CAP」：app 的 `require_cap=false` 不能作为 admin native 的依据；
  admin native 必须逐条满足上表。
- 例外是**短期限**的：首次登记到期后必须重新评审；若 cap.js 在原生 WebView 可用、或服务端提供
  等价的挑战机制，应优先回到标准 CAP，而不是续期例外。
- `apps/server/libs/const/src/app/auth-admission-overrides.ts` 中 admin-mobile 的静态条目在 K7c
  随载体一起删除；K7b 的新增条目按 realm / 能力匹配，不按 clientType 写死。

### 6.4 依赖

- K7a 完成。
- `auth_client_policy` 迁移评审通过；seed parity 与迁移测试绿。
- 真实测试底座可造「admin realm + miniapp / mobile-app」会话（K7b 用测试开关或合成会话）。
- 小程序 / mobile-app 的 MFA 端点已存在（服务端 MFA 模块已完成；客户端页面在 K7c）。

### 6.5 验收

| 类别     | 判据                                                                                                                  |
| -------- | --------------------------------------------------------------------------------------------------------------------- |
| 策略     | 同一 clientType 在 `(admin, miniapp)` / `(app, miniapp)` 下解析出不同档位；admin native 默认 MFA / Device / Sign 为真 |
| 降档     | 缺失行、行停用、读取失败、字段非法、env 缺失都不能把 admin native 降成 app 默认；`sources` 可解释                     |
| 守卫     | admin native 合成会话：无 MFA 不签发 AT / RT；设备未验证拒绝；签名缺失 40112；高风险拒绝                              |
| CAP      | admin native 只能走 §6.3 等价门禁；策略读取失败仍拒绝；app native 行为不变                                            |
| 数据权限 | 同一 admin 用户在 admin-web 与 admin native 的权限 / 数据范围一致；app 用户访问 admin 端点仍拒绝                      |
| 维护     | admin native 合成行不被判 legacy；dry-run 不误杀；apply 不删除现役会话                                                |
| Gate     | 生产默认关闭：miniapp / mobile-app 的 admin 账号仍 40137；e2e 打开开关后全链通过                                      |
| 回归     | admin-web / admin-desktop / app realm 全部零回归；OpenAPI / 契约只出现预期 diff                                       |

### 6.6 回滚

- 关闭 gate（`AUTH_ADMIN_REALM_NATIVE=0`）即回到 K7a 行为；admin native 仍 40137。
- 迁移 DOWN 恢复 `client_type` 唯一键并删除 realm 列；不删除业务行。
- 策略缓存按 `(realm, clientType)` 失效；回滚后旧进程缓存最多 60s TTL，不影响登录。
- 若数据权限改动引入回归，回滚授权 / 数据范围代码，保留策略迁移（迁移本身不改变授权结果）。

### 6.7 风险

见 §9。K7b 特有的高风险是「策略 fallback」；「维护任务误杀」已在 K7a 删除推导 SQL，K7b / K7c
必须用真实数据 dry-run 和合成行回归保持关闭。

### 6.8 K7b 实施记录（已完成，2026-12-14）

> 本段只记录**本批实际落地范围与测试**。K7b 已完成：security / integration / e2e 套件绿。
> 状态以 §11 为准。

**已落地**

- 契约：`REALM_SECURITY_FLOOR`（admin 域 MFA / device / sign；app 域保持基线）与
  `createDefaultClientPolicy(realm, clientType)`。admin 原生载体默认 `requireMfa=true`；
  admin-web / admin-desktop 保留既有档位（对二者零变化）；CAP 仍只随载体的 `cap-js` 通道。
- DB：新迁移 `1793550000000-AuthClientPolicyRealm` 恢复 `realm` 列，按 legacy 映射一次性回填，
  唯一键改为 `(realm, client_type)`，追加 `(admin, miniapp)` / `(admin, mobile-app)`
  全 NULL + `status=false` 占位行；DOWN 删除占位行并恢复单列唯一，占位行被改配置 / 启用时响亮失败。
- 策略面：`AuthClientPolicyService.resolve(realm, clientType)` 真正按双键查表；缓存键
  `realm:clientType`；`findByRealm` 直接读 realm 列；`listEffectivePolicies` 输出
  `realm × clientType` 矩阵；`resolveByClientType` 只留诊断 / 管理兼容。
  `AuthClientPolicyAdminService` / 管理 API 改为 `/system/auth/policy/:realm/:clientType`，
  审计与脏行体检（`client-policy.audit.service`）带 realm；跨实例失效事件载荷增加 realm。
- 义务：`AuthPolicyService.evaluateMfa / evaluateCap / evaluateSign / evaluateDevice` 用
  `subject.realm` + `clientType` 读策略；admin×miniapp / mobile-app 不会因 ct 落入 app 档位而
  跳过 MFA / CAP / Sign / Device；策略读取失败 / 行停用继续 fail-closed。
- 守卫：`mfa.guard` 的 policy 未装配 fallback 改用 `request.user.realm`（旧 AT 无 realm 按
  admin），admin 固定 `requireMfa=true`；native「未配置 MFA 跳过」只对 app realm。
  `cap.guard` / `sign.guard` 的 post-auth subject 均带 realm。
- CAP 等价门禁：`auth-admission-overrides.ts` 为 miniapp / mobile-app 的 OTP send / verify、
  MFA verify、refresh 登记 `adminNativeOnly + requiresSignAndMfa` 例外；K7b 载体
  `allowedRealms` 仍为单域，因此运行期不可达，K7c 放开后才生效。同一端点支持多条按声明端
  收窄的条目（`resolveWalnutAdminAuthAdmissionOverrides`）。admin-mobile 条目仍在，K7c 随载体删除。
- 测试：`REALM_SECURITY_FLOOR` / 默认策略、策略服务双键 / 缓存隔离 / floor、admin×miniapp
  的义务矩阵、mfa fallback、CAP override 纯函数、seed parity / realm drift、迁移 UP/DOWN
  集成用例、策略管理 API spec（真实 HTTP）全部覆盖；`pnpm walnut auth:manifest` 已重生成。

**后续**

- K7c 才启用 `(admin, miniapp)` / `(admin, mobile-app)` 策略行、扩载体 `allowedRealms`、
  执行删除 admin-mobile 与 `AUTH_ADMIN_REALM_NATIVE` gate（若采用）。

## 7. K7c · 放开 admin realm、MFA / 扫码、移除 admin-mobile、单客户端

### 7.1 目标

在 K7a / K7b 的权威与门禁之上，真正打开目标形态：

- 管理员账号可以在 miniapp / mobile-app 登录，经 OTP + MFA 获得 admin realm 会话；
- 小程序具备 MFA 页与扫码确认页；
- mobile-app 只保留一个客户端，admin-mobile 完全移除；
- app realm 用户的现有行为不变，app 账号仍不能确认 admin-web；
- 小程序扫码成为 K7c 后的管理员能力，不是 K7a / K7b 的预埋。

### 7.2 范围

#### A. 放开登录矩阵

- 服务端：删除 `AUTH_ADMIN_REALM_NATIVE` gate；`(admin, miniapp)` / `(admin, mobile-app)` 策略行
  `status=true`；登录通道矩阵允许 OTP 双域。
- 契约：把 miniapp / mobile-app 的 `allowedRealms` 扩为 `[admin, app]`，并把 `mfaVerify` /
  `qrConfirm` 置为可用（它们描述载体能力，app realm 会话不会因此被要求 MFA / QR）；`registrationRealm`
  仍保持 app，避免匿名 / 新用户注册被误判成管理员。
- 管理员账号在 miniapp / mobile-app：OTP 第一因子 → MFA（TOTP / 备用码）→ admin realm 会话；
  未完成 MFA 不签发 AT / RT。
- app 账号在 miniapp / mobile-app：保持现有 OTP / 密码登录，不要求 MFA，不进入 admin 权限模型。
- 登录页不出现 realm 选择器；不根据构建目标或本地开关切换 realm。
- 管理员账号在 miniapp / mobile-app 不使用 app 账号密码通道；OPAQUE 另立批次。

#### B. 小程序：MFA 页前置 + 扫码页

- **MFA 页**：新增 TOTP / 备用码验证页；管理员账号 OTP 通过后进入 MFA 页，完成前不得进入业务页；
  备用码沿用服务端现有同端点回落逻辑；失败限流与错误文案复用现有 MFA 能力。
- **登录页**：删除「管理端账号请使用 admin 端登录」的阻断提示（K7c 前保留）；不再提示用户切换端；
  仍保留协议勾选与现有错误文案。
- **扫码页**：在 `apps/miniapp/src/app-page-registry.ts` 增加非 tab 扫码页，从首页 / 我的进入；
  优先相机扫码，**相册选图兜底**（相机不可用 / 无障碍场景）；相册来源只用于链路可用性，
  不作为安全判据。
- 解析 `walnut-admin://auth/qr#t=`，调 `scan` → 展示服务端白名单字段 → 显式 `confirm` / `deny`；
  确认页默认焦点「拒绝」，不持有 Web AT / RT / sessionKey，ticket 只存内存。
- 只有 admin realm 会话可以确认 admin-web；app realm 会话调用 scan / confirm 必须被拒绝。
- 入口受服务端开关控制，关闭时隐藏并返回 50301。

#### C. mobile-app：单客户端与 admin 登录

- 删除 `VITE_MOBILE_APP_TARGET` 与所有构建期目标分支；构建只产出 `mobile-app` 一种客户端。
- `apps/mobile-app/src/http/clientType.ts` 固定 clientType 为 `mobile-app`；HTTP 客户端继续拒绝
  跨目标端点与绝对 URL，但不再存在「admin 目标 / app 目标」两种身份。
- 管理员账号登录：OTP + MFA（TOTP / 备用码）→ admin realm 会话；app 账号登录保持 OTP / 密码。
- 扫码确认：保留现有相机 / 相册与确认页能力，clientType 改为 `mobile-app`；只有 admin 会话可用。
- 会话存储、签名通道、401 分流、启动恢复保持现有行为；安全存储（Capacitor Preferences /
  Android Keystore）按 R2 计划推进，不阻塞 K7c 登录。
- OPAQUE：K7c 不承诺；WebView WASM 可用性验证后另立批次（与小程序 OPAQUE 同批评估）。
- 删除 admin-mobile 相关 API 模块分支、MFA / QR 仅 admin-mobile 的判断、README 中的双目标描述。

#### D. 移除 admin-mobile

- **K7c 执行，无兼容层、无老会话兼容**。清单见 §8。
- 部署顺序：
  1. 停止 admin-mobile 新会话签发（维护任务 / 策略行停用），通知内测用户；
  2. 用维护任务撤销 / 删除现役 admin-mobile RT 行，确认无活跃会话；
  3. 部署不再识别 admin-mobile 的 contract / 服务端代码（旧 APK 请求按非法 / 过期处理）；
  4. 执行迁移：删除 admin-mobile 策略行、收窄 RT / 策略 CHECK；
  5. 删除 mobile-app 的 admin-mobile 构建目标与页面分支；
  6. 文档与路线图状态更新。
- 不做 token 转换、不做「旧 APK 继续可用」的兼容层、不做 admin-mobile → mobile-app 的会话迁移。

#### E. 扫码端点允许集

- `apps/server/apps/api/src/modules/auth/modules/qr/qr.controller.ts` 的 scan / confirm：
  将 `ClientType.ADMIN_MOBILE` 替换为 `ClientType.MINIAPP` / `ClientType.MOBILE_APP`；
  保留 `@RequireRealm(Realm.ADMIN)`；ticket / status / exchange 仍只允许 Web / 桌面。
- 不允许把 scan / confirm 改成 `@RequireRealm(any)` 或 `SignFree`；确认端必须持有 admin 会话。
- app realm 的 Web 扫码（Q-App）仍是独立能力，不因 K7c 打开；小程序扫 app realm Web 二维码
  不在 K7c 承诺。

#### F. 文档

- 更新 [路线图总览](../roadmap/index.md)、[移动端](../roadmap/mobile-app.md)、
  [小程序](../roadmap/miniapp.md)、[Auth 路线图](../roadmap/auth.md) 的状态与载体表。
- 历史计划（自建扫码、App realm、全链路交付）中 admin-mobile 的描述标注「K7c 已移除」，
  不重写历史实施记录。
- 修正 `apps/mobile-app/README.md` 的双目标与 M2 过时描述。

### 7.3 验收

| 类别       | 判据                                                                                                                          |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 管理员登录 | miniapp / mobile-app：管理员 OTP → MFA → admin realm 会话；未完成 MFA 不能进入业务页；会话 / AT / RT realm 均为 admin         |
| app 登录   | app 账号在 miniapp / mobile-app 的 OTP / 密码登录零回归；不要求 MFA；不获得 admin 权限                                        |
| 权限       | 管理员在 native 的角色 / 菜单 / 数据范围与 admin-web 一致；app 账号访问 admin 端点仍拒绝                                      |
| 扫码       | 小程序 / mobile-app 的 admin 会话扫 admin-web 二维码 → scan → confirm → Web exchange 全链；确认端无 token；app 会话确认被拒绝 |
| MFA 页     | TOTP 与备用码均可用；错误码 / 限流 / 重放保护正确；MFA 页前置不可绕过                                                         |
| 单客户端   | mobile-app 只产出一个包；无构建期目标切换；所有请求 `x-client-type: mobile-app`                                               |
| 移除       | contract / OpenAPI / 登录入口 / 策略 / 签名 / 维护 / 测试 / 客户端 / 文档中 admin-mobile 运行时引用清零；旧会话不可刷新       |
| 安全       | CAP 等价例外只对 admin native 生效；策略读取失败 / 设备未验证 / 高风险 / 无签名均拒绝                                         |
| 回归       | admin-web / admin-desktop / 桌面快捷登录 / app realm 扫码（如有）零回归；真实 e2e 全绿                                        |

### 7.4 回滚

- 代码回滚到 K7b 版本；K7c 的 gate 已删除，回滚需要重新引入 gate 或部署上一版。
- 迁移 DOWN 恢复 admin-mobile 的 CHECK 值与策略种子行；但**不恢复已撤销的旧会话**，用户需重登。
- 审计历史不删除；若迁移已收窄 `sys_log_auth` CHECK，DOWN 需恢复历史值集。
- 客户端回滚：旧 mobile-app 包仍以 `mobile-app` 请求，不回退到 admin-mobile 构建目标；
  管理员如无法登录，回退到 admin-web / 桌面端，不恢复 admin-mobile。

### 7.5 风险

见 §9。K7c 的最高风险是「MFA / CAP 降档」「QR 扩大」「客户端漂移」；K7b 已关闭的
「维护任务误杀」「策略 fallback」必须在 K7c 上线前保持回归绿。

#### 7.5.1 已知实现偏差：MFA 第一因子仍先签发 AT / RT

K7c 的实现仍是「第一因子先签发 AT / RT，业务端点由 MFA guard 拦截（40115）」，
没有做到 §2.2 / §7.3 写的「未完成 MFA 不签发 AT / RT」。当前控制是：

- AT payload 的 `mfaVerified=false`，所有非 MFA 业务端点被 MFA guard 拒绝；
- 拿到第一因子 token 的人只能完成 MFA 或登出，不能读取业务数据；
- RT 刷新仍可能换到新的第一因子 AT，但不会因此绕过 MFA guard。

这不是越权，但属于目标形态未闭合：若未来要求「MFA 完成前不建立任何会话」，需要把
`generateAuthTokens` 拆成 pending 会话或 MFA ticket 专用签发路径，并同步刷新 / 登出 /
审计 / 客户端恢复逻辑。该改动不在 K7c 范围内，登记为后续认证加固批次；在此之前不得
把 §2.2 / §7.3 的描述当成已实现。

## 8. admin-mobile 移除清单（K7c 执行）

> **原则**：完全移除，不做兼容层、不做旧会话兼容、不做 token 转换。开发阶段直接删；
> 不保留「过渡期双读」或「旧 APK 白名单」。审计历史行按不可变原则保留字面值，但它不是运行时
> 兼容层：服务端不再接受该 clientType 的新写入。

| 面              | 现有物                                                                                                                         | K7c 动作                                                                                                      | 验证                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| contract        | `ClientType.ADMIN_MOBILE`、`ClientTypeList`、`CLIENT_TYPE_REALM_MAP`、默认策略分支                                             | 删除值、列表项、映射项与相关注释；`admin-mobile` 不再合法                                                     | contract 测试 / 快照；`isWalnutAdminClientType('admin-mobile')` 为 false |
| 登录入口        | OTP / OPAQUE / MFA / refresh 等 controller 的 `@RequireClientType`、native 预认证允许集                                        | 删除 `ADMIN_MOBILE`；按 K7c 需要把 miniapp / mobile-app 加入 admin 允许集；不保留 admin-mobile                | `auth-entry.registry` / API spec / 真实 e2e                              |
| CAP 例外        | `apps/server/libs/const/src/app/auth-admission-overrides.ts` 中 admin-mobile 的逐端点条目                                      | 删除 admin-mobile 条目；K7b 的 realm / 能力匹配例外继续覆盖 admin native；到期即红                            | override 单测 / 过期检查 / drift spec                                    |
| 签名通道        | `admin-mobile-sign.service.ts`、`NATIVE_SIGN_CHANNEL_ADMIN_MOBILE`、`ADMIN_MOBILE_SIGN_UA`、`SECURITY_SIGN_ADMIN_MOBILE_KEY`   | 删除独立通道与缓存键；miniapp / mobile-app 继续共用 native 通道；SignGuard 不再有 admin-mobile 分支           | `sign.guard` / `native-sign.service` 单测；真实签名 e2e                  |
| DB CHECK        | `ck_rt_client_type`、`ck_client_policy_client_type`、`ck_log_auth_client_type`                                                 | RT / 策略 CHECK 收窄，去掉 admin-mobile；审计历史值按迁移策略保留或归档，不伪造历史                           | 迁移测试 / `auth-residuals-migrations.int-spec`                          |
| 策略种子        | `1793520000000-AdminMobileClientType.ts` 的 `admin-mobile` 行                                                                  | 删除策略行；迁移 DOWN 恢复；seed parity 真源同步                                                              | `client-policy-seed.parity.spec.ts` / 迁移 integration                   |
| 维护任务        | `session-maintenance.basic.repository.ts` 的 `CASE rt.client_type` 与 `NOT IN` 列表                                            | 删除 CASE；只比较 `rt.realm <> u.realm`；client_type 值集按 contract 生成                                     | 维护干跑 / `session-maintenance.admin-mobile.spec.ts` 改为 admin native  |
| 策略管理 / 诊断 | `client-policy.admin.service.spec.ts`、诊断中的 admin-mobile 行                                                                | 删除行与测试；策略视图按 `(realm, clientType)` 展示                                                           | 策略 CRUD / 诊断快照                                                     |
| 服务端测试      | `auth-admin-mobile.server-e2e.spec.ts`、`auth-policy.obligations.spec.ts`、`cap.guard.k3.spec.ts`、`mfa.guard.spec.ts` 等      | 删除 admin-mobile 专用 suite；替换为 `(admin, miniapp)` / `(admin, mobile-app)` 的 MFA / CAP / sign / QR 用例 | server-e2e / test:security 全绿                                          |
| API / 集成测试  | `auth-p1.api-spec.ts`、`authz-p0.api-spec.ts`、`device-key.api-spec.ts`、`signout-native.api-spec.ts` 等中的 admin-mobile 夹具 | 夹具改为 mobile-app / miniapp；旧 admin-mobile 断言改为「非法 clientType / 拒绝」                             | API spec / integration                                                   |
| 客户端          | `apps/mobile-app/src/http/clientType.ts` 的 `VITE_MOBILE_APP_TARGET`、admin-mobile 分支、登录 / MFA / QR 判断、测试夹具        | 删除构建目标；固定 `mobile-app`；删除 admin-mobile API 分支与 README 双目标描述                               | mobile-app 单测 / 构建产物 / 运行期请求头                                |
| 小程序          | 无 admin-mobile 代码；但「管理员端请用 admin」提示依赖该载体                                                                   | K7c 登录页提示改为「管理员账号可在此登录并完成 MFA」；不引入 admin-mobile                                     | 小程序单测 / DevTools / 真机                                             |
| 文档            | roadmap / 计划 / 评估 / README 中的 admin-mobile 现状描述                                                                      | 现状改为「K7c 已移除」；历史实施记录保留但标注历史；侧边栏与链接同步                                          | `lint:docs-refs` / `build:docs`                                          |
| 全仓扫描        | `admin-mobile` / `ADMIN_MOBILE` 字符串                                                                                         | 运行时代码、contract、DB 迁移、种子、测试夹具清零；只允许历史审计 / 历史文档 / 迁移 DOWN 兼容说明             | drift spec + grep 门禁                                                   |

**明确不做**：

- 不保留 admin-mobile 作为「兼容 clientType」；不提供 admin-mobile → mobile-app 的 token / 会话迁移。
- 不保留 admin-mobile 的签名通道、CAP override、策略行或测试 suite。
- 不允许旧 APK 通过「声明 mobile-app」继续使用 admin-mobile 会话；旧会话在 K7c 迁移时撤销。
- 不因为回滚需要而永久保留双值；回滚是部署上一版 + 迁移 DOWN，不是长期双读。

## 9. 最高风险与 drift spec 门禁

### 9.1 五项最高风险

| #   | 风险           | 触发方式                                                                                                 | 影响                                                                | 处置                                                                                                                               |
| --- | -------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1   | MFA / CAP 降档 | admin native 被 app 默认档位（`require_mfa=false` / `require_cap=false`）覆盖；或 CAP 例外被写成 blanket | 管理员在原生端绕过第二因子或人机验证，等于把 admin 安全边界降到 app | realm floor 从账号 realm 计算；admin native 默认 MFA / Device / Sign；CAP 等价门禁逐条满足；失败关闭；drift spec 禁止 app 档位回落 |
| 2   | 维护任务误杀   | 维护 SQL 仍用 `CASE rt.client_type` 推导期望 realm，把合法的 admin miniapp / mobile-app 会话判成 legacy  | 管理员会话被批量撤销，且 dry-run 可能显示「正常」                   | K7a 删除推导 SQL，只比较 `rt.realm <> u.realm`；合成行测试；K7b / K7c dry-run 必须零误杀；apply 前人工确认                         |
| 3   | 策略 fallback  | 缺行 / 读失败 / 行停用 / 字段非法时回落到 app 默认；或 `applyRealmFloor` 仍按 clientType 推导 realm      | admin native 被静默降档，且日志只显示「默认值」                     | 策略表 realm 化；`resolve(realm, clientType)` 显式；admin fail-closed；`sources` 可观测；drift spec 检查 floor 来源                |
| 4   | QR 扩大        | 把 miniapp / mobile-app 加入 scan / confirm 允许集时，顺带放开 app realm 或去掉 `@RequireRealm(admin)`   | app 用户可确认 admin-web，跨 realm 边界被破坏                       | scan / confirm 保留 `@RequireRealm(admin)`；app 会话拒绝用例；Q-App 不随 K7c 打开；drift spec 检查 QR 端点 metadata                |
| 5   | 客户端漂移     | mobile-app 仍按构建目标切换身份；miniapp 按本地开关改 realm；旧 admin-mobile 请求头残留                  | 同一账号在不同构建 / 本地状态下得到不同 realm，策略与审计失真       | 单客户端、无 realm 选择器；clientType 固定；旧值全链清零；drift spec 检查构建目标 / 请求头 / 页面开关                              |

### 9.2 drift spec 门禁

新增 `realm-authority.drift.spec.ts`（与 `realm-decision-source.drift.spec.ts` 一起），并在
CI / pre-push 执行。至少断言：

1. **权威路径零推导**：登录、会话、刷新、守卫、维护、策略默认值不得调用
   `getRealmByClientType` / `CLIENT_TYPE_REALM_MAP`；legacy 导出只允许出现在迁移 parity / 历史解释。
2. **三方一致**：`session.realm` / `AT.realm` / `RT.realm` 的赋值来源是用户 realm；不得从 clientType
   或请求声明推导。
3. **策略 floor**：admin native 的默认 / 缺失行 / 读失败路径都不得出现 `requireMfa=false` 或
   `requireCap=false` 的放行；`applyRealmFloor` 不得按 clientType 过滤。
4. **维护 SQL**：源码中不得出现 `CASE rt.client_type` 或等价的「clientType → realm」SQL。
5. **QR 边界**：scan / confirm 端点必须同时声明 `@RequireRealm(admin)` 与显式 clientType 允许集；
   不得使用 `Realm.ANY` / `SignFree` 绕过。
6. **admin-mobile 清零**：contract、运行时源码、DB 迁移（K7c 之后的新迁移）、种子、测试夹具中
   不得出现 `admin-mobile` / `ADMIN_MOBILE`；历史审计与历史文档白名单除外。
7. **客户端单载体**：`apps/mobile-app` 不得出现 `VITE_MOBILE_APP_TARGET` 或 admin-mobile 目标分支；
   `apps/miniapp` 不得出现按本地开关切换 realm 的代码。
8. **到期检查**：所有 CAP 等价例外必须带 `owner` / `reason` / `expiresAt`；过期即红；不得静默续期。

> drift spec 的价值是防止「K7 完成后又长回推导式分支」。它不替代真实 e2e；两者必须同时绿。

## 10. 测试矩阵

| 场景                                | 层级                     | 断言                                                                                       |
| ----------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------ |
| admin-web 登录 / 刷新 / 踢人 / 过期 | unit + integration + e2e | 零回归；会话 / AT / RT realm = admin；clientType = admin-web                               |
| admin-desktop 登录 / 快捷登录       | unit + integration + e2e | 零回归；设备密钥 / 签名 / 摘要不变；realm = admin                                          |
| mobile-app（app 账号）              | unit + integration + e2e | OTP / 密码登录零回归；realm = app；无 MFA 要求；请求头 = mobile-app                        |
| miniapp（app 账号）                 | unit + runtime + e2e     | OTP / 密码 / 可选 openid 零回归；realm = app；不能确认 admin-web                           |
| admin 账号在 mobile-app（K7c）      | unit + integration + e2e | OTP → MFA → admin 会话；未 MFA 无 AT / RT；realm = admin；clientType = mobile-app          |
| admin 账号在 miniapp（K7c）         | unit + runtime + e2e     | OTP → MFA → admin 会话；MFA 页前置；realm = admin；clientType = miniapp                    |
| MFA 因子                            | unit + integration       | TOTP / 备用码成功；错误码 / 限流 / 重放；MFA 完成前不建会话                                |
| CAP 等价门禁                        | unit + integration       | 设备未验证 / 高风险 / 无签名 / 策略读失败均拒绝；四条件满足才跳过 CAP；例外过期即红        |
| 策略 fallback                       | unit + integration       | 缺行 / 停用 / 读失败 / 非法字段不降 admin 档位；app 行为不变                               |
| 数据权限                            | integration              | 同一 admin 用户 admin-web vs admin native 权限 / 数据范围一致；app 用户访问 admin 端点拒绝 |
| 维护任务                            | integration              | admin native 合成行不判 legacy；dry-run 零误杀；apply 只清理真 legacy                      |
| 扫码（admin-web）                   | e2e                      | 创建 → scan → confirm → exchange；确认端无 token；app 账号确认被拒                         |
| 扫码（miniapp / mobile-app，K7c）   | runtime + e2e            | admin 会话确认成功；app 会话拒绝；相册兜底可用；ticket 不进 URL / storage / 日志           |
| admin-mobile 移除                   | unit + integration       | contract 拒绝该值；旧 RT 不可刷新；DB CHECK 拒绝新写入；维护不识别；测试 suite 删除        |
| 迁移                                | integration              | K7b realm 列回填正确；K7c 收窄 CHECK 前后数据可解释；DOWN 可恢复；seed parity 绿           |
| 契约 / OpenAPI / i18n               | snapshot                 | 只出现预期 diff；无新增用户可见错误码文案漂移                                              |

## 11. 状态与文档维护

- **K7a 已完成**：security / integration / e2e 套件绿（六模式，2026-12-14 全量证据见文末）；
  本计划与路线图的 K7 状态已同步。
- **K7b 已完成**：策略表按 `(realm, clientType)` 落库，admin realm 安全下限与 CAP 等价
  例外已登记；security / integration / e2e 套件绿。
- **K7c 已完成（自动化；真机 / DevTools 证据待补）**：放开 miniapp / mobile-app 的 admin realm、补齐服务端
  MFA / 扫码允许集、启用 `(admin, miniapp)` / `(admin, mobile-app)` 策略行、执行删除 admin-mobile
  （无兼容层）；客户端 MFA / 扫码与单载体改造已完成。本计划与路线图的 K7 状态已同步。
- 每次批次切换同步 [路线图总览](../roadmap/index.md) 的载体表 / 共享层、[移动端](../roadmap/mobile-app.md)、
  [小程序](../roadmap/miniapp.md)、[Auth 路线图](../roadmap/auth.md)。
- 历史计划不改写实施记录；只在现状段标注「K7c 已移除 / 已被 K7 取代」。
- 本计划不写会腐烂的计数；批次证据以门禁输出、e2e suite 与真实设备记录为准。

## 12. 与其他文档的关系

- **路线图入口**：[路线图总览](../roadmap/index.md)；[Auth 路线图](../roadmap/auth.md)。
- **载体**：[移动端路线图](../roadmap/mobile-app.md)；[小程序路线图](../roadmap/miniapp.md)；
  [桌面端路线图](../roadmap/desktop.md)；[浏览器端路线图](../roadmap/admin-web.md)。
- **内核**：[Auth 内核重构计划](./auth-kernel-refactor-plan.md)（K0–K6 已完成的判定与守卫基础）。
- **执行顺序**：[Auth 全链路交付路线图](./auth-full-chain-delivery-roadmap.md)。
- **登录方式**：[App realm 登录计划](./auth-app-realm-otp-plan.md)（OTP / app 密码 / 40137 的来源）。
- **扫码 / 设备**：[自建扫码 + 本机桌面端一键登录计划](./self-built-qr-device-login-plan.md)。
- **实施计划**：[mobile-app / miniapp 实施计划](./mobile-miniapp-plan.md)；
  [小程序路线图（计划口径）](./miniapp-roadmap.md)。
- **协议与错误码**：[登录与账号域](../backend/permissions/login-account.md)；
  [Token 与会话](../backend/permissions/token-session.md)；
  [错误码目录](../backend/permissions/error-codes.md)。
- **多端形态**：[ADR 0039 多端客户端选型](../adr/0039-multi-end-client-selection.md)；
  [ADR 0040 桌面壳 loopback 集成](../adr/0040-desktop-shell-loopback-integration.md)；
  [ADR 0042 桌面固定端口与设备密钥](../adr/0042-desktop-quick-login-fixed-port-device-key.md)。

## 2026-12-14 K7c 独立复审与修复

> 本节是 K7c 交付后的独立复审记录：只写发现、修法、证据与仍待项；批次设计与验收仍以 §7 为准。
> 状态：**K7c 已完成（自动化；真机 / DevTools 证据待补）**。

### P0（已修）

- **全新设备 admin native 的 signKey 死锁**：管理员在小程序 / mobile-app 完成第一因子后，
  业务端点被 MFA guard 拦住，而 signKey 端点自身也要求 MFA 已验证，客户端无法先取 signKey
  完成签名请求，形成死锁。修法：`SecuritySignMiniAppController` 加
  `@WalnutAdminGuardMFAFree()`（MFAFree；signKey 只绑定已认证的 user / device / sid，
  不读业务数据）；补**真实 TOTP e2e**（不预写 verified 标记 / ticket），覆盖 miniapp /
  mobile-app 两个 carrier；证据 13 passed（`54d0e86a`）。

### P1（已修）

- **CAP pre-auth 窄回退**：admin 行 `status=false` 或 `require_cap=true` 时，预认证 CAP
  按 **app 行**能力判定（原生端无 cap.js 时不因 admin 行占位而误拦）；app 行读取失败 /
  停用 **不回退**到 admin 档位（`45cf4ade`）。
- **签发 / 轮换按账号 realm 拒绝不可满足的 native 策略**：登录签发与 RT 轮换在读取策略前，
  按账号 realm 校验「该 `(realm, clientType)` 是否存在可满足的 native 策略」，不满足返回
  **40122**；校验发生在建 session / 写 RT 之前，**旧 RT 不撤销**（避免一次失败登录踢掉
  现役会话）。修法 `58af35f9`，策略面 integration spec 见 `5f0256e2`。
- **override 过期 fail-closed**：`hasAdminNativeException` 仍按「条目存在」拦截；CAP
  等价例外的 `expiresAt` 过期后不再兑现门禁；CI 增加未过期断言；不静默降级到 app 档位。

### P2（已修）

- JWT / WS 非法 `clientType` 统一 **40121**（`271ad2e8`）；
- seed 的 root / visitor 跨 spec 污染修复（`efd45d64` / `6ae38f39`）；
- 迁移回放夹具补齐：admin-mobile RT 删除、179349 parity、策略列恢复（`046b0a12` 一并重生成
  manifest）；
- 小程序删除「管理端账号请用 admin 端登录」，补未绑定 MFA 的引导文案
  （`e1f37414` / `025ee733` / `abb08831`）；
- 过时注释清理；
- `lint:no-npx` 门禁接入 prepush / CI / 发版电池
  （`d3b63cd8` / `173ff624` / `47e760e3` / `a5a34c3f`）；
- 契约门禁硬化：响应码枚举改为顶层 `type + x-extensible-enum`、全量 `enum` 放 `allOf`
  单元素分支（oasdiff v1.41.0 的 response 侧不认顶层 `x-extensible-enum`，前端错误码联合
  保留），并登记已批准的 R1 / K7 契约变更（ERR 账本 +8、WARN 账本 +13）
  （`3efc8c82` / `a01fb9e6`；oasdiff v1.41.0 与 CI 钉版一致）。

### 验证证据（2026-12-14 本地全量快照）

> 以下是**当日**的本地快照，不是永久计数；后续以门禁输出为准。

| 套件                               | 结果                                                                             |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| unit（`pnpm -C apps/server test`） | 301 files passed / 1 skipped；2783 tests passed / 2 skipped / 0 failed           |
| security（`test:security`）        | 19 files / 155 tests passed                                                      |
| integration（`test:integration`）  | 118 files passed；1091 tests passed / 1 skipped；无文件级 beforeAll 失败         |
| server-e2e observe                 | 35 passed / 46 skipped（5 files pass / 5 skip）                                  |
| server-e2e entry                   | 45 passed / 36 skipped（6 files pass / 4 skip）                                  |
| server-e2e all                     | 42 passed / 39 skipped（6 files pass / 4 skip）                                  |
| server-e2e default-deny            | 40 passed / 41 skipped（6 files pass / 4 skip）                                  |
| server-e2e admin-native            | 13 passed（1 file）                                                              |
| server-e2e app-password            | 9 passed（1 file）                                                               |
| OpenAPI                            | `openapi:check` exit 0；signKey 的 `x-walnut-guards.mfa: free` 已重导            |
| 文档构建                           | `build:docs` exit 0；pagefind Indexed 298 pages                                  |
| prepush                            | 40 段，40 段真跑通过（`contract-diff` 25.5s 真跑，0 error / 0 warning / 0 info） |

### 仍待 / 登记

- **真机 Keystore 证据**：mobile-app 安全存储的自动化解密 / 重启恢复已测，真机 Keystore
  证据待补。
- **miniapp DevTools / 真机扫码**：DevTools automator 已补（`test:weapp` 10/10，含扫码 mock；
  2026-12-14 快照）；真机相机 / 相册 / 原生扫码 UI / 权限弹窗待补。
- **MFA 第一因子偏差**：第一因子仍先签发 AT / RT（`mfaVerified=false`），业务端点由 MFA guard
  拦截（40115）；未做到「未完成 MFA 不签发 AT / RT」，见 §7.5.1 已知实现偏差。非越权，登记为
  后续认证加固批次。
- **桌面 Electron 人工证据**：D4a 深链一键登录的自动化已绿，安装包 / 真实更新 / 真机人工
  证据待补。
- **桌面 Electron smoke 隔离**：`apps/desktop/test/smoke` 当前指向本机 dev PG / Redis，且首次
  运行会给账号绑定 MFA（TOTP，secret 落本地 `.smoke/`），不能作为 CI / 本地自动证据；需补
  隔离 profile（独立库 / 独立账号，不触碰 dev 数据）。OS 深链 / 原生确认 / 托盘等系统层交互
  仍人工验证。
- **APP OPAQUE**：原生 WebView WASM 可用性与包体预算评估通过前不排期（触发条件未满足）。
- **失败 OTP 审计的 realm**：仍按载体域记录，账号 realm 未解析；成功审计已改用
  `request.user.realm`。
- **Q-App / D4b 产品面**：Q-App（app realm Web 扫码）生产入口、D4b loopback 探测 UI 仍待
  产品决策。
