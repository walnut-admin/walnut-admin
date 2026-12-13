# 小程序（miniapp）路线图

> **定位**：`apps/miniapp` 微信小程序载体的路线图。当前是 **app realm** 客户端；K7 后同一客户端
> 由登录账号决定 realm，管理员账号登录后可成为 **admin-web 的扫码确认端**。
> 共享前置与 realm / clientType 口径见 [路线图总览](./index.md)。
>
> **状态**：进行中。weapp-vite / wevu 迁移、登录（OTP / 密码 / 可选 openid）、页面 registry 与守卫
> 已落地；**扫码页尚未建**，Q-App 未开始；真机 / DevTools 证据待补齐。
>
> **一句话判断**：小程序现在缺的不是登录，而是「扫码入口 + K7 后的管理员确认」；
> 在 K7 定稿前，管理员账号登录小程序仍会被 40137 拒绝，这是当前事实，不是待修的 bug。

## 0. 定位与边界

- **一个载体一份客户端**：`@walnut/miniapp` 是小程序唯一客户端；不按 realm 拆成两个小程序，
  也不复制 admin 的业务面。
- **clientType 是 `miniapp`**：它是载体传输形态；当前 realm 固定为 app，K7 后由账号决定。
  K7 前登录页仍提示「管理端账号请使用 admin 端登录」，K7 后该提示与准入策略需要一起改，
  不是已完成事项。
- **页面集合构建期固定**：`app.json` 的 `pages` / `tabBar` 必须编译期声明；新增扫码页必须进
  `src/app-page-registry.ts`，运行期只能投影顺序 / 文案 / 图标 / 可见性，不能注册新页面。
- **不做**：微信高级生态（开放平台网站应用 / Web OAuth / 手机号快速验证 / 微信扫码登录）；
  app realm 用户确认 admin-web（跨 realm 不打开）；用小程序绕过服务端 CAP / Sign / 设备链。

## 1. 现状基线（代码证据）

| 能力         | 现状                                                                                                                | 主要证据                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 框架         | weapp-vite 7 + wevu + Vue SFC（无 vDOM）；Wot UI + Tailwind 4；Taro 已退场                                          | `apps/miniapp`、`apps/miniapp/AGENTS.md`                                                                        |
| 页面与 tab   | `src/app-page-registry.ts` 是构建期页面真源：tab 成员、普通页与隐藏登录页；`defineAppJson` 由 registry 生成         | `apps/miniapp/src/app-page-registry.ts`                                                                         |
| 登录方式     | 手机 / 邮箱 OTP 主卡片；密码模式（B4）；基础 openid 登录仅在能力探测开启 + 本地开关允许时渲染，默认不显示；协议勾选 | `apps/miniapp/src/pages/login/index.vue`、`apps/miniapp/src/api/otp.ts`、`apps/miniapp/src/api/app-password.ts` |
| 当前登录边界 | 管理员账号在小程序登录会被 40137 拒绝；登录页提示「管理端账号请使用 admin 端登录」                                  | `apps/miniapp/src/pages/login/index.vue`、[登录账号口径](../backend/permissions/login-account.md)               |
| 会话与守卫   | token store 为 storage 唯一真源；三层路由守卫；请求层复用 `@walnut/http`（ADR 0041）                                | `apps/miniapp/src/pages/login/guard.ts`、`apps/miniapp/AGENTS.md`                                               |
| 扫码         | **未落地**：registry 中没有扫码页；Q-App（app realm Web 扫码）未开始；admin-web 确认依赖 K7                         | `apps/miniapp/src/app-page-registry.ts`、[全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)       |
| 工程门禁     | lint / types / unit / `test:runtime` / `test:weapp`（automator）/ build / size / boundaries                         | `apps/miniapp/package.json`、`apps/miniapp/AGENTS.md`                                                           |
| 验收现状     | 框架迁移与 L1 联调已完成（DevTools / 真实后端取数）；B3 / B4 登录与真机证据仍待补                                   | [小程序路线图（计划口径）](../plans/miniapp-roadmap.md)                                                         |

## 2. 阶段

### R1 · 登录与页面基座收口（已完成，自动化）

- **目标**：小程序在 weapp-vite / wevu 上稳定运行，登录（OTP / 密码 / 可选 openid）与页面守卫闭环，
  动态菜单只在固定页面集合内投影。
- **范围**：
  - 框架迁移与 Taro 退场；
  - page registry、custom-tab-bar、菜单投影；
  - OTP / 密码登录、可选 openid、协议勾选、错误文案与 i18n；
  - token store、三层守卫、刷新与登出；
  - `test:runtime` / `test:weapp` 门禁。
- **依赖**：B2 服务端 OTP、B4 服务端密码、`@walnut/http` 上收（ADR 0041）。
- **验收**：L0 门禁全绿；登录 → token → 守卫 → 刷新闭环；管理员账号被 40137 拒绝且提示明确；
  openid 入口只在开关开启时出现；无 `getPhoneNumber` / OPAQUE 必败表单；DevTools / 真机冒烟留证。
- **状态**：已完成（自动化）。框架迁移与 L1 联调已留痕；B3 / B4 的真机 / runtime 证据仍待补。

### R2 · 扫码入口与管理员确认（计划，依赖 K7）

- **目标**：小程序增加扫码入口，并在 **K7 之后**支持「管理员账号登录 → 成为 admin realm 客户端 →
  扫 admin-web 二维码 → 确认」。这是小程序作为 admin-web 确认端的唯一路径。
- **范围**：
  - 在 `src/app-page-registry.ts` 增加扫码页（非 tab），从首页 / 我的进入；
  - 扫码入口：优先相机扫码，**相册选图兜底**（相机不可用 / 无障碍场景）；相册来源只用于链路可用性，
    不作为安全判据；
  - 解析 `walnut-admin://auth/qr#t=`，调 `scan` → 展示服务端白名单字段 → 显式 `confirm` / `deny`；
  - 确认页默认焦点「拒绝」，不持有 Web AT / RT / sessionKey，ticket 只存内存；
  - K7 后管理员账号登录小程序走 admin realm；app 账号仍不能确认 admin-web（跨 realm 拒绝）；
  - 入口受服务端开关控制，关闭时隐藏并返回 50301。
- **依赖**：**K7 设计与所有者拍板（硬前置）**；Q1 / Q2 扫码端点与 Web 登录已完成；
  小程序 `wx.scanCode` / 相册 API 与隐私说明；登录页「管理端账号请使用 admin 端」提示需同步修改。
- **验收**：真机 / DevTools：管理员账号登录后 realm 正确；扫码 → 确认 → Web exchange 全链；
  确认端响应不含 token；app 账号尝试确认被拒绝；相册兜底可用且有提示；ticket 不进 URL / storage /
  日志；开关关闭时入口不可见。
- **状态**：计划。**K7 未设计前不排期**；当前不提供 admin-web 确认，也不要先写一套跨 realm 旁路。

### R3 · 后端模块与规模化（登记）

- **目标**：小程序导航 / 菜单从「借用 web 菜单表」升级为独立数据模型，并补齐发布与规模化能力。
- **范围（候选）**：小程序后端 module（导航 / 版本 / 灰度表与接口）、多端菜单统一形状、
  体验版 / 预览码 CI、分包与体积预算、启动性能与监控、灰度回滚。
- **依赖**：现有菜单投影不够用、小程序页面数量增长、发布流程需要自动化。
- **验收**：导航配置可灰度、可回滚；页面集合仍构建期固定；共享层改动不回归其它载体。
- **状态**：登记。R2 的扫码页不依赖该模块，可先落地。

## 3. 暂缓与触发条件

| 项                             | 处置            | 触发条件 / 说明                                                                                 |
| ------------------------------ | --------------- | ----------------------------------------------------------------------------------------------- |
| 管理员账号登录后确认 admin-web | 计划（依赖 K7） | K7 设计定稿 + 所有者拍板；在此之前管理员账号登录仍 40137，不能靠前端绕过                        |
| Q-App（app realm Web 扫码）    | 未开始（P1）    | app realm 出现真实 Web 入口；首期只做测试 Web / e2e 验收，不确认 admin-web                      |
| 相册扫码作为安全依据           | 不做            | 相册来源是弱信号，只能做无障碍 / 相机不可用兜底；安全仍靠 ticket 绑定、短 TTL、一次性与显式确认 |
| 微信高级生态                   | 已取消          | 不恢复；基础 openid 保留，默认开关控制                                                          |
| 小程序后端独立 module          | 登记            | 现有菜单投影与 registry 无法满足配置需求时                                                      |
| 端侧安全存储                   | 暂缓            | 小程序运行期能力与存储方案一起评估；不阻塞登录主链                                              |
| 生产 app realm Web 站点        | 暂缓            | 产品明确 C 端 Web 需求；当前没有该站点，Q-App 只能测试验收                                      |

## 4. 未决决策

1. **K7 的 realm 判定与安全边界**：管理员账号登录小程序后，设备可信度、CAP / Sign 通道、审计标签
   如何与 admin-web / admin-mobile 对齐；是否需要额外的 step-up。
2. **是否允许小程序持有 admin realm 会话**：这是产品与安全的共同决策；不允许则 R2 的 admin 确认不成立。
3. **扫码来源策略**：`wx.scanCode` 是否限制仅相机；相册兜底是否按风险策略关闭（无障碍与安全的取舍）。
4. **Q-App 的生产入口**：是否新建 app realm Web 页面，还是长期只做测试链路。
5. **小程序后端 module 的时点**：R2 扫码页先用现有接口，独立 module 另立计划。

## 5. 与其他文档的关系

- **共享大纲**：[路线图总览](./index.md)。
- **小程序计划口径**：[小程序路线图（计划）](../plans/miniapp-roadmap.md)（迁移与批次，不是本页替代）。
- **实施计划**：[mobile-app / miniapp 实施计划](../plans/mobile-miniapp-plan.md)。
- **Auth 路线图**：[权限与认证（Auth）](./auth.md)。
- **执行顺序**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)。
- **扫码安全边界**：[扫码抗截图 / 抗翻拍调研](../industry-research/qr-screenshot-photo-protection-research.md)。
- **多端选型**：[ADR 0039](../adr/0039-multi-end-client-selection.md)。
- **本端开发约束**：仓库内 `apps/miniapp/AGENTS.md`。
