# Auth 权限模块架构与加固行业调研（2026-12-15）

> **状态**：冻结语料 / 调研快照（as-of 2026-12-15，不随代码维护；与当前代码冲突时以代码、ADR 与实施计划为准）。
> **方法**：公开标准与规范（IETF RFC、NIST、W3C、OWASP、Unicode）+ 产品与开源方案文档检索（OpenFGA、Cerbos、OPA、Casbin、CASL、Cedar、PostgreSQL、NestJS 等）+ Walnut 仓库文档/代码对账；引用链接见文末，检索与核对日期为 2026-12-15。
> **边界**：不替代 ADR、实现计划或安全承诺；本轮审计 finding 沿用 `BE-01..BE-18`（server）、`CL-01..CL-14`（clients）、`TS-01..TS-07`（tests）编号，具体证据与修复状态以 [本轮总计划](../plans/auth-module-audit-plan.md)、implementation 报告与 ledger 为准；本文只给行业对照、Walnut 判断与推荐轨迹。
> **定位**：回答“业界现在怎么做、Walnut 已经做到哪、本轮审计暴露了什么、下一步该采用/后置/触发评估什么”，为 Auth 权限模块的长期演进提供参照，不制造第二套设计真源。
> **读者**：仓库所有者、Auth/安全/后端架构负责人、本轮实施与评审 Agent、后续排期者。

## 0. 一句话结论

Walnut 的 Auth 权限底座已经具备与业界主流方向一致的核心结构：请求级身份上下文 + 多 Guard 管线 + 声明式元数据 + 默认拒绝、DB RBAC 单一真源 + 派生缓存、六档数据权限 + PostgreSQL RLS、JWT key ring/`kid`、RT 轮换与 reuse detection、Redis 会话与多实例事件总线、OTP/OPAQUE/MFA/设备与签名链。**本轮优先不是更换框架或引入外部授权引擎，而是把审计发现的状态一致性、事务边界、客户端收敛和边界测试补实**；外部 PDP（OPA/Cerbos/Cedar/OpenFGA/Casbin）、DPoP/mTLS、passkeys、审计 WORM 等按触发条件后置评估，避免在基础语义尚未收口时增加第二套真源与运维面。

## 1. 调研范围与评估判据

本轮聚焦五个与后续修复/架构演进直接相关的领域：

1. **授权架构**：PEP/PDP/PIP、RBAC / ABAC / ReBAC、policy-as-code、行级安全（RLS）、多域/多租户、默认拒绝、角色/会话快照与实时成员关系、授权缓存与失效、visitor/只读语义；
2. **会话与令牌加固**：JWT BCP、sender-constrained token（DPoP/mTLS）、RT 轮换/reuse detection、密钥轮换与 JWKS/`kid`、会话模型（`sid`/绝对与空闲 TTL）、跨端策略、大规模撤销、CSRF/Cookie；
3. **认证与 MFA**：OPAQUE、passkeys/WebAuthn、TOTP 与备用码、step-up/auth context（`acr`/`amr`）、账号恢复、身份规范化与绑定、短信/邮件 OTP 滥用防护；
4. **滥用防护与可观测**：共享状态限流（Redis）、风险评分、审计不可变性、指标基数与 PII；
5. **后端架构与 NestJS 模块设计**：Guard 链、模块边界与 `@Global` 边界、事务边界与 Redis 副作用/outbox/补偿、真实 HTTP/DB/Redis 测试策略、场景 seed 与契约测试。

评估任何方案时，本轮沿用以下判据：**单一权威、默认拒绝、失败关闭、可静态/可测试验证、可运维与可回滚、最小必要依赖**。本仓既有的“借概念不借框架”口径仍然成立：先看标准与实践要求什么性质的控制，再看是否值得引入新的运行时。

## 2. 授权架构：PEP/PDP、RBAC/ABAC/ReBAC、RLS 与多域

### 2.1 行业现状与代表标准

- **PEP / PDP / PIP / PAP 的职责分离**是授权架构的共同语言：PEP 拦截请求并执行放行/拒绝，PDP 根据策略与属性做决策，PIP 提供主体/资源/环境属性，PAP 管理策略。NIST SP 800-207（Zero Trust Architecture）把 PDP 细分为 Policy Engine 与 Policy Administrator，并把 PEP 描述为数据面强制执行点；NIST SP 800-162（ABAC 指南，2019 年更新版）定义了基于主体、对象、操作、环境属性决策的 ABAC 模型。
- **RBAC、ABAC、ReBAC 不是互斥标签**：RBAC 以角色-权限关系为核心，容易在条件维度增加时“角色爆炸”；ABAC 用属性与条件表达上下文；ReBAC 以关系图表达资源归属/共享/层级，代表是 Google Zanzibar 论文与 OpenFGA。OpenFGA 用授权模型（类型 + 关系）与relationship tuples，支持 `Check`、`ListObjects`、`ListUsers` 与 contextual tuples；但这意味着引擎拥有关系数据，应用需要承担双写/同步与额外一致性问题。
- **policy-as-code 生态按形态分层**：
  - **OPA / Rego**：通用策略引擎，基础设施/Kubernetes/网关场景常见，支持 daemon/sidecar/WASM；表达力强但 Rego 学习曲线高，列表过滤需要 partial evaluation/额外查询。
  - **Cerbos**：无状态 PDP，YAML + CEL 条件，策略在 Git 管理，提供 `PlanResources` 做查询计划；不拥有业务数据，适合复杂条件与多服务共享决策。
  - **Cedar**：面向 ABAC/RBAC 的策略语言，`permit`/`forbid`（forbid 优先）、实体属性与层级，`when`/`unless` 条件；强调可分析/可验证，适合嵌入库或 AWS Verified Permissions。
  - **Casbin**：嵌入式纯库，模型配置 + 可替换 adapter，支持 RBAC/域名/资源角色，适合单体/进程内快速引入，但图查询与复杂关系表达有限。
  - **CASL**：偏前端/同构的权限规则 DSL（`defineAbility`/`can`/`cannot`），与 Vue 等响应式体系结合好，适合作为客户端 UI 权限展示，不替代服务端 PDP。
- **默认拒绝（default deny）与集中判定**：安全基准（OWASP ASVS 5.0 的 Authorization 章节、NIST/Zero Trust 实践）要求功能级与对象级授权均在可信服务端执行、默认拒绝、显式声明权限，避免仅靠前端隐藏或零散 `if` 判定。
- **PostgreSQL RLS**：官方文档明确 `ENABLE ROW LEVEL SECURITY` 后在无策略时采用 default-deny；表 owner 默认不受策略约束，需要 `FORCE ROW LEVEL SECURITY`；`USING` 控制可见/可改行，`WITH CHECK` 控制新行；superuser 与 `BYPASSRLS` 角色始终绕过。工程实践上应配合**运行角色非 owner、NOBYPASSRLS**、事务级 `SET LOCAL` 上下文、fail-closed 的 `current_setting(..., true)` 使用、以及对唯一约束/跨租户碰撞的专门处理。RLS 是第二层保险，不应替代应用层显式 scope 过滤。
- **角色/会话快照 vs 实时成员关系**：纯 JWT 内嵌角色快照会在角色停用、降权、用户禁用后存在 TTL 窗口；主流做法要么短 AT TTL + 实时版本号/会话检查，要么在关键决策前回源/使用授权缓存版本化；授权缓存必须可解释、可失效，并避免把“缓存命中”当作“授权真源”。
- **多域/多租户**：`realm`（权限域）与 tenant（数据隔离边界）是不同维度；多租户通常需要显式租户上下文传播、RLS 策略、跨租户唯一约束/枚举面控制，以及与授权模型分离的租户生命周期管理。本仓当前 `admin`/`app` 是账号权限域，不是多租户租户模型，不应混淆。

### 2.2 Walnut 已做对的部分

- **请求级上下文 + 多 Guard + 声明式元数据 + 默认拒绝**：`AuthContext`、`RealmGuard`、`AuthPolicyService`、`@RequireRealm` / `@RequireClientType`、`EnforceAll` 与 default-deny 已在 K0–K6 落地；设计记录见 [Auth 内核重构计划](../plans/auth-kernel-refactor-plan.md)、[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md) 与调研 [多账号域/端类型/会话/授权收口](../industry-research/auth-enforcement-architecture-research.md)。
- **单一授权真源与实时成员**：DB 四表（用户/角色/用户角色/角色菜单等）是权限真源，`AuthorizationProvider` + `PermissionMatcher` 做精确/通配/AND-OR 匹配；Redis 用户级快照带 `av` 版本与世代失效，避免把登录快照当永久真源；相关现状见 [授权](../backend/permissions/authorization.md) 与 `apps/server/libs/guards/src/authorization/**`。
- **数据权限 + RLS 双层**：六档数据权限解析、`assertUserInScope`、PG RLS 运行时与系统通道例外登记已落地（ADR 0027、[数据权限](../backend/permissions/data-scope.md) 与 `apps/server/libs/system/src/data-scope/**`）；RLS 思路与行业“应用过滤 + 数据库兜底”一致。
- **visitor/只读语义**：visitor 的“页面可见 + 只读后缀白名单 + effective 权限集实际授予 + 非 visitor-only 不走豁免”已有明确语义和矩阵测试（见 [权限与安全](../backend/permissions/index.md) §3–§4、`visitor-semantics.api-spec.ts`）；这比简单“有一个只读角色”更接近最小权限。
- **realm × clientType 策略**：K7 后 realm 由账号决定，clientType 只描述载体；`auth_client_policy` 唯一键为 `(realm, client_type)`，策略 floor 只收紧不放宽；见 [账号定 realm（K7）](../plans/auth-realm-from-account-plan.md) 与 `packages/platform-any/contract/src/client.ts`。
- **多域而非多租户**：本仓明确 `realm` 不是 tenant、不参与 RLS（[权限与安全](../backend/permissions/index.md) §3），避免了把账号域与数据隔离混成一个枚举的常见误区。

### 2.3 本轮审计暴露的差距

- **授权/系统域残留**：`BE-04` / `BE-09` / `BE-15` / `BE-01` 属于服务端授权与系统域批次，需在 Round 1-B 逐条收口（判定一致性、边界/覆盖、数据权限与系统域语义）；具体证据以本轮 implementation/ledger 为准。
- **权限种子与契约对账**：`BE-03`（seed 权限 parity）说明“DB seed / contract 权限常量 / 服务端元数据 / 路由权限”之间仍需机械对账；这是 RBAC 类系统最常见的漂移点，不能靠人工比对。
- **策略运营面缺口**：`CL-01` / `CL-02` / `CL-03` 对应 admin 端策略/会话/MFA UI 的 Round 2 收口；R2 已交付后端策略 CRUD 与契约，但运维目前仍缺完整的运营界面（见 [Auth R2](../plans/auth-r2-policy-management-plan.md) 与 [Auth 路线图](../roadmap/auth.md) 的“策略管理 UI”状态）。
- **未引入外部引擎仍是正确选择**：当前授权模型以菜单权限串 + 角色/数据范围为主，没有复杂共享关系图与多租户需求；本轮不需要因审计发现问题就引入 OPA/Cerbos/Cedar/OpenFGA/Casbin。

### 2.4 推荐轨迹与风险

- **立即（本轮 Round 1/2）**：先关闭 `BE-04/09/15/01`、`BE-03` 与 `CL-01/02/03`；守住“DB RBAC 单一真源 + 实时成员/版本失效 + 默认拒绝 + 应用过滤与 RLS 双层”；把权限 seed parity、授权矩阵与 drift spec 接入门禁。
- **短期（本轮后、下几批）**：把策略运营 UI 与策略变更审计做完整；持续审计缓存失效（after-commit + `av`/世代）、RLS 运行角色与 `FORCE RLS` 配置；将“访问决策是否来自可信服务端/是否默认可证”作为评审清单。
- **后置/触发评估**：仅当满足以下触发条件之一才评估外部 PDP/引擎——需要资源级共享/嵌套关系图（ReBAC）或 `ListObjects` 式反向查询；策略由非工程角色高频编写、需要独立 policy CI/验证；进入真正的多租户产品模型；或授权条件复杂度超过当前 matcher 的可维护边界。引入时优先评估无状态 PDP（如 Cedar/Cerbos/OPA）或独立关系引擎（如 OpenFGA），并明确**策略数据真源、缓存失效、双写/一致性、延迟与故障降级（fail-closed）**。
- **风险**：策略在多个 guard/service 各写一套；缓存失效漏写导致降权延迟；RLS 被 superuser/owner 绕过或上下文泄漏到连接池；把前端 CASL 当安全边界；过早引入外部引擎造成第二个授权真源。

## 3. 会话与令牌加固：JWT BCP、sender-constrained、轮换与撤销

### 3.1 行业现状与代表标准

- **RFC 8725（JWT BCP，BCP 225）**：强调固定允许的算法并拒绝 `none`/算法混淆、校验 `iss`/`aud`/`exp`/`nbf`、使用足够强度密钥并轮换、用 `kid` 标识密钥、不要把 token header 里的 `jku`/`x5u` 当作信任来源。配套 **RFC 7517** 定义 JWK/JWKS 与 `kid`；运行建议是“发布新公钥 → 等缓存覆盖 → 切签发 → 等旧 token 过期 → 移除旧公钥”，并对未知 `kid` 做限速/失败关闭。
- **sender-constrained token**：**RFC 9449 (DPoP)** 在应用层用客户端密钥对每个请求签名（`htm`/`htu`/`iat`/`ath`/nonce），将 AT 绑定到公钥指纹；**RFC 8705 (mTLS)** 在传输层用客户端证书绑定 token。DPoP 对浏览器/移动端和经过代理/负载均衡的部署更友好，mTLS 适合已有 PKI 且 TLS 不在中间层终止的环境；两者都要考虑密钥管理、时钟/重放与每请求验签成本。
- **OAuth 2.0 Security BCP（RFC 9700，2025-01）**：公共客户端必须使用 sender-constrained token 或 refresh token rotation（每次刷新签发新 RT、旧 RT 失效并保留关联；检测到旧 RT 重放时撤销当前有效 token/授权族）；RT 应绑定 scope/resource，安全事件/改密/登出时可撤销；短 AT TTL 仍是限制泄露窗口的基础。**RFC 7009** 的 revocation 语义支持“撤销一个 token 可级联到同授权授予的其他 token”，且对无效/已撤销 token 仍返回成功以避免成为 token 存在性预言机。
- **会话模型**：ASVS 5.0 把自包含 token 独立成章（V9）并要求服务端验证、算法白名单、issuer/audience/expiry 校验与密钥轮换；Session Management（V7）要求登录/再认证时生成新 token 并终止旧 token、服务端可失效（登出/过期/禁用/因子变更）、绝对与空闲超时、并发会话限制/管理员可终止。自包含 token 的撤销通常依赖短 TTL + 每用户 cutoff/版本号/denylist；有状态会话可用 Redis/DB 索引做按 `sid` 踢出。
- **Cookie/CSRF**：OWASP Session Management / CSRF Cheat Sheet 建议 `HttpOnly`、`Secure`、明确 `SameSite`（Lax 为常见折中，高敏可用 Strict）、窄 `Path`/无父域 `Domain`、`__Host-` 前缀；SameSite 不能替代 CSRF 防御，需配合 Origin/Referer 校验、同步器/double-submit token 或自定义头，并避免在 URL 放会话/令牌、避免把 token 放 `localStorage`。
- **大规模撤销与多实例**：短期 AT + 会话索引/用户版本 + 广播失效 + 定期 reconcile 是常见折中；需要明确故障模式（事件丢失/乱序/重复时是否收敛）以及 key ring 轮换的兼容窗口。

### 3.2 Walnut 已做对的部分

- **AT/RT 与 Redis 会话**：AT 校验叠加 Redis 会话键存在性、RT 行级轮换与 reuse detection、`sid` 维度踢出/全端登出、绝对 TTL、设备维度与客户端策略已在 `apps/server/libs/auth/src/modules/refresh/**`、`session/**`、`jwt/**` 落地；现状描述见 [Token 与会话](../backend/permissions/token-session.md) 与 [Auth R1](../plans/auth-r1-production-hardening-plan.md)。
- **JWT key ring/`kid`**：R1 已实现 key ring 解析、签发 `kid`、未知/缺失 `kid` 的失败关闭与可观测，解析器在 `apps/server/libs/config/src/utils/jwt-key-ring.ts`，消费在 `apps/server/libs/token/src/token.service.ts`；这与 RFC 8725/7517 的轮换方向一致。
- **端侧凭据边界**：admin AT 内存化 + `sessionStorage` 恢复 + BroadcastChannel 登出同步（[Auth R1 批次 3](../plans/auth-r1-production-hardening-plan.md)）；mobile-app 使用 Android Keystore 安全存储（自动化；真机证据待补）；小程序当前仍是本地 storage 明文（[Auth 路线图](../roadmap/auth.md) 已登记为后续评估），本轮 `CL-07/08` 需收口其登录/MFA/签名/存储一致性。
- **CSRF/Cookie 边界**：浏览器刷新 cookie 使用 HttpOnly + `SameSite=Lax` + Origin/Referer 校验；R1 已给出“不引入 double-submit”的结论并保留迁移条件（[Auth R1 批次 3](../plans/auth-r1-production-hardening-plan.md)）；设备 cookie 与签名链独立于 AT。
- **多实例失效**：R3 已实现跨实例事件总线（会话撤销、authzVersion、policy 失效、OAuth SSE 结果）与 reconcile 兜底、清理任务与 `/internal/metrics`；见 [Auth R3](../plans/auth-r3-multi-instance-observability-plan.md)。
- **多端传输策略**：`CLIENT_PROFILES` / `LOGIN_CHANNEL_ALLOWED_REALMS` 在 `packages/platform-any/contract/src/client.ts` 显式描述 RT 通道（cookie/body）、CAP/Sign/MFA 能力与允许域。

### 3.3 本轮审计暴露的差距

- 服务端认证内核对令牌/会话/刷新/认证链的一致性与失败关闭仍有 P0/P1 项：`BE-02` / `BE-05` / `BE-06` / `BE-07` / `BE-10` / `BE-11` / `BE-12` / `BE-13` / `BE-16` / `BE-17`（Round 1-A，附 duplicate provider），具体到 token/jwt/session/refresh/mfa/otp/sign 哪个点以 implementation/ledger 逐条为准。
- admin 端 `CL-04/05/06/14` + `MfaVerified` cleanup 与小程序 `CL-07/08` 覆盖客户端刷新/恢复/错误分流/MFA 验证路径的收敛；这与服务端语义必须成对验证，不能只改一端。
- `TS-01/03/04` + 真实 HTTP 矩阵要覆盖刷新轮换、reuse、撤销、过期、跨端/跨 realm、cookie/body 通道等真实边界；仅单测无法证明会话语义。
- 已知设计偏差（[账号定 realm（K7）](../plans/auth-realm-from-account-plan.md) §7.5.1）：MFA 第一因子目前仍先签发 AT/RT（`mfaVerified=false`），业务端点由 MFA guard 拦截，未做到“未完成 MFA 前不建立任何会话”。这不是越权，但在行业视角下属于目标形态未闭合，后续若提高 assurance 要求应纳入加固批次。

### 3.4 推荐轨迹与风险

- **立即（本轮）**：关闭 Round 1-A/客户端相关 finding；按 RFC 8725/9700 清单复核：算法固定/allowlist、`iss/aud/exp` 校验、`kid` 轮换与观测、RT 轮换与 reuse 级联撤销、撤销/会话清理、cookie 标志与 CSRF 边界、日志/URL 脱敏、测试覆盖真实 HTTP 失败路径。
- **短期**：保持“短 AT + 可失效会话/版本”的方向；把多实例收敛、清理任务与指标纳入 runbook 演练；评估 MFA pending session（若安全态势要求“未完成 MFA 不签发可刷新会话”）。
- **后置/触发评估**：DPoP/mTLS 仅在出现高 assurance API、原生/硬件绑定要求、或部署环境需要跨代理 proof-of-possession 时评估；不要在没有客户端密钥管理与验证成本评估前对全站强制。JWKS 对外发布只有在出现外部验证方/多服务验签需求时再考虑，内部 key ring 已足够。
- **风险**：轮换顺序/缓存窗口造成误杀；多实例事件丢失/时序；reuse 检测误报踢掉合法并发刷新（需重试/幂等设计）；Cookie SameSite/子域/CORS 配置回退；小程序明文存储导致设备侧泄露（需与端侧安全存储规划对齐）；MFA pending session 改造波及刷新/登出/客户端恢复，属于难逆设计，需决策记录。

## 4. 认证与 MFA：OPAQUE、passkeys、step-up、恢复与 OTP 滥用

### 4.1 行业现状与代表标准

- **OPAQUE（RFC 9807，2025-07-24，IRTF/CFRG Informational）**：增强型口令认证密钥交换（aPAKE），服务端不获取明文口令，提供前向保密与抗预计算攻击；符合 RFC 8125 的 PAKE 要求。它解决口令传输/存储侧的核心威胁，但仍需配合用户名枚举防护、限流、账号恢复与 MFA 策略；CFRG 共识不等于 IETF Standards Track，选型时应按安全目标而非“RFC 编号”判断。
- **WebAuthn / passkeys**：W3C WebAuthn Level 3 已于 2026-08-25 成为 Recommendation（截至 2026-12-15）；支持 conditional UI、backup eligible/backup state（同步 passkey）、related origin requests、hybrid transport 等。NIST SP 800-63B-4（2025-07）把 phishing-resistant authenticator 提升为 AAL2 至少提供一种、AAL3 必需；同步 passkey 可在 AAL2 使用但 AAL3 不允许。FIDO2/WebAuthn 是当前抗钓鱼与抗凭据重放的主流方向。
- **TOTP 与备用码**：RFC 6238 定义 TOTP；实现应防时间窗内重放（记录 last-used step、限流、失败锁定），备用码应高熵、一次性、哈希存储、可重新生成；MFA 绑定/换绑/停用属于高敏操作，需要 reauth/step-up（本仓已有 MFA reauth ticket 与首次绑定再认证，见 [MFA](../backend/permissions/mfa.md)）。
- **step-up 与认证上下文**：OIDC 用 `acr`/`amr`/`auth_time` 表达认证强度/方法/时间；RFC 9470（2023）定义 `insufficient_user_authentication` 错误与 `acr_values`/`max_age` challenge，让资源服务器请求更高强度或更近期的认证；ASVS 5.0 V7.5 要求敏感操作有再认证/step-up，并把新鲜因子绑定到会话、动作与参数。本仓已有高角色 step-up 与敏感操作二次验证，但协议层的 `acr/amr` 语义尚未作为通用契约。
- **账号恢复**：NIST SP 800-63B-4 要求账号恢复产生通知、恢复强度不能低于登录（恢复旁路 MFA 会抵销 MFA，CWE-640）；OWASP Forgot Password 建议统一响应/时间防枚举、按账号限流、CSPRNG 单次 token、哈希存储、过期/使用后失效、重置后撤销会话、不要自动登录。恢复邮箱/手机号变更应双确认 + step-up。
- **身份规范化与绑定**：RFC 8265（PRECIS）定义用户名 `UsernameCaseMapped`（宽度映射、大小写映射、NFC，禁止兼容等价字符）与 `UsernameCasePreserved`；邮箱/域名涉及 UTS #46/IDNA 处理。工程上要求注册、登录、找回、绑定/解绑使用**同一套规范化策略**，否则一台邮箱可能映射到两个账号；第三方登录不得仅凭未验证 email 自动合并账号；改邮箱/手机会是账号接管原语，应双通道通知/确认并撤销旧会话。
- **短信/邮件 OTP 滥用**：NIST SP 800-63B-4 将 PSTN（SMS/语音）列为 restricted authenticator（RESTA-1/2），要求提供替代方式、提醒风险、审核风险指标；对低熵因子必须限流，连续失败上限（常见上限 100 次）且**生成新验证码不得重置失败计数**。OWASP Credential Stuffing 建议多维度（IP/账号/设备/子网）、突发+长窗口、渐进式响应，谨慎使用硬锁定以免成为 DoS 工具；发送端要按目标标识与请求方双向限额并设日预算，避免短信轰炸与短信费用滥用。

### 4.2 Walnut 已做对的部分

- **多种认证方式并存且分域**：admin realm 支持 OPAQUE、OTP（短信/邮箱）、Google/GitHub/Gitee OAuth；app realm 支持手机/邮箱 OTP 与统一 OPAQUE（2026-12-16 硬切后旧 app 账号密码已移除）；登录通道 × realm 允许集在 contract 与 metadata 显式表达；见 [登录与账号域](../backend/permissions/login-account.md)、[realm 能力矩阵统一计划](../plans/auth-realm-capability-unification-plan.md)、`apps/server/libs/auth/src/modules/opaque/**`、`otp/**`。
- **MFA 完整度较高**：TOTP + 备用码 + WebAuthn、一次性 ticket、首次绑定 reauth、MFA verified 缓存绑 AT、停用最后因子回落、step-up 高角色保护；见 [MFA](../backend/permissions/mfa.md)、`apps/server/libs/auth/src/modules/mfa/**` 与 `apps/server/apps/api/src/modules/auth/modules/mfa/mfa.controller.ts`。
- **OTP 滥用与限流基础**：OTP 发送/校验有冷却、失败计数、按标识/IP/设备/通道日预算、`otp-abuse.service.ts`、CAP/risk guard，且历史批次修过 OTP 锁定/SMS `bizId`/OPAQUE 账号级限流（见 [夜间任务留痕](../plans/overnight-worklog.md) 与 [设备与请求安全](../backend/permissions/request-security.md)）。
- **身份与绑定已有域模型**：`identity/user_identity`、`user_oauth` 等表与绑定/解绑/冲突错误码（部分能力有既定口径）；登录失败与审计有摘要脱敏（见 [错误码目录](../backend/permissions/error-codes.md)）。
- **登录与 MFA 的客户端基础**：admin 有 `MfaRequired`/`MfaVerified` 页面与 reauthModal；小程序有 OTP/MFA 页（旧密码页已随 P2 硬切移除）；移动端有统一 OPAQUE、标准 CAP 与安全存储插件（自动化；真机证据待补）。

### 4.3 本轮审计暴露的差距

- 服务端认证内核（`BE-02` / `BE-05` / `BE-06` / `BE-07` / `BE-10` / `BE-11` / `BE-12` / `BE-13` / `BE-16` / `BE-17`）覆盖 MFA/OTP/OPAQUE/签名/登录入口等路径的修复；具体缺陷条目以 implementation/ledger 为准。
- OAuth/Google 身份绑定与事务（`BE-08` / `BE-18`）涉及第三方登录回调/身份链接的失败一致性与重放/补偿，是账号接管与孤儿数据的高风险面。
- admin 端 `CL-04/05/06/14` + `MfaVerified` cleanup 与 `CL-01/02/03`（MFA 管理 UI）影响第二因子在客户端的不可绕过性与运营能力；`CL-07/08` 覆盖小程序 MFA/登录链路。
- 测试侧 `TS-01/03/04` 与真实 HTTP 矩阵需要覆盖 OTP 重放/限流、MFA 首绑/换绑/停用、恢复路径、跨 realm 等边界。
- 设计偏差：K7 的“MFA 第一因子仍先签发 AT/RT（`mfaVerified=false`）”与 NIST/目标设计的“未完成 MFA 前不建立可刷新完整会话”存在差距，见 [账号定 realm（K7）](../plans/auth-realm-from-account-plan.md) §7.5.1；本轮应先修审计 P0/P1，不要在无决策记录的情况下顺手改协议。
- 文档面：MFA/登录说明与实现之间可能存在过期表述（如历史载体、错误路径），纳入 Round 2 docs cleanup。

### 4.4 推荐轨迹与风险

- **立即（本轮）**：关闭上述认证内核/OAuth 事务/客户端/测试 finding；保持 OPAQUE、现有 MFA/step-up 与限流防线不被回退；核对身份规范化在注册/登录/找回/绑定各入口一致；核对恢复路径强度不低于登录并通知。
- **短期**：评估将 passkeys/WebAuthn 作为管理员和所有用户的可选抗钓鱼因子（WebAuthn 服务端基础已存在）；为 TOTP 增加 last-used-step 防重放注释；梳理 `acr/amr` 风格认证上下文是否值得引入（当前是内部 step-up 语义，若无外部 OIDC 集成可后置）。
- **后置/触发评估**：OPAQUE 与 RFC 9807 的一致性/互操作测试（若外部客户端或规范要求）；MFA pending session（若高风险环境要求“未完成 MFA 不签发任何会话”）；passkeys 主路径（若用户/合规要求抗钓鱼 AAL2/3）；账户恢复多通道与延迟通知（若账号风险上升或合规要求）；SMS OTP 替换/降级（NIST 已将其列为 restricted，若成本/滥用或 AAL 要求提升则优先推进 passkey/TOTP）。
- **风险**：恢复路径成为 MFA 旁路（CWE-640）；身份规范化不一致导致重复账号/绑定冲突；短信 OTP 被短信轰炸/费用欺诈；passkey 同步凭据的备份状态与 AAL 限制；OPAQUE 客户端实现/协议版本差异；MFA pending session 改造波及刷新/登出/客户端恢复，属于难逆设计需决策记录。

## 5. 滥用防护与可观测：共享状态限流、审计不可变、指标基数

### 5.1 行业现状与代表标准

- **共享状态限流**：多副本下必须把计数放在共享存储（Redis 等），并用原子操作（Lua / 单命令）避免 check-then-act 竞态；固定窗口实现简单但有边界突发，滑动窗口/令牌桶更平滑；应使用服务端时间（Redis `TIME`）而非客户端时间，多 key 算法在集群下使用 hash tag 同槽，脚本保持短小。OWASP 建议多维度（账号、IP、设备/指纹、子网）与多窗口（突发 + 长周期）组合，渐进式响应/挑战，避免可被恶意触发的永久锁定；NIST 800-63B-4 对低熵认证器要求失败计数与限流。
- **风险评分与挑战**：基于设备/行为/网络的风险评分 + CAP/step-up 是主流“默认拒绝/渐进验证”而非单一硬拦截；关键是可观测误报与绕过、保留人工/降级路径，不让风控本身成为服务单点。
- **审计不可变**：OWASP Logging Cheat Sheet 建议审计日志 append-only/write-only、最小读取权限、应用角色无 UPDATE/DELETE、日志访问本身被记录、失败/越权事件也记录、禁止记录口令/会话/令牌/密钥等；高合规场景可叠加 WORM（对象锁/保留策略）、哈希链、签名、可信时间戳（RFC 3161）。保留期按合规下限与数据最小化上限自动化管理；NIST SP 800-92 提供日志管理生命周期框架。
- **指标基数与 PII**：Prometheus 最佳实践要求命名空间前缀、基础单位、`_total` 计数后缀、避免把 label 名编进 metric 名；高基数 label（`user_id`、`email`、`ip`、`request_id`、`session_id`、完整 URL）会导致时间线爆炸与 OOM，也可能造成 PII 进入监控系统/违反删除权；应使用 allowlist、路由模板、分桶，并以 `metric_relabel_configs` 作为防线。

### 5.2 Walnut 已做对的部分

- **指标与标签白名单**：`apps/server/libs/observability` 提供指标注册表、登录/4012x/reuse/authzVersion/policy cache 指标与标签白名单，`/internal/metrics` 默认不挂载、Bearer token、nginx `/internal/` 404；见 [审计与指标](../backend/permissions/audit-metrics.md) 与 [Auth R3](../plans/auth-r3-multi-instance-observability-plan.md)。
- **审计与脱敏**：`apps/server/libs/auth/src/modules/audit/auth-audit.service.ts`、`sys_log_auth`、`sys_log_operate` 等审计面，配合日志脱敏 drift spec（`apps/server/apps/api/test/architecture/log-redaction.drift.spec.ts`）、共享掩码工具与日志 URL 只记 path 的规则；历史批次已把敏感键清单做成只增不减门禁（见 [夜间任务留痕](../plans/overnight-worklog.md)）。
- **滥用防线**：OTP 日预算/冷却/失败计数、OPAQUE/CAP/Risk/Sign/Device guard 链、限流模块 `apps/server/libs/throttle/src/**`、设备/IP 维度与 `auth-admission-overrides` 到期检查；运行说明见 [认证运维 Runbook](../backend/permissions/runbook.md)。
- **多实例清理与收敛**：R3 跨实例事件总线、reconcile、清理任务（RT 保留窗口、过期撤销、孤儿/legacy 收敛）与指标；采用“事件广播 + 定期对账”而非只靠一次性广播，符合大规模撤销的常见折中。
- **测试与工具**：日志脱敏/权限覆盖/guard 顺序等 drift spec 与真实 HTTP 矩阵；测试隔离 PG/Redis 的约束见 [测试与故障排查](../backend/permissions/testing-troubleshooting.md) 与 [集成测试与夹具](../testing/integration-testing.md)。

### 5.3 本轮审计暴露的差距

- 服务端认证内核 finding（`BE-02` / `BE-05` / `BE-06` / `BE-07` / `BE-10` / `BE-11` / `BE-12` / `BE-13` / `BE-16` / `BE-17`）与边界测试 `TS-01/03/04` 覆盖限流、失败路径、滥用相关行为；具体哪些属于限流/审计/指标以 ledger 为准。
- 需要确认所有认证/OTP/MFA/密码端点的限流走共享 Redis 且跨实例生效，而不是仅进程内计数；需要持续验证审计记录不被普通运行角色改写/删除、日志/指标不含 PII；`docs debt` 可能包含过期指标/runbook 说明（Round 2-D）。
- 风险评分目前更偏规则/挑战（CAP/Risk guard），缺少可解释的评分/速度类信号的长期数据面；属于演进项而非本轮 P0。

### 5.4 推荐轨迹与风险

- **立即（本轮）**：把服务端认证内核与真实场景测试收口；核对所有安全敏感限流使用共享状态 + 原子语义 + 多维度；确认日志/指标标签白名单与脱敏门禁无回退；审计写入路径与运行角色权限纳入复核。
- **短期**：补充共享限流/多实例踢人/策略失效的运行演练与指标告警；复核审计表权限（应用角色无 UPDATE/DELETE、保留策略与导出）；把指标基数与 PII 检查纳入指标注册评审。
- **后置/触发评估**：WORM/对象锁、哈希链、签名或外部 SIEM 归档（当合规/客户要求或审计证据链需更强不可变性）；风险评分与 velocity/设备指纹（当凭据 stuffing 或短信滥用成为实际事件）；`metric_relabel_configs` 与 Prometheus/OTel 后端治理（当指标规模增长）。
- **风险**：Redis 不可用时限流 fail-open 会放开暴力尝试（安全端点应 fail-closed 或受控降级并告警）；硬锁定被用来 DoS 合法账号；审计日志含 PII 或令牌原文；高基数指标拖垮监控；多实例时钟/脚本阻塞；告警噪声掩盖真实攻击。

## 6. 后端架构与 NestJS 模块设计：Guard、模块边界、事务与测试

### 6.1 行业现状与代表实践

- **NestJS 生命周期与职责**：中间件 → Guard → 拦截器（前）→ Pipe → handler → 拦截器（后）→ 异常过滤器；Guard 只做认证/授权，不应依赖尚未校验的 DTO（Guard 早于 Pipe）；依赖 body 字段的授权应下移到 service/领域层；中间件早于 Guard，不能假设 `request.user` 已存在。全局增强器应通过 `APP_GUARD`/`APP_INTERCEPTOR` 等 provider 注册以获得 DI 与测试模块一致性；`@Global()` 只应用于真正的基础设施/端口绑定，业务模块显式 import，避免隐式全局耦合。
- **请求上下文**：用 `AsyncLocalStorage` 做请求级关联/身份/租户上下文优于 `Scope.REQUEST` 的注入链冒泡；但要注意从中间件进入上下文、Guard 写入主体、单例不可保存可变请求字段、拦截器需包裹订阅而非只包裹 `next.handle()` 构造、Passport strategy 的 `validate` 可能拿不到 ALS 等限制。
- **事务边界与跨存储副作用**：数据库事务无法覆盖 Redis/HTTP/队列；双写存在“DB 提交而 Redis 失败/Redis 成功而 DB 回滚”的经典不一致。常见做法是**把业务变更与 outbox 事件写在同一本地事务**，再异步投递（至少一次、消费端幂等）；缓存失效放在 after-commit，并以版本/世代 + TTL 兜底；认证关键路径不应把授权判断建立在可能过期的缓存上，不能在持有数据库连接时执行 KDF/外部 HTTP。
- **测试策略**：认证/授权/会话类必须真实 NestJS 进程 + 真实 HTTP + 真实 PostgreSQL/Redis（Testcontainers 或本仓隔离机制），外部短信/邮件仅在 provider 边界替换；测试数据用场景 seed/账号矩阵并每轮隔离清理；契约测试用 OpenAPI 校验 + 需要时 Pact 等消费者驱动契约；架构 fitness/drift 测试固化 Guard 顺序、权限元数据覆盖、realm 权威来源、日志脱敏等不变量；失败路径/并发/故障注入与正常路径同等重要。

### 6.2 Walnut 已做对的部分

- **分层与组合根**：NestJS 内部 monorepo 六层 libs + `apps/server/apps/{api,worker,cli}` 组合根（ADR 0022）；`@Global()` 主要限定在端口绑定/基础设施（如 `apps/server/apps/api/src/app/core.module.ts` 的授权/数据权限/踢下线/风险评估端口绑定），业务模块显式 import，并有 `core-module-scope.drift.spec.ts` 等守卫。
- **Guard 链与架构 drift spec**：`apps/server/apps/api/test/architecture/` 下有 `guard-order.drift.spec.ts`、`auth-metadata-coverage.drift.spec.ts`、`realm-authority.drift.spec.ts`、`authorization-port.drift.spec.ts`、`permission-coverage` 相关 spec、`auth-entry.drift.spec.ts`、`core-module-scope.drift.spec.ts`、`log-redaction.drift.spec.ts` 等，把“顺序/覆盖/权威/边界/脱敏”变成机械门禁；这是本仓相较一般 Nest 项目的重要优势。
- **认证上下文与策略**：`AuthContext` 中间件 + `AuthContextFinalize`、`RealmGuard`、`AuthPolicyService`、全局 Enforce/默认拒绝、元数据清单与覆盖报告已落地（见 [Auth 内核重构计划](../plans/auth-kernel-refactor-plan.md) 与 [后端架构与模块结构](../backend/architecture.md)）。
- **真实测试基建**：集成测试按轮隔离 PG 库与 Redis 逻辑库/键前缀，`apps/server/apps/api/test/server-e2e/` 提供真实子进程 + 真实 HTTP + 隔离 PG/Redis；`apps/server/AGENTS.md` 与 [集成测试与夹具](../testing/integration-testing.md) 明确“不用 mock 代替认证链”；e2e 在 `apps/e2e/`。
- **契约与生成物**：OpenAPI → `packages/generated/api-types` 生成链、contract 快照/权限/路由门禁、`openapi:check` 与 `contract:diff` 已接入门禁；见 [前后端契约收口计划](../plans/contract-completion-plan.md) 与 [前后端契约方案评估](../industry-research/frontend-backend-contract-assessment.md)。
- **多实例与事务基础设施**：R3 事件总线/reconcile；`@WalnutTx`/`em` 与 after-commit 缓存失效已有约定（[PostgreSQL 事务](../backend/transactions.md)）。

### 6.3 本轮审计暴露的差距

- **重复 provider / 认证模块装配**：Round 1-A 明确包含 duplicate provider 清理；这类问题会掩盖模块边界、导致 DI 图重复实例或行为不一致，必须以组合根与模块图测试固化。
- **OAuth/Google 事务**：`BE-08` / `BE-18` 说明外部回调/身份绑定/副作用的事务边界仍需收口（见 §3/§4）。
- **授权与系统域边界**：`BE-04` / `BE-09` / `BE-15` / `BE-01` 需要按模块边界与单一权威修复；`BE-03` 需要 seed parity。
- **测试资产与真实场景**：`TS-01/03/04` + 真实 HTTP 矩阵是 Round 2 重点；历史教训是“单测/集成绿但真实端失败”，必须补跨层场景与失败路径测试，不能只扩单元测试。
- **文档债**：行为、错误码、计划状态与测试说明可能滞后于代码（Round 2-D），且代码变化后必须同步门禁。

### 6.4 推荐轨迹与风险

- **立即（本轮）**：修复 duplicate provider 与事务边界；用 drift spec 固化新增不变量；补真实 HTTP 场景矩阵与故障注入；保持组合根 + 端口绑定 + 显式模块导入，不把 `@Global()` 扩散到业务模块。
- **短期**：若跨存储副作用在失败注入下仍出现不一致，再评估 outbox 表/补偿任务的落地范围（不必一开始就引入完整消息队列）；把测试夹具/场景 seed/清理规则文档化；继续扩展 OpenAPI 安全元数据（已知后续项：权限/角色/Device/Sign/CAP 未在 OpenAPI 表达）。
- **后置/触发评估**：引入外部消息/工作流系统、完整 outbox 基础设施（当跨库/跨服务副作用显著增加或故障注入证明本地补偿不可靠）；外部授权引擎（见 §2）；多租户分区/RLS 架构（当产品进入多租户）。
- **风险**：并行 Agent 修改同一模块文件导致合并遗漏；`@Global()` 端口绑定形成隐式依赖循环；ALS 在 Passport/异步边界丢失或单例可变状态串请求；在事务内做 KDF/外部 HTTP 造成连接耗尽；只用 mock/service 直调测试造成假绿；测试环境污染 dev 数据；事务与缓存/事件顺序错误导致“看起来成功”。

## 7. Walnut 对账结论：Top 8 优先级建议

| 优先级 | 结论                                                                                                                                                                                                           | 对应动作/触发                                                                                      |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1      | **先收口服务端认证内核 P0/P1**：`BE-02/05/06/07/10/11/12/13/16/17` + duplicate provider；坚持单一权威、默认拒绝、失败关闭，不叠补丁。                                                                          | 本轮 Round 1-A；每条 finding 红→绿测试 + 真实 HTTP/PG/Redis 回归。                                 |
| 2      | **授权与系统域按现有自研 PDP 收口，不换引擎**：`BE-04/09/15/01` + seed parity `BE-03`；继续以 DB RBAC 为真源、缓存版本化与 RLS 双保险。                                                                        | Round 1-B + R2-A；触发外部引擎的条件见 §2.4（ReBAC/多租户/policy-as-code 运营需求）。              |
| 3      | **OAuth/Google 事务边界与失败一致性**：`BE-08/18`；外部 provider 调用移出事务，副作用 after-commit/幂等/补偿，防重放与孤儿数据。                                                                               | Round 1-C；真实 HTTP 故障注入；若跨存储副作用持续失败再评估 outbox。                               |
| 4      | **客户端凭据与 MFA 路径收敛**：admin `CL-04/05/06/14` + `MfaVerified` cleanup；miniapp `CL-07/08`；AT 内存化、cookie/body 通道、错误分流与登录/MFA 页面一致。                                                  | Round 1-D/E；按用户可见路径跑单测/构建/相关 e2e；人工证据缺口如实登记。                            |
| 5      | **边界与真实场景测试成为门禁**：`TS-01/03/04` + 真实 HTTP 矩阵；场景 seed/账号矩阵、失败与并发路径、drift spec、隔离 PG/Redis。                                                                                | Round 2-C；接入 `test:security`/`test:integration`/`server-e2e`/e2e 适当归属，修前能红、修后能绿。 |
| 6      | **会话/令牌沿现有路线深化，不重写协议**：保留 key ring/`kid`、RT 轮换与 reuse、会话撤销/版本、AT 内存与 CSRF 边界；按 RFC 8725/9700 复核缺口；DPoP/mTLS/JWKS 对外仅在触发条件出现时评估。                      | 随 R1 修复复核；外部验证方/高 assurance API/跨代理 proof-of-possession 触发。                      |
| 7      | **认证与 MFA 走“先修补、后按触发升级”**：审计修复优先；OPAQUE 对齐 RFC 9807、passkeys/WebAuthn、`acr/amr` step-up、恢复通知与身份规范化、SMS OTP 受限/限流按风险评估后置推进；MFA pending session 需决策记录。 | 先完成 R1-D/E 与 R2-B；AAL2/3、抗钓鱼、SMS 滥用、恢复路径风险上升时触发。                          |
| 8      | **可观测与治理闭环**：共享状态限流 + 多维度窗口、审计不可变/最小权限、指标基数与 PII 白名单继续守住；收口 admin 策略/会话/MFA UI 与文档清理，完成 review/ledger/decisions/worklog。                            | Round 2-B/D/E；WORM/哈希链/SIEM 在合规或证据链要求时触发；不在本轮引入外部 PDP/引擎。              |

## 8. 未核实 / 时效声明

- **外部标准与项目状态**：本文标准状态、RFC 编号与产品能力为 2026-12-15 检索结果；IETF/NIST/W3C/OWASP 与开源项目（OpenFGA、Cerbos、OPA、Casbin、CASL、Cedar 等）仍在演进，后续复核以文末官方链接为准。
- **未做外部实测**：本轮未在 Walnut 上实装或压测外部授权引擎、DPoP/mTLS、passkeys、WORM/SIEM 等方案；性能、运维与兼容性判断属于基于公开文档的方案评估，不是本仓实测结论。
- **审计 finding 编号**：`BE/CL/TS` 的逐条证据、严重级别与关闭状态以 [本轮总计划](../plans/auth-module-audit-plan.md)、implementation 报告、ledger 与 review 为准；本文只按批次归属引用编号，不把批次概览当作逐条根因结论。
- **仓库路径**：本文引用的 repository 路径以 2026-12-15 分支 `feat/auth-module-audit`（起点 `95719150`）为准；后续代码移动以当前仓库与文档站现状页为准。

## 9. 参考链接

### 9.1 标准与规范

- [RFC 8725 — JSON Web Token Best Current Practices](https://www.rfc-editor.org/rfc/rfc8725)
- [RFC 7517 — JSON Web Key (JWK)](https://www.rfc-editor.org/rfc/rfc7517)
- [RFC 9700 — Best Current Practice for OAuth 2.0 Security](https://www.rfc-editor.org/rfc/rfc9700)
- [RFC 9449 — OAuth 2.0 Demonstrating Proof of Possession (DPoP)](https://www.rfc-editor.org/rfc/rfc9449)
- [RFC 8705 — OAuth 2.0 Mutual-TLS Client Authentication and Certificate-Bound Access Tokens](https://www.rfc-editor.org/rfc/rfc8705)
- [RFC 9470 — OAuth 2.0 Step Up Authentication Challenge Protocol](https://www.rfc-editor.org/rfc/rfc9470)
- [RFC 7009 — OAuth 2.0 Token Revocation](https://www.rfc-editor.org/rfc/rfc7009)
- [RFC 6585 — Additional HTTP Status Codes (429)](https://www.rfc-editor.org/rfc/rfc6585)
- [RFC 6238 — TOTP: Time-Based One-Time Password Algorithm](https://www.rfc-editor.org/rfc/rfc6238)
- [RFC 8265 — PRECIS Usernames and Passwords](https://www.rfc-editor.org/rfc/rfc8265)
- [RFC 9807 — The OPAQUE Augmented Password-Authenticated Key Exchange (aPAKE) Protocol](https://www.rfc-editor.org/rfc/rfc9807)
- [NIST SP 800-63B-4 — Digital Identity Guidelines: Authentication and Authenticator Management](https://csrc.nist.gov/pubs/sp/800/63/B/4/final)
- [NIST SP 800-207 — Zero Trust Architecture](https://csrc.nist.gov/pubs/sp/800/207/final)
- [NIST SP 800-162 (Update 2) — Guide to Attribute Based Access Control (ABAC)](https://csrc.nist.gov/pubs/sp/800/162/upd2/final)
- [NIST SP 800-92 — Guide to Computer Security Log Management](https://csrc.nist.gov/pubs/sp/800/92/final)
- [W3C WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/)
- [Unicode UTS #46 — Unicode IDNA Compatibility Processing](https://www.unicode.org/reports/tr46/)
- [Google Zanzibar 论文（USENIX ATC 2019）](https://www.usenix.org/system/files/atc19-pang.pdf)

### 9.2 安全基线与实践指南（OWASP 等）

- [OWASP Application Security Verification Standard (ASVS)](https://owasp.org/www-project-application-security-verification-standard/)
- [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [OWASP Cross-Site Request Forgery Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- [OWASP Credential Stuffing Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Credential_Stuffing_Prevention_Cheat_Sheet.html)
- [OWASP Multifactor Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html)
- [OWASP Forgot Password Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)
- [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- [OWASP Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
- [FIDO Alliance — Passkeys](https://fidoalliance.org/passkeys/)

### 9.3 开源方案与产品文档

- [OpenFGA — Concepts](https://openfga.dev/docs/concepts)
- [Cerbos — Documentation](https://docs.cerbos.dev/)
- [Open Policy Agent (OPA) — Documentation](https://www.openpolicyagent.org/docs/latest/)
- [Casbin — Overview](https://casbin.org/docs/overview)
- [CASL — Documentation](https://casl.js.org/)
- [Cedar — Policy Language Documentation](https://docs.cedarpolicy.com/)
- [PostgreSQL — Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- [NestJS — Guards](https://docs.nestjs.com/guards)
- [NestJS — Modules](https://docs.nestjs.com/modules)
- [NestJS — Async Local Storage](https://docs.nestjs.com/recipes/async-local-storage)
- [Microservices.io — Transactional Outbox Pattern](https://microservices.io/patterns/data/transactional-outbox.html)
- [Prometheus — Metric and Label Naming](https://prometheus.io/docs/practices/naming/)
- [Redis — Rate Limiting Tutorial](https://redis.io/tutorials/howtos/ratelimiting/)
- [Testcontainers for Node.js](https://node.testcontainers.org/)
- [OpenAPI Specification](https://spec.openapis.org/oas/latest.html)
- [Pact — Contract Testing Documentation](https://docs.pact.io/)

### 9.4 本仓对照入口

- [Auth 权限模块夜间全量审计与修复计划（2026-12-15）](../plans/auth-module-audit-plan.md)
- [权限与认证（Auth）路线图](../roadmap/auth.md)
- [Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)
- [Auth 内核重构计划（K0–K6）](../plans/auth-kernel-refactor-plan.md)
- [Auth R1 生产化收口](../plans/auth-r1-production-hardening-plan.md)
- [Auth R2 授权与策略管理](../plans/auth-r2-policy-management-plan.md)
- [Auth R3 运维观测与多实例](../plans/auth-r3-multi-instance-observability-plan.md)
- [账号定 realm（K7）](../plans/auth-realm-from-account-plan.md)
- [权限与安全手册](../backend/permissions/index.md)
- [登录与账号域](../backend/permissions/login-account.md) · [Token 与会话](../backend/permissions/token-session.md) · [MFA](../backend/permissions/mfa.md) · [授权](../backend/permissions/authorization.md) · [数据权限](../backend/permissions/data-scope.md) · [审计与指标](../backend/permissions/audit-metrics.md)
- [认证权限反复 review 的根因](../reports/review/backend/auth-repeated-findings-root-cause.md)
- [多账号域/端类型/会话/授权收口调研](../industry-research/auth-enforcement-architecture-research.md)
