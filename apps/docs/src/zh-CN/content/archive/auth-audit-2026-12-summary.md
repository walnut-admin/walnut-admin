# Auth 审计（2026-12）归档摘要

> **归档说明**：本文冻结，记录 2026-12-15 → 2026-12-20 Auth 权限模块审计「当时怎么判断、失败教训、归宿」；不作为现状。现状看 [Auth 路线图](/content/roadmap/auth)、[权限与安全](/content/backend/permissions/)、[签名与加密体系](/content/shared/sign)。
> **原文去向**：六件套（审计总计划、遗留台账、决策记录、最终收口计划、实施报告、评审快照）正文已退役，Git 历史可查；评审快照保留在 [评审](/content/reports/review/backend/auth-module-audit-2026-12-15)。结论见 [收口报告](/content/reports/auth-audit-2026-12)。

## 当时在解决什么

Auth 从「内核能力已具备」推进到「所有端、所有登录方式、同一条真实链路可交付」。四路只读审计（认证内核 / 授权与系统域 / OAuth 事务 / 客户端与测试）暴露的问题按 `BE` / `CL` / `TS` / `REV` 编号登记；每批带验证与回滚口径，收口波次再按 `AU-*` 逐条关闭。

## 关键决策（压缩版）

- **D-01..D-13**：OTP 注册域由可信载体决定；身份 `status` / `verified` 统一不变量；目标保护按绑定角色；生产禁 observe；入口策略读失败 fail-closed；Refresh Redis 错误三态；seed 最小权限；事务 advisory 锁串行化；架构类延后项必须带触发条件。
- **O-01..O-10**：Realm 隔离保留 + 能力矩阵统一（双域 / 中立 QR / 注册域）；统一 OPAQUE 与旧 app-password 硬切；原生 / 桌面 CAP 策略；设备 `active=false` 语义修正；多实例与 libs 边界；移动端验收；「记住我」保留加密保存口令（残余风险接受）。
- **O-11..O-13**：miniapp 全量上线 CAP / OPAQUE；严格 `opaque-v1`；Policy Center v1（observe / enforce 五族）；env 单一注册表与旧开关退役。
- **O-14..O-26**：架构收敛；TOTP secret 永不重显 / 备用码再生成 / 时间步重放保护；app realm 账号互联与 MFA；多实例工程收口（CAP 共享存储、跨实例失效、实例身份、socket、观测）；桌面 loopback 渐进增强与只读诊断；Q4 SSE / Q5 抗截图正式 won't-do；人工门禁与 30 天观察外部化；fresh-seed 默认值与 failClosed 断言。

决策原文的完整展开已随台账退役；决策结论落到 [ADR 0043](/content/adr/0043-auth-realm-capability-unification-and-unified-opaque) – [0049](/content/adr/0049-desktop-loopback-progressive-enhancement-diagnostics)、[0052](/content/adr/0052-client-business-request-layer-and-business-group) – [0057](/content/adr/0057-realm-permission-convergence)。

## 失败教训（写文档的人看这里）

1. **同一状态抄六处**：计划、台账、决策、收口、实施报告、评审各写一遍 AU 状态，任何一条变化都要改六处 —— 漂移是必然。**一个事实只留一个家**；过程正文完成即走。
2. **追记堆叠**：每轮在原文末尾加一段，读者无法判断哪段算数。**现行页直接改正文**；为什么变进 ADR；一次性读数进 report。
3. **审计结论写成流水账**：逐条处置表对审计有用，对后来者没有用。归档只留「决策 + 教训 + 归宿」，细节交给 Git。
4. **把工程关闭写成发布通过**：`AU-*` 关闭 ≠ 真机 / 生产验证通过。外部门禁必须单列，并明确「未执行」。
5. **复审反复发现同类问题**：根因是「只修一个调用点、没有把不变量写回架构页」。修完要把不变量写进 [后端架构](/content/backend/architecture) 与 [权限与安全](/content/backend/permissions/)，让下一次改动能照着判。

## 归宿

| 当时的东西                  | 现在该看                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 审计结论 / 未验边界         | [收口报告](/content/reports/auth-audit-2026-12)                                                                                                  |
| 评审发现（时点快照）        | [评审快照](/content/reports/review/backend/auth-module-audit-2026-12-15)                                                                         |
| 决策（为什么）              | [ADR 索引](/content/adr/)（0043–0049、0052–0057）                                                                                                |
| 当前认证方向 / 阶段         | [Auth 路线图](/content/roadmap/auth)                                                                                                             |
| 当前参考事实                | [权限与安全](/content/backend/permissions/)、[认证全链](/content/backend/modules/auth)                                                           |
| 多实例 / 真机等外部发布门禁 | [多实例就绪清单](/content/plans/auth-multi-instance-readiness)、[移动端真机验收清单](/content/plans/mobile-app-real-device-acceptance-checklist) |
| 原始台账 / 逐条处置         | Git 历史（`plans/auth-module-audit-2026-12-15-ledger.md` 等旧路径）                                                                              |
