# ADR-0061: 响应签默认覆盖与端无关策略

**Date:** 2026-12-27
**Status:** Accepted

## Context

此前的响应签只对共享白名单内的成功响应强制签名，并在 Policy Center 用 `auth.response-sign.runtime` 的若干扩展字段按路径、匿名 / 无会话、错误壳等维度选择性开启。覆盖范围随客户端、路径和策略配置变化：同一类响应在不同端、不同路径上可能签、也可能不签，客户端还要按 path 判断缺头是否 fail-closed。策略族与白名单成为第二份「哪些响应该签」的真源，难以解释与审计。

用户已拍板「多端一致」：采用精简、端无关的默认覆盖，不引入新请求头，不保留旧客户端双轨。响应签的目标是完整性校验的默认一致性，不是加密或授权；没有签名材料的协议客观例外必须如实说明，不能伪装成已签。

## Decision 1: 删除响应签路径白名单与运行期策略族

- 删除成功响应的路径 / 高价值端点白名单、`extraPaths` 机制，以及 `anonymous` / `signFree` / `errorShell` 等按上下文选择性开启的策略字段；Policy Center 不再提供 `auth.response-sign.runtime` family。
- 不新增请求头、不保留旧客户端双轨；客户端与服务端按同一默认签名计划实现。错误码枚举、错误表现层与对应文档同步收敛。
- 响应签仍只使用 `resp-v3` 信封；版本头与 nonce 的现行机制保留。

## Decision 2: 服务端默认签发规则

- 除 `@FreeResponse`、raw / 非信封响应、无签名材料，以及**签名材料引导端点**等协议客观例外外，**有签名计划就签**。
- 签名材料引导端点由 `@WalnutAdminDecoratorResponseSignBootstrap()` 显式标注：`POST /system/device/initial`、`/security/sign/{challenge,initial,aes-key,reset}`、`GET /security/rsa/public-key`。这些响应本身用于交付或重置请求签材料（如 `aesKey` 正在响应体中下发、或客户端刚丢失本地密钥），客户端在解包该响应前尚不持有材料、无法验签；服务端跳过响应签，端点仍走正常信封 / 加密 / 请求签 / 准入。这不是路径策略或可配置白名单。
- 已验证 v3 会话（`sk1-`）的成功信封响应**全路径恒签 `kResp`**，不再匹配路径白名单。
- 安全 4xxxx 错误壳（`data === null`、无 `_devMsg` / stack / trace 的纯错误壳）默认签；签名材料按可用上下文选择。
- 无会话上下文但设备 `aesKey` 与 nonce 可用时，成功信封响应**全路径用 `kRespDevice`** 签；不再按 clientType 或 path 选择性开放匿名 / 无会话签名。
- 签名对象是**字段加密后的最终 wire body**，不是加密前对象；签名写出失败不阻断业务，但必须通过受控指标与诊断日志可见。

## Decision 3: 客户端验签与恢复规则

- 成功信封**缺签名头**时，仅当「本次请求属于已签名 v3 会话请求」才 fail-closed（40099 `kind='response-signature'`）；不再按 path 判定。
- 非已签名 v3 会话请求（未附 `sk1-`）的响应验签若因客户端本地没有可用签名材料而失败（`credentials-unavailable`，例如原生端登出 / 清会话后清掉内存 `aesKey`），按无签名材料的客观例外跳过验签并记录响应签 telemetry（`phase='skipped'`），回退原响应处理流程；已签名 v3 会话请求缺材料仍严格 fail-closed（40099）。
- 错误壳带头必须验签；缺头走原恢复路径（不再有按策略开启的 best-effort 错误壳签名语义）。
- raw 响应跳过响应验签；40099 不触发恢复；验签失败不 refresh、不重签、不清态、不重试。
- 配置响应验签的客户端请求禁用 HTTP 客户端缓存（`_cache=false`）与 GET 去重窗口（`_throttle=0`），避免旧响应 / 旧 nonce 命中绕过本次验签。
- 响应签的成败不影响服务端业务结果落库；客户端仍必须区分业务错误码与响应签失败。

## Decision 4: SignFree 请求的同步请求策略

- 管理端 refresh 等无需请求签的端点不再发送 `sk1-` 签名头；客户端只在需要请求签的同步请求上附加 sk1。
- 这只调整同步请求的附加头策略，不影响会话认证、请求签验签、响应签或错误恢复；不是认证语义变更，也不新增开关。

## Decision 5: 诚实边界

- 首次原生登录 / 冷启动尚无预置密钥、签名材料引导端点（材料正在下发或刚重置）、`@FreeResponse`、raw / 非信封响应属于无签名材料或协议客观例外，不承诺凭空签，也不以零密钥 / 占位符号伪装签名。
- 响应签证明响应来自持有对应材料的一方，不提供加密、不可否认签名、授权判断或身份真实性；授权继续由 Guard / RBAC / 策略负责。
- 不新增请求头、不保留旧客户端双轨；旧请求头 / 旧策略字段不形成兼容面。

## Alternatives considered

- **保留路径白名单与 `extraPaths`**：能只保护「高价值」响应，但覆盖范围随路径配置漂移，客户端需要按 path 判断，且无法做到多端一致；否决。
- **保留 `anonymous` / `signFree` / `errorShell` 运行期策略并默认开启**：仍会在 Policy Center 留下一套可关闭 / 可降级的第二真源，读失败与配置差异会破坏默认一致性；否决。
- **引入新请求头声明「需要响应签」**：需要服务端 / 四端 / 旧客户端同时改造并形成双轨，违反「不引入新请求头、不保留旧客户端双轨」的方向；否决。
- **无材料时用零密钥或占位值签名**：会制造虚假的完整性保证，客户端无法区分；否决，按客观例外如实说明。
- **把响应签当加密或授权**：会错误替代权限、机密性或不可否认性边界；否决。

## Consequences

- 正面：成功响应与安全错误壳的签名覆盖不再依赖 path / clientType / 策略配置；客户端缺头判定只与已签名 v3 会话请求相关；响应签只有一套默认规则，易审计、易测试。
- 负面：部分原先不签的响应现在统一签名，服务端派生与写头成本上升；首次原生登录 / 冷启动、签名材料引导端点与 raw / `@FreeResponse` 仍是客观例外；客户端需要升级到统一验签 / 恢复语义，不提供旧客户端双轨。
- 约束：不再新增响应签路径白名单或运行期策略族；不手改生成物，Policy Center registry / catalogVersion、契约快照、错误码文档、证据矩阵与测试随实现同批更新；不把响应签声称为加密或授权。
- 实现状态：本轮按上述目标统一服务端签发、客户端验签、Policy Center / 契约 / 指标 / 文档与证据；真实端证据仍需在发布门禁中补验，不把自动化结果写成真机已验收。

## Related

- [ADR-0055](./0055-session-p256-v3-request-signing.md) — 每会话 P-256 请求签名；其响应签策略与白名单部分由本 ADR 取代。
- [ADR-0054](./0054-request-signing-hardening-v2-and-device-proof.md) — 请求签名 v2 与设备证明方向。
- [ADR-0059](./0059-unified-account-role-permission-and-multiclient-access.md) — 统一账号—角色—权限与多端准入。
- [ADR-0060](./0060-unified-permission-model-migration-boundaries.md) — 本轮迁移边界与验收。
- [签名与加密体系](/content/shared/sign) ｜ [设备与请求安全](/content/backend/permissions/request-security) ｜ [安全与 guard 链](/content/backend/modules/security)。
