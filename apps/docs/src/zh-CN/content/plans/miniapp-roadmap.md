# 小程序（miniapp）路线图

> **定位**：`apps/miniapp` 的中长期路线图与阶段判据。迁移与实施细节在
> `apps/miniapp/MIGRATION-DECISIONS.md`（app 内决策日志）与
> [mobile-app / miniapp 实施计划](./mobile-miniapp-plan.md)（批次与验收门禁）；
> 登录路线调研在[小程序登录与安全链路调研](../industry-research/miniapp-login-research.md)；
> 动态菜单/路由方案见[小程序动态菜单与路由调研](../industry-research/miniapp-dynamic-menu-research.md)。
> **权威边界**：本篇只定「阶段目标、依赖、验收判据」，不重复迁移决策的实测事实；
> 与代码冲突时以代码为准并回改本篇。
> **状态**：进行中（2026-12-10 立项；框架迁移已收口，L1 联调已打通）。**2026-12-17 追记**：WXWebAssembly 全量上线
> （`cap-wx` + `opaqueClient:true`）、严格 `opaque-v1`、信任设备默认关 / 协议 URL / keepalive 失效取消 / 设备登记
> 单飞 / 迟到签名不重放 / HMAC 边界测试已落地；miniapp 测试 530 用例、最终构建主包 1.67 MB（含 `pages/legal` 与资料年龄）；
> 三端最终闭环证据见 [三端闭环手册](../monorepo/three-end-closed-loop-verification.md) §8（9 截图、真后端 e2e 1/1 41.46s、0 console errors）；
> iOS / Android 真机与低版本基础库兼容性仍是人工发布门禁（AU-22）。

## 0. 已落地基线（2026-12-13）

| 能力           | 现状                                                                                                                                                                             | 真源                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 框架           | weapp-vite 7 + wevu 7（Vue SFC / 无 vDOM），Taro 已完整退场                                                                                                                      | `apps/miniapp/MIGRATION-DECISIONS.md`                        |
| UI / 样式      | Wot UI（`@wot-ui/ui`，版本以 catalog 为准）+ Tailwind 4（官方内置段）+ CSS 变量主题                                                                                              | D4 / D22                                                     |
| 请求层         | 复用 `@walnut/http`（platform-any，ADR 0041）+ `@wevu/web-apis` Web Runtime；信封判据在 `@walnut/utils/http-envelope`                                                            | D6 / ADR 0041                                                |
| 登录 UI 与守卫 | 登录页为**手机/邮箱 OTP + 账号密码**（B2–B4 已落地）；storage 唯一真源的 token store + 三层路由守卫；OPAQUE 与微信手机号快速验证入口已移除，微信仅保留默认关闭的基础 openid 入口 | D23 / D24 / D25、B2–B4                                       |
| i18n / 主题    | 语言包走后端接口、tabBar/导航栏运行期本地化、亮暗模式                                                                                                                            | D23                                                          |
| 工程门禁       | lint / types / unit / 无头 runtime / automator e2e / build / size / analyze / boundaries                                                                                         | MIGRATION-PLAN 批次 0-6                                      |
| 动态能力       | page registry 定 tab 成员 + custom-tab-bar；菜单投影（fixture）负责顺序 / 文案 / 图标 / 徽标 / 可见性 / 二级入口                                                                 | D26 / D28 · `src/app-page-registry.ts`                       |
| MFA / 扫码确认 | **客户端 UI 已落地**：MFA 页（TOTP / 备用码）+ 扫码确认页 + PageShell 入口（仅 realm=admin / feature flag）；服务端允许集已随 K7c 放开，**已联调（自动化）**，真机验收待补       | `apps/miniapp/src/pages/{mfa,scan}/` · `src/api/{mfa,qr}.ts` |

## 1. 阶段规划

### R1 · 收口与动态菜单 Demo（近期）

目标：把「页面/导航由接口配置」跑通到可演示，同时不引入后端代码改动。

| 工作项                         | 内容                                                                                                                                                                                                                                                           | 依赖 / 判据                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 登录路线落地                   | **已完成（B2–B4，自动化）**：手机/邮箱 OTP + 账号密码；微信一键 / 手机号快速验证 / OPAQUE 入口移除，基础 openid 仅作默认关闭的可选入口。真机 / runtime 证据待补                                                                                                | B2–B4 验收；[App realm 登录计划](./auth-app-realm-otp-plan.md)                                    |
| 动态菜单 Demo                  | 方案 C 混合：构建期 page registry 定 tab 成员；接口只投影顺序/文案/图标/可见性与二级入口；custom-tab-bar 渲染。R1 用抓取响应的 fixture 验证投影形状（真实菜单接口受全局 Guard 链保护，无 token/sign 通道前不可直连）。**2026-12-10 已落地 fixture 投影**（M3） | 调研篇 §0/§4/§5；零后端代码改动；demo 菜单行 SQL 见 §5                                            |
| 页面动画 / 骨架屏 / keep-alive | tab 切换过渡（复用 web 的 transitionNames 子集）、首载骨架屏、页面保活与静默刷新策略                                                                                                                                                                           | D27；about 页经菜单投影注入 `slide-left`（D28）；小程序无 `<keep-alive>`，靠实例常驻 + 进程内缓存 |
| 发布链路                       | 体验版 / 预览码流程与 CI 产物（手工上传现状）                                                                                                                                                                                                                  | 微信后台主体资质                                                                                  |

### R2 · 小程序专用后端模块（中期）

目标：菜单/导航/配置从「借用 web 菜单表」升级为小程序自己的数据模型与接口。

- 后端新增小程序 module：表 `sys_miniapp_nav`（导航项，只存 pageKey 不存文件路径）、`sys_miniapp_release`（版本/灰度）与角色关联；接口 `GET /miniapp/navigation`；contract 新增 `MiniAppNavKind` / `IMiniAppNavigationPayload` / `MiniAppRoutes.NAVIGATION`；迁移期按 `component LIKE 'miniapp/%'` 双读 web 菜单表。调研估算 15–21 人日。
- 权限模型：小程序角色 / 页面级权限与 admin 权限码的映射规则；菜单下发按角色过滤。**先拍板 tab 成员资格归 registry（方案 C）还是归菜单（方案 A）**；若选 A，服务端必须强制 2–5 个可见 tab 校验。
- 登录与安全链路：**已落地（B2–B4）**——账号密码 + 手机/邮箱 OTP、小程序 signKey 签名通道、刷新令牌与设备登记；微信外部登录不再作为方案。
- 配置下发：客户端版本 → 菜单/页面配置的灰度与版本协商（复用 i18n 的 manifest 思路）。

### R3 · 多端统一与规模化（长期）

- 多端菜单/导航统一模型：admin / mobile-app / miniapp 共享 contract 形状，端侧各自投影（web 路由 / 小程序 page registry + tabBar）。
- 分包与体积预算、启动性能、监控与灰度回滚。
- 小程序 CI（构建 + 上传）与多环境（体验版/正式版）策略。

## 2. 横切约束（不可破）

1. **页面集合构建期固定**：小程序 `app.json` 的 pages 必须编译期声明（weapp-vite 由 `defineAppJson` 生成）；「接口构建路由」只能投影顺序/文案/图标/可见性与入口，不能真正运行期新增页面。未知菜单项丢弃并告警。
2. **不改 admin 行为**：共享层改动（contract / utils / http）必须保持 admin 零回归；跨端共享只放纯逻辑（ADR 0035）。
3. **后端小程序的独立演进**：长期由独立 module / 表承载；R1 的 demo 数据只进 menu 表、不打生产数据模型的主意。
4. **安全边界**：小程序通道不得绕过服务端 Guard 链（CAP / Sign / 设备 cookie）的既有语义；放行策略必须单独评审（D24 报告已列威胁模型差异）。
5. **门禁不降级**：每阶段结束保持 lint / types / test / test:runtime / test:weapp / build / check:size / boundaries / format 全绿。

## 3. 里程碑与验收

| 里程碑            | 验收判据                                                                                                                                                                                                                   | 状态                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| M1 框架迁移       | L0 全绿 + Taro 零残留 + automator 可跑                                                                                                                                                                                     | ✅ 2026-12-10               |
| M2 L1 联调        | 真机/DevTools 通过真实后端取数，首页数据可见                                                                                                                                                                               | ✅ 2026-12-10               |
| M3 动态菜单 Demo  | fixture/抓取响应的投影验证：registry 定 tab 成员、菜单投影顺序/文案/图标/隐藏/二级入口；无后端代码改动。真实接口调用留到 M4                                                                                                | ✅ 2026-12-10（fixture）    |
| M4 登录可用       | 真实登录 → token → 守卫 → 刷新闭环。**app realm 已可用**（B2–B4：OTP / 账号密码，自动化）；管理员 MFA / 扫码确认客户端 UI 已落地，服务端 K7c 已放开 miniapp 承载 admin realm 并完成联调（自动化）；真机 / runtime 证据待补 | 已完成（自动化） / 真机待补 |
| M5 小程序后端模块 | 独立表/接口上线，web 菜单接口解耦                                                                                                                                                                                          | 长期                        |
| M6 多端统一菜单   | contract 统一形状，三端各自投影                                                                                                                                                                                            | 长期                        |

## 4. 未决问题

1. ~~D24 登录路线待拍板~~ **已决（2026-12-12）**：不再依赖微信外部登录；小程序登录 = 账号密码 + 手机/邮箱 OTP（B2–B4 已落地）。真实菜单接口直连所需的 token/sign 通道已随 B2–B4 落地。
2. tab 形态已定**方案 C（混合）**：registry 定 tab 成员，菜单只做重排/文案/图标/隐藏 + 二级入口，custom-tab-bar 渲染；方案 A（菜单决定 tab 成员）留作 R2/R3 多租户升级，方案 B（固定 3 tab + 动态二级）作为时间盒不足时的降级。
3. 后端小程序 module 的边界与迁移顺序（R2 详设另开文档）。
4. ~~微信主体资质（手机号快速验证 / web-view 能力）现状确认~~ **不再需要**：手机号快速验证已取消，基础 openid 能力保留但不依赖外部登录。
