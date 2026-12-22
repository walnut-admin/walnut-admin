# 权限目录与导航菜单：业界做法、拆分判据与本仓取舍（2026-12）

> **状态：调研 · 2026-12-22 快照（as-of，不随代码维护）**
>
> **定位**：回答用户提出的两个问题——「权限目录与导航菜单，业界真的会拆两张表吗？」以及
> 「本仓 `sys_menu` 既当菜单又当权限目录，要不要拆？」。本文只给外部事实、判据与建议，
> 不是实施计划；realm 存废的完整决策备选见同轮 `verification-artifacts/round17/realm-research/report.md`，
> 既有收敛提案见 [ADR 0057](../adr/0057-realm-permission-convergence.md)。
>
> **证据口径**：外部来源为 2026-12-22 检索的官方文档 / 官方仓库（URL 见 §6）；本仓数据为
> `2026-12-22`、HEAD `60940396d` 的工作区只读扫描（`verification-artifacts/round17/realm-research/`：
> `seed-analysis-baseline.json`、`metrics.json`、`handler-matrix.json`），以及与 `sys_menu` /
> `sys_role_menu` 相关的 seed、契约权限常量、架构 drift spec。当日有其他任务在改
> `sys_role_menu.json`（共享能力开放）与 `/system/user/mfa/totp/status`，seed 的「当前工作树」
> 数字会漂移；本文只把 **HEAD 种子基线** 当作可复核口径，并在 §3.6 标注漂移。
>
> **读者**：仓库所有者、Auth / 权限模块 owner、评审本仓 RBAC 演进的 agent。
>
> **一句话结论**：业界没有「权限目录必须与导航菜单分表」的共识——RuoYi / ruoyi-vue-pro 是
> 「一张菜单表兼权限表」的典型，ABP / Keycloak / AWS IAM / sa-token 则把权限定义与导航彻底
> 分开或根本不内置菜单。**该不该拆取决于「权限点是否独立于导航被消费」**；本仓当前真正的
> 重复不是「合表」本身，而是 **realm 域隔离复制了 5 个权限码**，以及「用隐藏菜单行承载
> 无页面权限点」。建议：**先做权限码唯一目录与唯一性/稳定性校验 + 角色授权按「导航 / 权限」
> 分组展示（同一 `sys_role_menu` 不动表），暂不拆两张表；若 realm 从授权链退出，5 个重复码
> 自然消失，拆表的必要性进一步下降。**

## 0. 结论先行

1. **「合表」是中文后台生态的主流默认，不是错的**：RuoYi / RuoYi-Vue / ruoyi-vue-pro 都用
   单张 `sys_menu` 承载目录（M/1）、菜单（C/2）、按钮（F/3），`perms` / `permission` 落在按钮行，
   `sys_role_menu` 同时决定「看得到哪些导航」和「拥有哪些操作权限」。【官方文档 / 官方 SQL】
2. **「分开」也大量存在，而且出现在两类系统**：① 有独立权限/策略模型、菜单只是 UI 的框架
   （ABP 的 `PermissionDefinitionProvider` 与 `MenuContributor.RequirePermissions(...)`；
   Keycloak Authorization Services 的 Resource / Scope / Permission / Policy；AWS IAM 的
   Action / Resource / Policy）；② 只提供权限码、不提供菜单表的认证框架（sa-token）。
   Casbin 既不是菜单系统也不是 RBAC 持久化方案；它的「菜单权限」是用例，把菜单当作资源对象 +
   `g2` 层级，不是表结构规范。
3. **拆与不拆的判据不是「业界都怎么做」，而是四个问题**：权限码是否被多个消费面复用（API、
   Web、小程序、App、自动化、无页面能力）？导航是否与权限一一对应、改名/换端是否会影响授权？
   是否存在「只授权、不出现在菜单」的能力？团队是否有能力同时维护两张可编辑的表并保证不漂移？
   四个里中两个以上 → 值得拆；只有一个后台、权限点全是页面按钮 → 合表更省。
4. **本仓 `sys_menu` 已经是一棵「导航 + 权限点」混合树**：as-of HEAD 种子 195 行 = 187 admin +
   8 app；其中 125 行带 `permission`（全部是 `type=element`，125 行去重后 120 个权限码），
   70 行是目录/菜单（无 `permission`）；5 个权限码在两个 realm 各有一行（4 个 shared 权限 +
   `system:user:updateProfile`），`Shared` 目录也各有一份。**这 6 处重复是 realm 授权域隔离的
   副产品，不是「权限目录 vs 菜单」必然导致的。**
5. **本仓已有行业里很值得保留的「唯一目录」治理**：`seed-permission-parity.drift.spec.ts` 把
   contract 权限常量 ↔ controller 装饰器 ↔ `sys_menu` 行 ↔ `sys_role_menu` 内置授权四处对账，
   要求「每个 contract 权限点都有菜单行」「每个菜单权限都在 contract 全集」「同 realm 不重复」
   「无跨 realm 授权」。这比很多只用 `perms` 字符串、不做对账的项目更稳；缺的是
   **global 唯一约束/视图** 与 **按权限码而非菜单节点授权** 的语义。
6. **建议的过渡顺序**（低风险、可回滚）：
   - ① 把「权限码」当第一等标识：全局唯一（realm 合并后）/ 禁止改写，补唯一索引或 drift 断言；
     给隐藏的「无页面权限点」（`Shared` 下的 4 个 element、`updateProfile`）建一张**只读权限目录视图**
     （或由 contract + seed 生成的 `permission-catalog.json`），让「目录」可被审计与选择；
   - ② 角色编辑 UI 分「导航授权 / 权限授权」两栏展示（导航节点与 element 权限点分组），**仍写
     同一张 `sys_role_menu`**；先消除「授了菜单却不知道授了哪些权限」的困惑；
   - ③ **只有**在出现「权限需要脱离菜单独立授予」「同一权限被多棵导航复用」「菜单删除不能
     影响授权」等真实需求时，再拆 `sys_permission` + `sys_role_permission`，迁移按
     「加表 → 回填 → 双写 → 读切 → 旧表保留一个版本 → 删」推进。
   - 当前不建议直接拆双表：本仓 120 个权限码几乎都 1:1 对应一个 element 行；拆表只会把
     `role_menu` 的 element 授权搬到 `role_permission`，行为不变，却要动 authz、缓存、
     visitor 派生、root 短路、seed/parity 四套链路。

## 1. 一张表看业界

| 项目 / 模型                         | 导航菜单怎么存                                                                                             | 权限 / 授权怎么存                                                                                                             | 合表还是分开                                   | 对本仓的启示                                                                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **RuoYi-Vue / RuoYi-Cloud**         | `sys_menu`：`menu_type` M 目录 / C 菜单 / F 按钮、`path`、`component`、`visible`、`perms`；`sys_role_menu` | `perms` 就在同一行；Spring Security `@PreAuthorize("@ss.hasPermi('system:user:list')")`；按钮 `v-hasPermi`                    | **合表**（菜单+按钮+权限同一张）               | 中文后台最经典的合表；表里 `perms` 只在 F 行有意义，与本仓 `type=element` 同构            |
| **ruoyi-vue-pro（Yudao）**          | `system_menu`：`type` 1 目录 / 2 菜单 / 3 按钮、`permission`、`visible`、`parent_id`；`system_role_menu`   | `permission` 列；后端权限注解按权限串；`system_role_menu` 同时给导航与按钮                                                    | **合表**                                       | 同类合表在「菜单权限表」上甚至直接这么注释；说明合表不是少数派                            |
| **Ant Design Pro（v1/v2/v5）**      | 路由配置 / `router.config.js` 生成菜单；v5 用 `src/access.ts` + 路由 `access` 字段                         | 前端 `access` 判定（role / 权限码皆可）；无内置权限表；**服务端仍需自己 enforce**                                             | **前端一份路由/access 配置，不管数据库**       | 菜单即路由；最小项目里权限判定可以在代码；但它不解决 API 授权与动态授权                   |
| **sa-token**                        | 不提供菜单表 / 菜单管理                                                                                    | `StpInterface#getPermissionList` 返回权限码集合、`getRoleList`；注解 `@SaCheckPermission`；可 `art.*` 通配                    | **不管菜单**；权限码由业务提供                 | 「认证引擎」不能替你设计 RBAC 表；本仓当年把它当「多端+权限」的模板是误读                 |
| **Casbin**                          | 不提供菜单；官方「菜单权限」示例把菜单当资源对象：`p, ROLE, Menu, read` + `g` 用户-角色 + `g2` 父子菜单    | 策略 `p/g`；RBAC/ABAC/ReBAC/域皆可；模型与存储由你选                                                                          | **概念分离**；菜单示例只是 model 用法          | 「菜单也是资源」是可行模型，但不是要求你单独建菜单表；也不解决 UI 导航的 `path/component` |
| **ABP Framework**                   | `MenuContributor` 在代码里构建导航；菜单项 `.RequirePermissions("MyProject.Crm.Customers")`                | `PermissionDefinitionProvider` 在代码里定义权限组/父子权限；授权按 User / Role / Client 持久化；有 Permission Management 弹窗 | **分开**（权限定义 vs 导航菜单，菜单引用权限） | 与本仓目标最像的成熟参照：权限是授权标识，菜单只是引用它的展示结构                        |
| **Keycloak Authorization Services** | 不管理业务菜单（管理控制台菜单是它自己的 UI）                                                              | Resource → Scope → Permission → Policy（RBAC/ABAC/时间/聚合等）；PAP/PDP/PEP；RPT                                             | **分开**（授权域没有菜单概念）                 | 授权模型核心是「资源/范围/权限/策略」；导航是应用 UI 的事                                 |
| **AWS IAM**                         | 不管理菜单                                                                                                 | identity/resource policy、Action/Resource/Condition、显式 Deny 优先、默认拒绝                                                 | **分开**（授权策略语言）                       | 权限点应是稳定 Action 标识；菜单不是授权边界                                              |
| **NIST RBAC（INCITS 359）**         | 标准不涉及菜单                                                                                             | 用户-角色、角色-权限、会话；权限 = 对对象执行操作的许可；角色是权限集合                                                       | **模型不涉及菜单**                             | 「权限」在标准里就不是「菜单可见性」；把菜单当权限是应用层偷懒                            |
| **OWASP Authorization Cheat Sheet** | —                                                                                                          | 最小权限、默认拒绝、每个请求都校验；**永不依赖客户端**；UI 隐藏只是体验                                                       | 原则                                           | 菜单隐藏 ≠ 授权；API 必须独立校验；这直接支持「权限目录要有自己的标识」                   |

补充两个「非典型但真实」的旁证：

- **Casbin 菜单权限**：把菜单当资源 + `g2` 父子继承，父菜单 allow 会继承到子菜单；说明「菜单权限」
  可以作为资源模型的一个特例，但它没有规定 `sys_menu` 表结构或必须合表。
- **实践文章**（腾讯云开发者社区《权限管理的通用设计》，2026-02）：把「菜单与权限合并（都在
  菜单表）」和「菜单与权限分离（菜单表 + 权限表）」并列为两种常见方案，并比较缺点；属于
  工程实践总结，不是权威标准，但印证「两种都常见」。
- **反例**：某开源项目（nestBase 的 `RBAC_REDESIGN`）从「菜单表 + 权限表分离」重构成
  「统一树形权限表，用 type 区分 MENU/BUTTON」；说明「分表」不是单向演进，合并也可能由
  自身复杂度驱动。

## 2. 合表与分表：各自代价

### 2.1 合表的收益与代价

**收益**

- 一套树、一套 CRUD、一套授权：角色授权界面就是勾选菜单树，按钮权限随着所属页面一并勾选；
  新手和运营最易理解（RuoYi 的角色管理就是「菜单权限分配」）。
- 导航与权限天然一致：`sys_role_menu` 是唯一 junction，没有「授了权限但没有菜单入口」或
  「看到菜单但没有接口权限」的双写不一致（前提是 API 也按同一权限码判）。
- 与 `type` 字段结合后，目录/菜单/按钮的分层、图标、路由、排序都能一起管理；前端菜单树可以
  直接从同一张表生成。

**代价**

- 「能看见菜单」与「能执行操作」共用一个授予动作：如果某权限点没有菜单入口（例如共享能力
  `app:shared:ali:sts` 被隐藏、给 API 客户端/小程序用），只能造 `is_show=false` 的隐藏行或
  「无页面权限点」；本仓正是这样（`Shared` 目录 hidden + 4 个 hidden element）。
- 同一个能力需要在不同门户/端出现时，容易复制菜单行。本仓因 realm 隔离，4 个 shared 权限
  - `system:user:updateProfile` 各复制两行；`Shared` 目录也复制两份。
- 权限码的「身份」容易被菜单字段污染的诱惑：以 `path`/`name`/`title` 当权限键、重命名菜单
  导致授权失效；正确做法仍是把 `permission` 串当稳定标识（本仓已经如此）。
- 角色授权语义模糊：「授予菜单」到底授予了页面可见性、页面内所有按钮，还是两者？RuoYi 的
  实践是勾选树上的按钮即授权、勾选页面即授权页面访问；当按钮与页面不是 1:1 时，需要培训运营。
- 权限目录审计被导航结构绑死：导航改版（合并页面、换路由）必须同时迁移权限行与授权行。

### 2.2 分表的收益与代价

**收益**

- 权限点成为独立的稳定标识（`permission.code`），有独立的名称/分组/描述/状态/审计；导航改名、
  换路由、重新分组不影响授权。
- 「授权」与「展示」解耦：角色可以先获得某 API 权限而没有对应页面（自动化、开放 API、外部
  应用）；也可以在不同导航树里复用同一个权限点。
- 更容易做「最小权限审计」：`role → permission` 的集合语义清晰；「菜单」只是可选的路由展示，
  用 `menu.require_permission` 或 `menu.permission_id` 引用。
- 多个前端/端/产品换皮可以共享同一权限目录；导航各自维护。
- 与行业成熟框架（ABP、Keycloak、IAM）的心智模型一致。

**代价**

- 两套 CRUD、两套授权界面/术语，运营要分别维护「角色能看什么菜单」与「角色能调什么接口」；
  两者容易不一致（看到菜单却 403，或权限有但找不到入口）。
- 迁移与兼容：已有 `sys_role_menu` 中 element 行与 nav 行混在一起；要拆出
  `role_permission`，同时保留「只看导航」的判定；visitor 派生、root 短路、菜单树过滤、权限
  缓存、seed parity 都要改。
- 当权限点与页面按钮严格 1:1 且只有一套后台时，分表带来的只是额外 join 与双写，没有新增能力。
- 反皮：分表后仍把 `menu.permission` 当授权源、或两边各自保存权限字符串（双真源），问题原样存在。

### 2.3 判据：什么情况下值得拆

**值得拆（满足两项及以上即可立项）**

1. **多消费面**：同一权限码要被 API guard、Web、小程序、App、脚本/API 客户端、无页面能力
   复用；或存在多个导航（不同产品/端/租户）需要不同的菜单结构。
2. **权限点脱离菜单**：需要「只授予能力、不给予任何导航入口」，且隐藏菜单行已经造成语义混乱
   （本仓的 4 个 shared 隐藏 element 就是弱信号，但数量小、尚可接受）。
3. **导航会独立变化**：菜单改名/换路由/重组/按租户定制频繁，而权限码必须稳定、不可随导航
   变化；或权限码需要独立审批/审计/版本化。
4. **授权语义有独立需求**：例如「角色只能拥有 API 权限、不自动获得页面可见性」；「同一页面
   的多个操作分属不同权限包」；需要按权限组授权/继承/拒绝（deny）而不仅是勾选树。
5. **团队治理能力足够**：能同时维护两套数据结构并加 drift 测试，而不是让它们慢慢分叉。

**不值得拆（保持合表 + 治理增强）**

1. 只有一个管理后台；权限点全是页面上的按钮/操作；每个权限点 N:1 映射到一个菜单。
2. 没有「无页面权限点」或多导航复用；没有外部 API 客户端按权限码直接调用。
3. 团队小、运营依赖单一菜单树授权；拆表只会增加每次授权的操作步数。
4. 当前最痛的是重复码/命名不一致：这类问题用唯一约束、目录视图、重命名修正即可，不需要拆表。

### 2.4 常见反模式

- **把菜单可见性当授权**：前端 `v-if` 隐藏按钮，后端接口不校验——OWASP 明确要求服务端逐请求
  校验、默认拒绝，前端隐藏只算 UX。
- **用 `path` / 菜单名 / 自增 id 当权限键**：改路由/改标题即断授权。权限码应是稳定的
  `domain:resource:action`（本仓 `system:user:list` 这类就符合）。
- **权限码重复不唯一**：同一字符串在多行/多域存在，各自授予不同角色，导致「谁有 X」无法
  直接回答；本仓有 5 个这样的码（全部来自跨 realm 复制）。
- **一个权限点对应每个按钮的每个路由**：权限粒度爆炸、与 API 不同步、审计困难；应按「能力」
  而不是「控件」建权限点（例如「导出用户」而不是「导出按钮 show 状态」）。
- **role name 硬编码**：`if role === 'root'` / `'visitor'` 之类的短路散落多处（本仓现状：
  23 个生产源码文件、52 处 `Role.ROOT/VISITOR` 判定）；角色一改名或产品一换术语就出事。
  应转为权限/属性（这是 realm 路线之外的另一条独立债务）。
- **两套真源无对账**：菜单一张表、权限一张表，各自手填权限串，最后靠人肉对；本仓已有
  `seed-permission-parity.drift.spec.ts` 四处对账，应保留并扩展。
- **把「授权」做进 UI 路由守卫**：动态路由只决定可见页面；API 必须独立鉴权；本仓
  `@RequireClientType` 用于真正的载体差异，不应被当作「管理员专用」。
- **把隐藏菜单行当作权限目录的常规载体**：偶发可接受（本仓 4 个 shared + 1 个 profile），
  一旦成为常态就说明需要显式的权限目录模型。

## 3. 本仓 `sys_menu` 体检（as-of 2026-12-22，HEAD `60940396d`）

### 3.1 数据形态

| 维度                     |                 计数（HEAD 种子基线） | 说明                                                                                                                                          |
| ------------------------ | ------------------------------------: | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `sys_menu` 总行          |                                   195 | 187 admin + 8 app                                                                                                                             |
| 其中带 `permission`      |                                   125 | 全部是 `type=element`（目录/菜单行均无权限串）                                                                                                |
| 去重权限码               |                                   120 | 说明 5 个权限码各出现两次                                                                                                                     |
| 无 `permission` 的导航行 |                                    70 | 53 menu + 14 catalog（admin） + 1 menu + 2 catalog（app）                                                                                     |
| `type=element`           |                                   125 | 63% 的行是权限/按钮点；导航树渲染时被过滤掉                                                                                                   |
| `is_show=false`          |                                    13 | 3 admin catalog + 3 admin menu + 1 admin element + 2 app catalog + 4 app element                                                              |
| `sys_role`               |                                     7 | admin 6（admin/developer/root/visitor/test-home/test-dashboard） + app 1（app-user）                                                          |
| `sys_role_menu`          |                                   232 | admin 121、developer 107、app-user 2、test-home 1、test-dashboard 1；root/visitor 0                                                           |
| 跨 realm 重复权限码      |                                     5 | `app:shared:ali:sts`、`app:shared:area:children:list`、`app:shared:area:feedback:list`、`app:shared:vendor:keys`、`system:user:updateProfile` |
| 跨 realm 重复节点名      |                                     1 | `Shared` 目录各一份（admin hidden / app hidden）；app 另有 `AppSelfService` 与 `menu:catalog:AppSelfService:app`                              |
| 菜单名重复（同域）       | 0（除 126 个 `null` name 的 element） | `uq_menu_realm_name` 按 `(realm, name)` 唯一                                                                                                  |

### 3.2 权限点全部挂在 element 上

- `menu.shared.service.ts` 的 `getMenuTree` / `getRouteTree` 只取 `type !== ELEMENT` 的行；
  `getStrings` 则从所有（已授权、已过滤的）行里取 `meta.permission`。即：**导航结构=目录+菜单，
  权限点=element**，已经是「概念上分离、存储上同树」。
- `sys_role_menu` 同时装两类授权：admin 角色的 121 条里 95 条是 element（权限点），26 条是
  catalog/menu（导航）；developer 107 条里 78 条 element、29 条导航；app-user 2 条（1 条
  `AppSelfService` 菜单 + 1 条 `updateProfile` element）。
- 因此「一个 element 行 = 一个权限点」在本仓基本成立；「合表」的代价主要不在行类型混乱，而在
  **隐藏行 / 跨域复制 / 缺唯一约束**。

### 3.3 本仓已经有的「权限目录」约束（不要低估）

`apps/server/apps/api/test/architecture/seed-permission-parity.drift.spec.ts`
（实跑在 `apps/server`）逐项核对：

- contract 权限常量（`SystemPermissions` / `AppPermissions`）每个都有 `sys_menu` 行，或有显式豁免；
- controller 装饰器里可解析的权限点都有 `sys_menu` 行；
- `sys_menu.permission` ⊆ contract 全集，且**同一 realm 内**不重复同一权限串；
- 每个 `sys_menu` 权限点都被内置角色授权覆盖，或显式登记为 root-only / visitor-derived；
- 引用完整：无重复 id / 无重复授权 / 无悬空引用 / **无跨 realm 授权**；
- `app-user` 的授权必须全在 app realm；visitor 显式授权只能是只读白名单；root 不写 junction。

这说明本仓的「权限目录真源」其实是 **contract 常量 + seed 行 + drift 对账**，不是光靠菜单表。
这也是为什么「拆两张表」不能只搬数据、还要重做 parity 对账的原因。

### 3.4 realm 复制带来的真实重复

| 权限码                          | admin 行        | app 行          | 说明                             |
| ------------------------------- | --------------- | --------------- | -------------------------------- |
| `app:shared:ali:sts`            | visible element | hidden element  | 共享能力；每域一份               |
| `app:shared:area:children:list` | visible element | hidden element  | 同上                             |
| `app:shared:area:feedback:list` | visible element | hidden element  | 同上                             |
| `app:shared:vendor:keys`        | visible element | hidden element  | 同上                             |
| `system:user:updateProfile`     | visible element | visible element | 本人资料更新，双域自助；每域一份 |

`app` 的 8 行 = `AppSelfService` 菜单 + `updateProfile` element + `Shared` 隐藏 catalog +
4 个隐藏 shared element + `menu:catalog:AppSelfService:app` 隐藏 catalog。`sys_role_menu` 基线中
app-user 只拿到 2 条（自助页 + updateProfile），**没有 shared 授权**（共享能力给 app 的授权
是本轮另一项工作，见 §3.6）。

**结论**：菜单「双份」不是行业习惯，是本仓「角色/菜单按 realm 过滤」的直接结果。如果按
realm 路线二合并菜单/角色：5 个重复权限码各自只剩一行，`Shared` 目录只剩一份，195 行 →
约 189 行；120 个唯一码保持不变（`system:user:updateProfile` 与 4 个 shared 从 2 行变 1 行）。
这是「先移除授权层 realm」能顺手拿到的收益。

### 3.5 旧库现实（这不是理论风险）

本机 dev 库（`2026-12-22` 只读探测，`db-state.json`）与 HEAD 种子不一致：

- `sys_menu` 仅 182 行、**全部 admin**，没有 app 菜单、没有 `app:shared:*` 行；
- `sys_menu` 无 `Shared` 目录，也没有 app 的隐藏元素；
- `sys_role_menu` 只有 admin 5 / developer 8 / app-user 0 等旧授权，与 HEAD 种子差异很大；
- 35 条 migration 记录（migration 文件 36 个），说明该库停在较早状态；`auth_client_policy`
  8 行却已存在（migrations 179358–179360 跑过）。

这印证了 Round11 的发现：**app realm 菜单、shared 隐藏元素只在 seed，不在 migration**。
任何「把 shared 开放给 app」「合并菜单」的改动如果只依赖 seed，旧库必须先
`pnpm walnut db:seed:pg`（幂等 upsert）或写一次性回填 migration，否则运营在角色授权界面
根本看不到可授的菜单。**拆表方案必须在旧库/新库两条路径都验证**，不能只看新 seed。

### 3.6 工作树漂移（同日并行任务）

- `sys_role_menu.json`：HEAD 232 行（app-user 2 条）→ 约 22:39 的共享能力任务给 app-user 补了
  shared 授权；约 22:46 又撤了 admin/developer 各 1 条跨域 shared 授权；22:55 观测为 234 行
  （admin 120、developer 106、app-user 6、test 各 1）。同一工作树还有 `ali.service.ts` /
  `ali.policy.ts` 的 app 用户前缀收窄、相关 drift spec 改动。
- `/system/user/mfa/totp/status` 的 realm 分支（`totp-status.guard.ts`）在本轮 22:50 左右被
  另一任务删除，`totp.controller.ts` 正在统一为本人自助。
- 因此本文的 seed 统计以 `git show HEAD:...` 为准；handler 矩阵扫描为 22:34 快照（265 handlers /
  59 controllers，与 18:04 提交的 `auth-admission-coverage.json` totals 对齐）。工作树继续漂移
  不影响本文的判据，但**实施前必须重跑 `pnpm walnut auth:manifest`、seed parity、权限覆盖**。

## 4. 如果拆：目标模型与低风险过渡方案

### 4.1 目标模型（仅当判据满足才做）

```
sys_menu            (导航：id, parent_id, type[MENU/CATALOG], path, component, title, icon, sort, status, is_show, permission_id?)
sys_permission      (权限目录：id, code UNIQUE, name, group, description, status)
sys_role_permission (role_id, permission_id)         ← 授权给「权限点」
sys_role_menu       (role_id, menu_id)               ← 只授权「导航可见性」
```

- 菜单节点可有一个 `permission_id`（可选）表示「进入该页面所需权限」；按钮不再作为菜单树
  节点，而是独立权限点（或仍保留 element 但只作展示/绑定，不再承载授权）。
- 授权读路径拆两段：`/auth/permissions` 的**权限码**来自 `role_permission`；**菜单树**来自
  `role_menu`；两者不再互为推导。服务端 API guard 永远只认 `code`。
- visitor 只读、root 全量等产品语义用「权限集合 / 角色属性」显式表达，不再按角色名派生。
- 这是长期形态；与 realm 存废正交：realm 合并后，权限目录自然变成单一全局命名空间。

### 4.2 迁移步骤（additive，可回滚）

1. **建表 + 回填**：从 `sys_menu WHERE permission IS NOT NULL` 生成 `sys_permission`
   （120 个码，注意 `system:user:updateProfile` 等去重）；从 `sys_role_menu` 的 element 行生成
   `sys_role_permission`（`admin` 95、`developer` 78、`app-user` 1，root 不写 junction 仍靠
   全量短路，visitor 仍靠派生；这三位需要在目标模型里单列规则）。旧 `sys_role_menu` 不动。
2. **双写**：角色更新 API 同时写两张 junction；在 `role.service` 的 after-commit 失效链中
   加入两边缓存；用 drift spec 断言 `role_permission` = `role_menu` 里 element 行的投影。
3. **双读**：`RbacAuthorizationProvider` 先读 `role_permission`（开关切换），`/auth/permissions`
   的权限码与 `/auth/permissions` 的菜单树分开取；visitor 的只读码改为从 `sys_permission`
   的白名单后缀集合派生（或显式 seed），root 的全量码改为 `sys_permission` 全表。
4. **切读**：观察期（可对比新旧权限集合 diff）；覆盖 `40105` 矩阵、角色切换、数据范围。
5. **清理**：删 element 行的授权职责（保留 element 作为按钮展示或迁移为 permission 引用）；
   最后再决定是否删 `sys_menu.permission` 列与旧路径。
6. **回滚**：只做 additive 表，不删旧列/旧 junction；回滚 = 读路径开关切回旧实现 + 停双写。
   任何一步都不需要数据恢复备份（除非已删列）。

### 4.3 不拆表时的低风险增强（推荐先做）

1. **全局唯一 / 稳定权限码**：在 realm 合并后加 `UNIQUE (permission)`（当前仅「同 realm 唯一」）；
   或至少在 `seed-permission-parity` 增加全局唯一断言。权限码创建后不允许改（改名走新增+迁移+
   清理授权）；禁止把 `path`、`name`、菜单 id 当权限键。
2. **只读权限目录视图/快照**：新增 `v_permission_catalog`（`permission`、所属 realm、类型、
   是否隐藏、被哪些角色授权）或构建期生成 `permission-catalog.json`，让「权限目录」从菜单树
   中独立可查；`/system/menu/permission-catalog` 之类只读端点可选（若加要按现有权限/审计规则）。
3. **角色编辑 UI 分组**：左/两个 tab 分别列「导航（catalog/menu）」与「操作权限（element）」，
   仍写同一 `sys_role_menu`；同时在角色列表显示 realm（若保留 realm）并过滤跨域菜单，
   避免授错域。当前 admin 角色页没有 realm 列、菜单树不按 realm 过滤（Round11 L-07），
   这是「菜单双份」最直接的运营痛点。
4. **隐藏 element 显式标注**：给 4 个 `app:shared:*` 与 `updateProfile` 这类「无页面权限点」
   加 `permissionKind`/注释/目录视图标记；长期如果这类权限变多，再触发拆表。
5. **补权限缺口**：21 个 admin-only 无静态权限点（其中 2 个只有 root 角色门）不能只靠 realm；
   在移除 realm 授权前，要么给权限点，要么登记所有权/动态 guard 的明确理由（§3.4 / 路线二）。

## 5. 对用户问题的直接回答

**Q1：权限目录和导航菜单，业界真的会拆两张表吗？**

会，但不是「必须」。中文后台主流（RuoYi、ruoyi-vue-pro）是**合表**：`sys_menu` 用 type 区分
目录/菜单/按钮，`perms` 落按钮行，`sys_role_menu` 一起管导航与按钮。ABP / Keycloak / AWS IAM
则在「权限/策略」与「导航」之间明确分层（ABP 的菜单要 `.RequirePermissions(...)`；Keycloak/IAM
根本不管菜单）；sa-token 只提供权限码；Casbin 的菜单只是把菜单当资源的一个示例。
**判断标准不是「谁多」，而是权限点是否独立于导航被消费。** 本仓当前有「无页面权限点」
（4 个 shared element + updateProfile）和「双域复制」两个弱信号，但还没有多棵导航/多消费面
复用同一权限点的强需求，所以**尚不到必须拆表的阶段**。

**Q2：菜单双份合理吗？**

不合理，但它是 realm 隔离的必然结果：`getRolePermissions` 只取 `menu.realm === role.realm`
的菜单，所以同一 shared 权限要在两个 realm 各建一行（app 侧 hidden），角色授权 UI 里也会
出现两个 `Shared`。这不是「菜单/权限应该两张表」的证据，而是「realm 还是授权维度」的证据。
把 realm 从授权链移除并合并菜单/角色后，这 5 个重复码与重复 `Shared` 目录自然消失。

**Q3：那要不要拆 `sys_permission`？**

**建议先不拆，先做「唯一权限目录 + 唯一性/稳定性 + 授权 UI 分组」**（§4.3）。理由：120 个
权限码几乎与 120 个 element 行一一对应；拆表不改变任何授权结果，却要改 RBAC provider、缓存、
visitor/root 派生、seed/parity、角色 UI；当前最痛的是跨 realm 重复与隐藏行，不是合表本身。
如果后续出现「多导航复用权限」「只授权不出现在菜单」「权限需要独立生命周期」中的两个，再按
§4.1/4.2 拆。

**Q4：行业有没有「权限目录是唯一真源、菜单只做展示」的成熟案例？**

有：ABP 的权限定义（代码里的 `PermissionDefinitionProvider`）与菜单（`MenuContributor` 中
`.RequirePermissions`）就是这种关系；Keycloak Authorization Services 的 Resource/Scope/
Permission/Policy 也是授权域与 UI 解耦。它们成立的前提是权限点被当作稳定标识、有独立生命周期
与对账。本仓的 contract 常量 + seed parity 已具备一半基础，缺的是全局唯一与目录视图。

## 6. 来源（2026-12-22 检索）

- RuoYi-Vue 官方文档《快速了解》（菜单管理：配置系统菜单、操作权限、按钮权限标识；角色管理：
  角色菜单权限分配）：<https://doc.ruoyi.vip/ruoyi-vue/document/kslj.html>
- RuoYi-Vue 官方 SQL（`sys_menu` / `sys_role_menu`，含 `menu_type`、`perms`）：
  <https://github.com/yangzongzhuan/RuoYi-Vue/blob/master/sql/ry_20261117.sql>
- RuoYi-Vue 前端手册（`v-hasPermi` 按钮级权限）：
  <https://doc.ruoyi.vip/ruoyi-vue/document/qdsc.html>
- ruoyi-vue-pro（Yudao）官方 SQL（`system_menu` 的 `permission` / `type` / `菜单权限表`）：
  <https://github.com/YunaiV/ruoyi-vue-pro/blob/master/sql/mysql/ruoyi-vue-pro.sql>
- Ant Design Pro 权限管理（v1/v2 的 `authority` 路由/菜单；v5 的 `src/access.ts` + 路由 `access`）：
  <https://v1.pro.ant.design/docs/authority-management>、
  <https://github.com/ant-design/ant-design-pro/blob/adfd44085738ca953573a13322c1ba84aca8b9e3/docs/cheatsheet.zh-CN.md>
- Sa-Token 官方《权限认证》（`StpInterface` 权限码、角色与权限分开校验、按钮级权限）：
  <https://sa-token.com/use/jur-auth.html>
- Apache Casbin《菜单权限》（菜单当资源、`g2` 菜单层级、策略示例）：
  <https://casbin.apache.org/zh/docs/menu-permissions/>；RBAC 概览：
  <https://casbin.apache.org/zh/docs/rbac-overview/>
- ABP Authorization（`PermissionDefinitionProvider`、按 User/Role/Client 授权）：
  <https://abp.io/docs/10.6/framework/fundamentals/authorization?LanguageCode=en>；
  Navigation Menu（`.RequirePermissions(...)`）：
  <https://abp.io/docs/11.0/framework/ui/mvc-razor-pages/navigation-menu>
- Keycloak Authorization Services Guide（Resource / Scope / Permission / Policy）：
  <https://www.keycloak.org/docs/latest/authorization_services/index.html>
- AWS IAM Policy evaluation logic（身份/资源策略、显式拒绝、默认拒绝）：
  <https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html>
- NIST RBAC FAQ（角色=权限集合；权限=对对象执行操作的许可；标准不涉及菜单）：
  <https://csrc.nist.gov/projects/role-based-access-control/faqs>
- OWASP Authorization Cheat Sheet（最小权限、默认拒绝、逐请求校验、不依赖客户端）：
  <https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html>
- OpenFGA《Modeling Roles》（关系/角色/权限建模；导航不在授权模型内）：
  <https://openfga.dev/docs/best-practices/modeling-roles>
- 腾讯云开发者社区《权限管理的通用设计》（2026-02；合表 vs 分表两种方案的实践对照）：
  <https://cloud.tencent.com/developer/article/2629971>

> 注：外部链接与页面内容可能随版本变化；官方框架建议以对应版本的文档为准。本仓表格里的
> 项数为 2026-12-22 HEAD 种子基线口径，复核请用 `verification-artifacts/round17/realm-research/`
> 中的脚本与 JSON。
