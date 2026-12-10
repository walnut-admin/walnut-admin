# 夜间任务留痕（Overnight Worklog）

> **定位**：所有夜间全自主任务的**实时留痕真源（append-only）**。记录「做了什么、谁做的、到哪一步、留了什么」；技术细节仍以各任务自己的决策文档 / ADR / 计划篇为准，本文件不复述。
> **维护方式**：主对话只做调度与核验，每完成一个阶段即追加一行状态与 commit；不删除历史，纠错用「更正」行。
> **读者**：次日早晨的所有者；后续夜间任务开工前先读上一夜的「遗留登记」。
> **约定**：
>
> - 每夜一个 `## YYYY-MM-DD · 主题` 节，含「范围 → 阶段表 → 时间线 → 决策 → 遗留登记 → 门禁」。
> - 状态取值：`待开始` / `进行中` / `已完成` / `阻塞（需拍板）` / `已回滚`。
> - 遗留必须进表：`级别（P0/P1/P2）| ROI（高/中/低）| 处理（本轮做 / 下轮 / 登记不实施）| 原因与触发条件`。
> - 新增 `TODO` / `FIXME` 必须带遗留 ID 或 issue 指针，否则 review 打回。
> - 不写会腐烂的计数（包数 / 文件数 / 用例数只在当次门禁记录里出现）。

## 2026-12-10 · 后端认证/权限内核改造（P0 → P1 → P2）+ 小程序 wave 复审

### 范围与前置

- 输入文档：[Sa-Token 调研](../industry-research/sa-token-auth-system-research.md)、[多端认证与权限升级计划](../plans/auth-multi-client-upgrade-plan.md)、[AUTHZ 专项审查](../review/backend/auth-permission-audit.md)。
- 基线：`caebd13c`（小程序 wave 已提交；工作区干净）。
- 口径：不引入 Sa-Token / Casbin / 外部 IdP；借概念自研 NestJS 内核；D1-D6 按计划推荐默认值拍板（用户已授权）。

### 阶段表

| 阶段 | 内容                                                                                  | 执行          | 状态   | commit |
| ---- | ------------------------------------------------------------------------------------- | ------------- | ------ | ------ |
| A    | 小程序 wave 复审（6 个提交）+ 文档同步                                                | Agent（并行） | 进行中 | —      |
| B    | 后端 P0 安全止血：MFA / authzVersion / 覆盖门禁 / RT-session / 角色 live / OTP / 提权 | Agent（串行） | 进行中 | —      |
| C    | 后端 P1 多端内核：realm / clientType / client policy / RT 通道 / 会话管理 / 绝对 TTL  | Agent（待 B） | 待开始 | —      |
| D    | 后端 P2 授权抽象：Provider / Matcher / 缓存分层 / 数据权限收口 / 审计                 | Agent（待 C） | 待开始 | —      |
| E    | 多轮并行复审（安全 / 架构 / 回归 → 修复 → 再复审）                                    | Agent × 多轮  | 待开始 | —      |
| F    | 全量门禁（prepush）+ 早晨汇总                                                         | 主对话        | 待开始 | —      |

### 时间线

| 时间  | 事件                                           |
| ----- | ---------------------------------------------- |
| 21:5x | 夜间任务启动；A、B 两线并行派出                |
| —     | 各阶段完成后在此追加（含耗时、门禁结果、异常） |

### 决策记录

1. **借概念不借框架**：不引入 Sa-Token 依赖、不新增全局 `APP_GUARD`；realm/clientType/authzVersion 校验进现有 JwtAccessGuard/Strategy。
2. **D1**：单 `sys_user` + `realm` 列（admin/app），角色/菜单加 realm，现有行回填 admin。
3. **D2**：非浏览器端 RT 走 body/header + 端侧安全存储；小程序登录走微信一键 + 手机号 + OTP。
4. **D3**：clientType = `admin-web` / `admin-desktop` / `miniapp` / `mobile-app`。
5. **D4**：P0 覆盖门禁 + live membership；P2 再抽 AuthorizationProvider + 通配符；独立权限表按默认**不建**（除非 P2 证据要求）。
6. **D5**：会话绝对上限 admin 7 天 / app 30 天，按 client policy 可配。
7. **D6**：不引入策略引擎 / IdP，保留触发条件。

### 遗留登记

| ID  | 来源 | 级别 | ROI | 处理 | 说明             |
| --- | ---- | ---- | --- | ---- | ---------------- |
| —   | —    | —    | —   | —    | 各阶段完成后回填 |

### 门禁记录

- 基线（2026-12-10 小程序 wave）：miniapp 70 unit / 9 runtime / 9 e2e；utils 68；motion 3；mobile-app 17；size 1481.1 KB；`prepush` 38/39 通过（1 段 oasdiff 本机跳过）。
- 本夜各阶段门禁完成后在此追加。

## 模板（后续夜间任务复制）

```text
## YYYY-MM-DD · 主题
### 范围与前置
### 阶段表
### 时间线
### 决策记录
### 遗留登记
### 门禁记录
```
