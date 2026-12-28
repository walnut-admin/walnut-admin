# 初始化数据（seed）

本目录是**随仓库发布的初始化数据集**：装好库、跑一条命令，应用就能起来、界面有字、权限树完整。

```bash
pnpm walnut db:seed:pg              # 按 id 幂等 upsert 进 PostgreSQL（重复跑安全）
pnpm walnut db:seed:pg --dry-run    # 只看会写什么，不落库
pnpm walnut db:seed:pg --admin <userName> --password <口令>   # 现生成 admin 口令凭证（见下）
pnpm walnut db:credential-check                    # 只读探针：库存口令行能否解密 + valueHash 自洽
pnpm walnut db:auth-readiness                      # 生产登录 readiness 门禁：账号 / 角色 / 登录身份 / 口令凭证 + env 指纹
pnpm walnut db:bootstrap-auth --dry-run --admin-password <口令> --root-email <邮箱> --root-phone <手机号>   # 新库首装收尾（先看计划；不加 --dry-run 才写库）
```

生产 Deploy 会在 seed / 数据平面 / 健康之后自动跑 `db:auth-readiness`；它查的不是单个 password 行，
而是“这套库里这些登录凭证 + 账号/角色 + root 联系身份在本环境是否能真的登录”。新库首装允许手动
`workflow_dispatch` + `allow_auth_bootstrap=true` 临时降级为 warning（只限干净空库）；放行后在 backend 容器内跑
`db:bootstrap-auth`（随 seed-tooling 下发，幂等：root/developer/admin + 角色绑定 + root email/phone login+security

- 三个账号 OPAQUE 口令；单事务，写后 OPAQUE 握手自验 + 严格 readiness 通过才提交；不打印口令/邮箱/手机号），
  再以默认 `allow_auth_bootstrap=false` 重跑。完整容器内命令见 deploy/README.md「新库首装凭证 bootstrap」。

凭证探针（`db:credential-check`）读 `sys_user_identity` 的 `type='password'` 行，按当前 env 的
`USER_ID_ENCRYPTION_KEY` / `USER_ID_HASH_SALT` 判定 `ok` / `stale-format` / `missing-identity`；
任一行不可用 ⇒ 退出码 1，并给 `db:seed:pg --admin <账号>` 修复命令。改过凭证格式或密钥后先跑它。

正源与再生成：**仓库为本目录的唯一真源**，且数据不是"某次手工导出的快照"，而是**可以机械再生的产物**：

```bash
pnpm walnut db:export:pg --out apps/server/.tmp/pg-export      # ① 库 → 快照（Extended JSON，uuid 本体）
pnpm walnut db:seed:reshape --from apps/server/.tmp/pg-export  # ② 快照 → 行形态（写本目录）
```

> ### ⚠️ 两条与「写本目录」有关的行为（批次 5-B 起，改之前先读）
>
> 1. **`db:export:pg` 的默认输出目录已经是 `apps/server/.tmp/pg-export`** —— 第 ① 步的 `--out`
>    可以整段省略（写了也一样）。默认不指向本目录是**有意的**：快照是中间物，本目录是行形态真源。
> 2. **`--out` 指到本目录会直接报错**：命令在连库之前就拒绝执行，退出码 **2**（前置条件未满足，
>    不是「查出违规」的 1），一个文件都不会写。原因是把 Extended JSON 快照写进真源 = 把真源打回
>    旧格式（`pnpm walnut lint:seed` 会判红，运行期的 EJSON 映射层也会重新长回来 —— 那层映射今天只剩
>    `tooling/scripts/src/db/ejson.ts` 这一个历史兼容器，见下）。`--anonymize` 是同一
>    条红线（脱敏有损，永不许覆盖真源）。
>
> 子目录不在拦截范围内 —— 别把快照放在 `apps/server/db/seed/` 下面任何一层。

改完形状/映射后跑一次双库对拍（旧 seed + 旧管线 与 新 seed 各灌一个空库，逐表逐列比）：
`pnpm walnut db:seed:verify`。（Phase 5a 起 MongoDB 通道 `db:seed` / `db:export` / `seed:pack` 已退役。）

## 进了哪些集合

本节**不抄行数**（会腐烂：C3 / C7 各改过一次数据，计数就失准了）—— 每表的实际行数以
对应 `.json` 的数组长度为准，`pnpm walnut db:seed:pg --dry-run` 会逐表打印 `文档 N / upsert N`。
下面写的是各集合的**内容判据**，加行 / 删行只要判据不变就不用改本节。

| 表                                | 内容（判据）                                                                                                       | 作用                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| `app_setting`                     | 通用产品 / UI 配置（`app.functional.front*` 等）；auth / security / access 策略键已迁移 Policy Center 或代码不变量 | 通用设置页与前端开关   |
| `sys_lang`                        | 语言清单（en_US / zh_CN）                                                                                          | 前端语言切换           |
| `sys_locale`                      | 前端语言包：每个 key 在各启用语言下都有译文                                                                        | 界面上所有的字         |
| `sys_menu`                        | 菜单与权限点：`permission` ⊆ `@walnut/contract` 权限全集（`pnpm walnut lint:seed` 单相校验）                       | 侧边栏与按钮权限       |
| `sys_role`                        | 内置角色（`visitor` / `admin` / `root` / 开发 …）                                                                  | RBAC                   |
| `sys_user`                        | 演示账号档案（`visitor` / `admin`）—— **不含任何凭证**，见下                                                       | 演示登录               |
| `sys_dict_type` / `sys_dict_data` | 语义字典：受管字典的值集与 `@walnut/contract/dict` 全等（`pnpm walnut lint:seed` 机械校验）                        | 下拉 / 标签展示        |
| `sys_user_role` / `sys_role_menu` | 授权关系 junction 独立文件，**别删**：删了登录后权限与侧边栏是空的                                                 | 角色 → 用户 / 菜单授权 |

`sys_user` 是从导出里**裁剪**过的：只留演示账号，头像外链置空（原始导出里有开发者本人账号）。

## 内置角色属性与授权矩阵（2026-12-27）

角色属性由 `sys_role.json` 的显式列表达（DB 列 `is_super` / `is_read_only` / `require_mfa` / `is_protected`）：超管、只读、MFA 与保护语义全部读属性，不再按角色名决定行为。新建角色默认 `require_mfa=true`、其余三列 false。角色名、菜单名与权限码在全局唯一；任何账号都可以被授予任意启用角色与菜单（不再有旧的分区维度或跨区授权限制）。

内置角色的最小权限矩阵由 `sys_role_menu.json` 表达；改授权时以判据为准（实际行数以 JSON 数组长度为准，别在这里抄会腐烂的计数）：

| 内置角色         | 角色属性                                    | seed 授权口径                                                                                                                                                                                                                                         | 判据 / 说明                                             |
| ---------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `admin`          | `require_mfa`                               | 后台读写权限 + 自助权限（`system:user:updateProfile`、MFA TOTP 状态、设备自助等；偏好写入与改密为认证自助、不挂权限点）；策略面**只读**：`system:auth:policy:{list,read}`、`system:policy-center:{list,read,simulate}` + `/system/policy-center` 菜单 | `sys_role_menu.json`；策略写权限只给 developer / root   |
| `developer`      | `is_protected` + `require_mfa`              | 应用 / 运维权限（`app:setting:*`、健康 / 监控 / 日志 / 缓存等）+ `app:shared:vendor:keys`（`/auth/keys`）+ 策略 `system:auth:policy:{list,read,update}` + `system:policy-center:{list,read,update,simulate,rollback}` + `/system/policy-center` 菜单  | 用于运营与排障；不含用户 / 角色写权限                   |
| `app-user`       | 不要求 MFA；`data_scope=SELF`               | 最小自助 `system:user:updateProfile` + 共享能力 `app:shared:area:{children,feedback}:list`、`app:shared:vendor:keys`、`app:shared:ali:sts`；保留 `AppSelfService` 菜单作为自助入口                                                                    | 公共自助注册 / 建号默认角色；仅自助入口，无后台管理菜单 |
| `visitor`        | `is_read_only` + `require_mfa`              | **不写**显式 `sys_role_menu` 行；只读权限由可见菜单派生（`@walnut/contract` 的只读后缀白名单 + ALI STS）                                                                                                                                              | 派生语义不靠 junction；写权限只能来自其他角色           |
| `root`           | `is_super` + `is_protected` + `require_mfa` | **不写**显式 `sys_role_menu` 行；权限由超管属性短路到全部启用菜单                                                                                                                                                                                     | 不要为 root 补 junction（写了也会被 drift spec 判红）   |
| `test-home`      | `require_mfa`                               | 只授予首页菜单 `Homepage`（回归夹具角色）                                                                                                                                                                                                             | 测试用；不要扩展授权                                    |
| `test-dashboard` | `require_mfa`                               | 只授予仪表盘菜单 `Dashboard`（回归夹具角色）                                                                                                                                                                                                          | 测试用；不要扩展授权                                    |

**共享能力与自助入口**：`app:shared:ali:sts` / `app:shared:area:*` / `app:shared:vendor:keys` 的权限码全局中立，菜单只在后台 `Shared` 子树登记一份（可见及显式可授予路径不再重复维护）。`app-user` 默认持有 4 个 shared 权限（`area children/feedback`、`vendor keys`、`ali sts`）与最小自助 `system:user:updateProfile`；其他角色按需显式授予（默认拒绝 → 40105）。`/shared/ali/sts` 对所有调用方一律只授予本人前缀 `u/<userId>/`（对象资源 + `ListObjects` 的 `oss:Prefix` 条件；`userId` 缺失 / 非法时 fail-closed），**不提供任何 bucket 级自动权限**；动作集由角色 `is_read_only` 控制（只读角色只给只读动作）。`admin` / `visitor` 默认不授予 `vendor keys`（仍 40105）；`developer` 显式持有 `vendor keys` 与 area / STS；`root` 靠超管属性短路。**既有库**要拿到 `app-user` 的新授权需重播 `db:seed:pg`（junction 只补缺不回收）；应用端上传的对象键统一为 `u/<userId>/...`。

其它默认与门禁：

- **策略配置已迁出 `app_setting`（ADR 0045）**：`app.auth.*` / `app.global.*` / `app.functional.role` / `app.default.role` / `app.crypto.hkdfInfo` 由 Policy Center 策略族（权威值在 `sys_policy_value`，缺省值由 descriptor 定义）或代码常量承载；`app_setting.json` 只保留通用前端 / 产品配置。`pnpm walnut lint:seed` 的禁入规则会拒绝 auth / security / crypto / 角色默认键回到 seed；`adminSignup` 已随共享注册统一到 app-only 废弃并由 Policy Center schema 丢弃。
- **AuthPolicy 可见菜单**：`sys_menu` 在 System catalog 下登记可见菜单 `AuthPolicy`（path `auth-policy`，component `system/auth-policy/index`），其下三个 element 权限点 `system:auth:policy:{list,read,update}`；后端的 `system:auth:policy:*` 端点在 controller 装饰器里锚定，seed 必须让每个权限点有菜单行。
- **Policy Center 可见菜单与权限**：`sys_menu` 在 System catalog 下登记可见菜单 `PolicyCenter`（path `policy-center`，name `PolicyCenter`，component `system/policy-center/index`，title `sys.menu.system.policyCenter`）及五个 element 权限点 `system:policy-center:{list,read,update,simulate,rollback}`；`sys_role_menu` 授予 developer 菜单 + 全 5 权限、admin 菜单 + `list/read/simulate`、visitor / root 不写显式授权；`sys_locale.json` 增加 `sys.menu.system.policyCenter` 与 `sys.policyCenter.*` 的 zh_CN / en_US 文案（页面 `apps/admin/src/views/system/policy-center/**` 消费，seed 与页面 fallback / key 集由 admin 文案测试与 `lint:seed` / `policy-center.seed.drift.spec.ts` 对账）。
- **UI 文案**：策略 / 会话 / MFA / visitor 只读提示 / Policy Center（`sys.policyCenter.*` 与菜单标题）等新增文案 key 已随 `sys_locale.json` 入库（`zh_CN` / `en_US` 双语；策略页与共享 `tr` 的 key 集由 admin 侧 `locale-keys.test.ts` / Policy Center 文案测试与 seed 双向约束）。
- **机械门禁**：`pnpm walnut lint:seed` 校验必需 / 禁入集合、`app_setting` 策略键禁入（`app.auth.*` / `app.global.*` / `app.crypto.*` / 角色默认键）、全局角色名 / 菜单名 / 权限码唯一、`sys_menu.permission` ⊆ `@walnut/contract` 权限全集、菜单 component 与 admin 视图 / `defineOptions name` 一致、junction 无悬空 / 重复；`apps/server/apps/api/test/architecture/seed-permission-parity.drift.spec.ts`、`auth-client-policy.seed.drift.spec.ts` 与 `policy-center.seed.drift.spec.ts` 进一步对账 contract 权限 ↔ controller 装饰器 ↔ `sys_menu`（含 Policy Center 菜单 / 5 权限）↔ `sys_role_menu`（admin 只读策略 + Policy Center 菜单 / `list/read/simulate`、developer 全授 + 菜单、visitor / root 不写显式授权）。新增权限点或改内置角色授权时，先改 seed 再跑 `pnpm walnut lint:seed` 与这些 drift spec。

## 刻意**不**进本目录的东西（每一条都有理由，别当成漏了）

| 没进的东西                        | 为什么                                                                                                                                                                       | 那谁来补                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `app_key`                         | 里面是**真实密钥材料**（RSA 私钥 PEM、AES `keyB64`）。提交进公开仓既是泄密，也会被本仓的 `lint:secrets` 判红                                                                 | `db:seed:pg` **现生成**一套 ACTIVE 的 AES + RSA（每个安装各自一套，这也更对） |
| `sys_user_identity`               | 口令凭证是 OPAQUE 注册记录，**绑定服务端的 `AUTH_OPAQUE_SECRET`**（该 secret 就是 OPAQUE 的 `serverSetup`）—— 换个环境必然登不进去，发布它等于发布一份在别人机器上无效的凭证 | `db:seed:pg --admin <userName> --password <口令>` 用真实注册流程现生成        |
| `sys_user_mfa` / `sys_user_oauth` | MFA 密文用 env 密钥加密（跨环境解不开），且属用户隐私；OAuth 绑定是运行时状态                                                                                                | 各自在使用中产生                                                              |
| `sys_device` / `sys_user_device`  | 设备指纹 / IP / 地理位置历史 —— 运行时状态 + 个人数据                                                                                                                        | 各自在使用中产生                                                              |
| `shared_area`                     | 66 万条行政区划（89.3 MB，gzip 后约 7.4 MB）。**随 Release 作为发版资产发布**，版本号与 tag 对齐                                                                             | 下载资产后经 PG 通道导入（区划通道随 Mongo 退役的重建安排见 phase3-plan §5）  |

## 格式

- 每个表一个 `.json`，内容是 **PG 行数组**：`{ "id": "<uuid>", "created_at": "2026-…", … }`。
- 列名就是 PG 列名（snake_case），时间列是 **ISO 字符串**（timestamptz 直接吃它），jsonb 列是 JSON 值。
- junction 表（`sys_user_role` / `sys_role_menu`）各有独立文件：一行的两列都是 uuid 引用，**没有 `id`**。
- **不再有 Extended JSON**（`$oid` / `$date`）：出现即被 `pnpm walnut lint:seed` 判红（真源退回旧格式 =
  运行期映射层又会长出来）。
- **EJSON 只活在「导出 / reshape」这条中间物通道上**：解析与序列化的实现是
  `tooling/scripts/src/db/ejson.ts`，消费者只有 `export-pg.ts`（`db:export:pg` 写快照）与
  `seed-reshape.ts`（`db:seed:reshape` 读历史导出）——**两者都是历史兼容器**，不是运行期映射层。
  本目录的行形态真源与它们无关，播种器不经过 EJSON。
- 播种按主键 upsert：业务表整行刷新为 seed 值，junction 只补缺不回收（seed 不是"清库"）。
- 列 / 主键 / 外键 / jsonb 的判据全部来自 PG 元数据，播表顺序是 FK 拓扑序 —— **加一列不需要改映射**，
  重新导出一次即可。
- 本目录对应**最终全局账号—角色—权限结构**：不提供对已部署旧库的原地升级迁移。旧库需先备份，
  再按新迁移链重建数据库并重播 seed，最后按字段映射导入业务数据（不再保留旧的分区维度与对应列）。
