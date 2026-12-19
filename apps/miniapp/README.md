# @walnut/miniapp

微信小程序骨架（weapp-vite 7 + wevu + Vue 3）。**演示骨架、无业务内容**：3 个 tab
（首页 / 组件 / 我的）+ 关于（R1 动态菜单二级入口）+ 登录页，用来验证以下能力——

1. weapp-vite 的 Vite 8 编译链能产出 weapp 包（`wv build` → `dist/`）；
2. pnpm 符号链接的 platform-any 共享包（`@walnut/contract` / `@walnut/types` /
   `@walnut/utils`）能被 `resolve.conditions` 的 `source` 条件直接吃源码——共享包源码
   不引入 Node API，vendor 仅有 guarded 探测；
3. axios + `@wevu/web-apis` 能在小程序构建期解析，首页能打真实后端接口；
4. 运行期语言包 / 亮暗主题 / 三层登录守卫可用；OPAQUE 登录 / 口令设置经 WXWebAssembly 适配
   （`cap_wasm_bg.wasm` 标准 cap-wx + `opaque_bg.wasm`），Node 协议闭环与 DevTools 真实链路
   已验证；真机 iOS / Android 仍需按验收清单手工补验；
5. 方案 C 动态菜单：page registry 定 tab 成员，菜单投影从真实 `GET /auth/permissions`
   拉取（未登录 / 失败 / 畸形响应回落 registry 默认），只做顺序 / 文案 / 图标 / 徽标 /
   可见性与二级入口，并在登录 / 刷新 / 角色变化后自动重拉；
6. 主包 ≤ 2MB（`scripts/check-main-package-size.ts` 在 `build` 后置跑）；
7. 管理员 MFA（TOTP / 备用码）与扫码确认：客户端 UI 与服务端允许集都已落地（K7c）；
   管理员账号 OTP 后走 MFA → admin realm，可确认 admin-web 二维码；真机 / DevTools 证据待补。

技术栈：**weapp-vite 7.13.0 + wevu 7.13.0**（严格同版本）、Vue 3 SFC、Wot UI 2.5.1
（官方 `WotUiResolver` 兼容层，版本由本仓自行验收）、Tailwind CSS 4（weapp-vite 内置，`rem2rpx`）。
迁移前的 Taro / Webpack5 链已完整退场（依赖、catalog、overrides、audit 投影、knip 均无残留）。

## 验证边界：L0 / L1 均已验证

- **L0（2026-12-10 已全绿，无需 DevTools）**：`wv prepare`、`wv build`、`wv analyze --budget-check`、
  两段 `vue-tsc` 类型检查、ESLint、纯逻辑 vitest、`test:runtime` headless 渲染、
  主包体积门禁、`pnpm prepush`。
- **L1（DevTools）**：首页真实语言包请求（成功 / 失败态）、三个 tab 的真实切换、
  Wot UI 组件在 DevTools 里的渲染、`test:weapp` automator 冒烟通过。
- **WXWebAssembly 真链路（2026-12-16 DevTools 闭环）**：`MINIAPP_REAL_AUTH_E2E=1` 下 automator 实测
  统一能力探测 → OTP 登录（WXWebAssembly CAP 求解 + `X-Cap-Token` 重试）→ 个人中心账号密码入口 →
  OTP reauth 设置口令 → OPAQUE 密码登录 → 会话持久化 → 40120 refresh 轮换 → 旧口令改密 →
  旧口令被拒 / 新口令登录通过，console 无 error。真机 iOS / Android 仍需发布前手工验收。

## MFA / 扫码确认（已落地；K7c 服务端已放开）

- **MFA 页**（`src/pages/mfa/`）：OTP / 密码 / 微信登录成功后，按 AT payload 的
  `mfaSetup && !mfaVerified` 跳转；支持 TOTP 6 位码与 12 位备用码；40114 / 40115 / 40122
  有独立文案，成功后恢复原页面（默认首页）。app realm 账号不受影响。
- **扫码入口**：登录后 `PageShell` 右上角扫码图标，只在当前会话 `realm=admin` 或本地
  feature flag / 能力探测允许时显示（app realm 普通用户不可见）。取图走
  `wx.scanCode({ onlyFromCamera: false })`，相机优先、相册由微信原生界面兜底。
- **扫码确认页**（`src/pages/scan/`）：解析 `walnut-admin://auth/qr#t=<ticket>`，ticket
  只存内存（不进 storage / URL / 日志）；确认页只展示服务端白名单字段（站点 / UA / 地点 /
  短码 / 掩码账号 / 时间），显式 approve / deny，默认动作是拒绝；确认端不持有 Web AT / RT。
- **当前边界**：服务端 QR scan / confirm 的 `RequireClientType` 已放开到四端，但要求
  **admin realm 会话**（`@RequireRealm(admin)`）；app 账号扫码会收到 40122。页面明确提示
  「当前账号 / 端暂不能确认」，**不会假成功**。
- **真机 / DevTools 待验证**：`wx.scanCode` 的相机权限拒绝文案、相册入口、扫码确认页在
  真机上的布局与倒计时；MFA 页在 DevTools 的键盘 / 输入类型。当前只覆盖纯逻辑单测与
  `wv build`，未做真机验收。

## 目录结构

```text
apps/miniapp/
├─ .env                         # 开发期 API base（127.0.0.1:3300/w/v1，进仓库、非敏感）
├─ .env.production              # 生产合法域名占位，上传前必须替换
├─ project.config.json          # miniprogramRoot: "dist/"
├─ weapp-vite.config.ts         # defineConfig from 'weapp-vite/config'
├─ tsconfig.json                # 应用侧：src + types + .weapp-vite/*.d.ts（手写，不 adopt 生成 solution）
├─ tsconfig.node.json           # 配置 / 脚本 / 测试 / eslint
├─ eslint.config.ts             # 仓库 Vue 预设 + @weapp-vite/eslint 的 wevu / 小程序运行时预设
├─ vitest.config.ts             # 纯逻辑单测
├─ vitest.runtime.config.ts     # weapp-vite/test headless 渲染
├─ vitest.e2e.config.ts         # automator（DevTools）用例
├─ scripts/
│  ├─ check-main-package-size.ts
│  └─ generate-tabbar-icons.ts  # 生成 static/tabbar/*.png（产物提交，不手改）
├─ test/
│  ├─ runtime/                  # headless：home / login / components / profile / navigation
│  └─ weapp.e2e.spec.ts         # automator：打开应用根目录
├─ types/                       # vite-env / 静态资源模块声明
└─ src/
   ├─ app.vue                   # defineAppJson(pages / tabBar / window) + 全局样式入口
   ├─ app.css                   # @import 'tailwindcss' + 全局基线
   ├─ app-page-registry.ts      # 构建期页面 / tab 成员真源（app.vue 相对导入）
   ├─ pages/{home,components,profile,about,login,scan,mfa,legal}/index.vue
   ├─ custom-tab-bar/           # tabBar.custom 的约定入口（index.vue + index.wxss）
   ├─ navigation/               # 权限 matcher / 投影纯函数 / 页面访问守卫 / 运行期投影与 tabBar 同步
   ├─ i18n/                     # 运行期语言包、chrome 本地化、主题
   ├─ qr/payload.ts             # walnut-admin://auth/qr#t= 纯函数解析
   ├─ transitions/              # 页面进场过渡配置
   ├─ composables/              # keep-alive 数据 / ref 缓存
   ├─ components/PageShell/     # index.ts（导出）+ index.vue（实现）+ index.wxss
   ├─ http/
   │  ├─ http-client.ts         # 纯逻辑：unwrapEnvelope / MiniAppHttpError（继承 BusinessRequestError）/ HttpClient
   │  ├─ axios-client.ts        # 传输层：@walnut/http Axios 实例；默认 business layer，保留旧拦截器 + 回滚开关
   │  └─ business/              # @walnut/request 端侧适配：env / signer / session / cap / effects / overrides / layer
   ├─ api/{auth,auth-token,locale,otp,wechat,mfa,qr,permissions}.ts
   └─ static/tabbar/            # 生成的原生 tabBar 图标（普通 / 选中）
```

`.weapp-vite/` 是 `wv prepare` 再生的类型与构建缓存，已 gitignore；`dist/` 是构建产物，同样不进仓。

## 本机环境准备

### 微信开发者工具（L1 与 `test:weapp` 的前置）

1. 安装**微信开发者工具 Windows 64 位稳定版**（图形化安装，命令行安装器不代为登录）。
2. 打开工具，**扫码登录**有该小程序开发者权限的微信账号（`project.config.json` 已配置
   真实 AppID `wx9028775f9f42e6aa`；换主体 / 换小程序时同步修改）。
3. 工具里进 **设置 → 安全设置**，打开 **服务端口（CLI / HTTP 调用）**。automator 与
   `test:weapp` 都依赖它；不开时用例会优雅 skip 并提示缺什么。

其他环境：

- Node >= 24.24.0、pnpm >= 12.10.0；仓库根 `pnpm install`。
- 开发者工具默认安装路径（automator 会按顺序探测）：
  `C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat`、
  `C:/Program Files/Tencent/微信web开发者工具/cli.bat`、
  `/Applications/wechatwebdevtools.app/Contents/MacOS/cli`。
  装在别处时用环境变量覆盖：`MINIAPP_DEVTOOLS_CLI=<cli.bat 绝对路径>`。
- automator 的调试端口默认 `9420`，可用 `MINIAPP_DEVTOOLS_PORT` 覆盖。

### 本机后端

本端开发基址是 `http://127.0.0.1:3300/w/v1`（与 desktop 的 `test:smoke` 同口径）。
根 `pnpm dev` 的后端默认起在 **3000**，所以本地联调二选一：

```bash
APP_PORT=3300 pnpm dev        # 让后端对齐本端 .env 的 3300
# 或构建时覆盖基址（见「构建期 env」）
VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3000/w/v1 pnpm --filter @walnut/miniapp build:weapp
```

## 本地开发流

```bash
pnpm --filter @walnut/miniapp dev             # wv dev（watch；读取 .env 的开发基址）
pnpm --filter @walnut/miniapp build:weapp     # 只编译（dist/）
pnpm --filter @walnut/miniapp build           # 编译 + 主包体积核对
pnpm --filter @walnut/miniapp bootstrap:weapp # wv prepare + 编译 + 产物存在性 + 体积
pnpm --filter @walnut/miniapp check:analyze   # wv analyze --budget-check
pnpm --filter @walnut/miniapp clean:build     # 清 dist/
```

- `wv prepare` 负责再生 `.weapp-vite/` 的类型声明；`types:check` 已串上它，干净检出不必手动跑。
- **`wv build` 默认 production mode**：不带 `--mode` 时读取 `.env.production` 的占位域名，
  `.env` 的开发地址只在 `wv dev` / `--mode development` 下生效。plain `build:weapp` 的产物带
  占位域名是**预期行为**；本地要在 DevTools 里联调，用 `wv dev`，或在构建命令上覆盖
  `VITE_MINIAPP_API_BASE_URL`（环境变量优先级最高）。
- 不设置 `--open`：无 DevTools 的机器上不会拉起 GUI；需要时手动 `pnpm --filter @walnut/miniapp exec wv dev --open`。

用微信开发者工具打开**仓库内 `apps/miniapp` 目录**（不是 `dist`）：根 `project.config.json`
的 `miniprogramRoot` 指向 `dist/`。weapp-vite 不往产物里复制 `project.config.json`，
automator 也按同样方式打开应用根目录。

## 构建期 env 与合法域名

- `apps/miniapp/.env`：开发基址 `VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3300/w/v1`，
  非敏感、进仓库。
- `apps/miniapp/.env.production`：`https://<your-domain>/w/v1` 占位，**上传前必须替换**为
  微信公众平台「开发管理 → 服务器域名」登记的 https 合法域名。**不要把 `127.0.0.1` 带进生产包。**
- `.env` 的 `VITE_SERVER_STATIC_PUBLIC_KEY` 是 OPAQUE 服务端静态公钥（非私钥），admin 侧
  同名变量消费；必须与后端 `AUTH_OPAQUE_SECRET` 同源，否则登录以 `SERVER_KEY_MISMATCH`
  失败。按环境轮换 secret 时要在对应 `.env.*` 覆盖该值。
- `src/**` 不硬编码 base：axios 实例只在 `src/http/axios-client.ts` 读一次
  `import.meta.env.VITE_MINIAPP_API_BASE_URL`，页面展示的也是这个构建期值。
- 登录页协议链接：`VITE_MINIAPP_USER_AGREEMENT_URL` / `VITE_MINIAPP_PRIVACY_POLICY_URL` 是
  可选构建期 env，只接受 https 绝对地址（无凭据段）；留空时登录页只展示《用户协议》
  《隐私政策》文字、不渲染可点链接。配置后点击进入 `pages/legal` web-view 页（只认
  `kind` 枚举，不从 query 读任意 URL）。**外部协议正文与微信业务域名白名单是部署前置**：
  域名必须在微信公众平台「开发管理 → 业务域名」登记，否则 web-view 无法打开；未登记前保持
  留空即可继续使用文字兜底。

`project.config.json` 的 `setting.urlCheck: false` **仅限开发期**直连本机后端：

- 开发期：保持 `false`，DevTools 不校验域名；
- 真机 / 体验版 / 线上：改回 `true`，并在微信后台登记 https 合法域名。换域名 + 改 `urlCheck`
  是同一组发布前置，缺一不可。

## 业务请求层（`@walnut/request`）

`axios-client.ts` 默认把请求/响应拦截交给 `@walnut/request` 的 `createBusinessRuntime`（端侧适配在
`src/http/business/*`）；`@walnut/http` 的 Axios 实例/传输、CAP raw 通道、wx 存储、**设备 RSA / 浏览器式签名**（Round6；`X-Sign` 裸 64 hex + timestamp + nonce）、路由与通知仍留在端侧，**不改服务端 / 签名 / 密钥协议**。

> **2026-12-19 Round4 状态**：`@walnut/auth-sdk` 已接入（`business/auth-client.ts` 组合根；`session.ts` 为 `SessionPort` 薄适配；
> `applyAuthTokenPayload` 改 async → `commitAuthResponse`；`retryRotateRace:false`；`MINIAPP_CODE_OVERRIDES` 的 40102-rotate 单端终态保留）。
> `storage-sdk` 已接（`1d90e755`：记录 v2 + keyring + AAD、v1 双读迁移、旧明文 vault 不可用 fail-closed、纯 JS AES-GCM-AAD；同步 API 保留）；Round4 未重跑 DevTools / 真实后端 e2e；真实相册 QR 只在 Android APP 验证。
> 见 [小程序路线图](../docs/src/zh-CN/content/roadmap/miniapp.md) 与 [ADR 0053](../docs/src/zh-CN/content/adr/0053-client-sdk-four-packages-and-session-key-policies.md)。
>
> **2026-12-19 Round6 状态**：**native 设备 RSA / 浏览器式签名已落地** —— 纯 JS RSA（`@walnut/crypto-sdk/rsa-purejs` / `node-rsa@2.1.0`；`src/utils/device-rsa.ts`，PKCS#8 用 storage-sdk v2 AES-256-GCM+AAD 包裹于 `WALNUT_MINI_DEVICE_RSA_KEY`，30 天 TTL、损坏 / 过期重建、登出不清、`onHide` 丢内存引用；**同沙箱 best-effort，非 OS Keystore**）；登录后 `challenge {force:true}` → `initial` → `/aes-key`（v1 响应信封：RSA 解 60B key|iv|tag + 纯 JS AES-GCM）→ 内存 `aesKey`；每请求 `X-Sign` 裸 64 hex + `X-Timestamp` + `X-Nonce`，双因子 `HKDF-SHA256(SHA256(sessionKey), aesKey, hkdfInfo)`（与 admin 同口径）；UA 固定 `walnut-miniapp`、`x-device-id` 与 AT 绑定、跳过 signTicket。**旧 `signKey` 存储 / 签发 / `/sign/miniapp/key` 调用 / 40112 自愈 / 回滚拦截器已移除**；`sessionKey` 随 `ACCESS` 记录加密落盘（冷启动恢复），`exportKey` 独立内存态（`getExportKey`；refresh 保留、清态清空）。**storage**：`.bak` 自动恢复 + `.anchor` + 30 天 rotate → reencryptAll → retire、`onHide` 零化、`sealRecordSync`；**error P2**：40118 锁定页、40119 `StepUpPort` 指引页（不采集验证码）、40100 `business`、notify 3s 去重；**auth P2**：MFA 要求轮换 RT、`restore()` 移除、`SessionEndReason`、refresh 15s timeout。构建需 `--minify`（主包 **1357.7 / 2048 KB**；未 minify 超限约 91 KB）；单测 **66 files / 665**；`test:runtime` 4/7 files / 15/25（MCPCore 缺 `wx.getRandomValues` + 旧 mock；非门禁）。**未做**：真实微信 DevTools / 真机 / 真实后端全链 E2E；字段加密 v1 通用 transform 未接（仅 `/aes-key` 信封）；`40122` / `40109` / `40121` 真实 DevTools 注入；miniapp 录屏。详见 [Round6 实现摘要](../docs/src/zh-CN/content/monorepo/round6-native-rsa-exportkey.md)。
>
> **2026-12-20 Round7 状态**：**Sign v2 / 一次性 ticket / 响应签名 / R2-B 已接** —— 所有签名请求发 `X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`（canonical 10 字段含 UA / `ticketId`；wire body SHA-256；登录前 `anon:req` 匿名单因子）；高敏操作 40119 → step-up 页（采集验证码 / 备用码）→ `POST /security/sensitive/verify` 换 45s 一次性 ticket → 带 `X-Sign-Ticket` 重放一次（消费即焚；旧 15 分钟 `sensitive_op:*` 下线）；响应验签默认 enforce（`X-Response-Sign`，失败 `BusinessRequestError(code=40099, kind='response-signature')`，不清态 / 不重试）；R2-B 握手识别 `previousChallenge`，旧钥丢失尝试自动 `POST /security/sign/reset` **最多一次** → 首次登记（仅 fresh-login 生效；miniapp 无内联入口；**未 E2E 验证**；`SIGN_RESET` 免签、reset 端点策略不进通用 step-up（F2）；旧 `sensitive_op` 不读）；`/security/sign/*` 与 `/security/rsa/*` 的 `@WalnutAdminGuardMFAFree()` 已合入。
> 旧 signKey 通道**彻底删除** —— 服务端 `MiniAppSignService` / `NativeSignService` / `/security/sign/miniapp/key` 路由与 `SIGN_MINIAPP*` 契约常量已删除（请求该路径为 **40400 NOT_FOUND**）；miniapp 的旧 `signKey` 类型字段、旧存储清理槽 `WALNUT_MINI_SIGN_KEY`、`wechat-sign.ts` 兼容模块与 `MiniAppSignChannelUnavailableError` 均已删除；旧拦截器回滚开关不适用于 miniapp（唯一管线是 `@walnut/request`）。真实 DevTools：最终 `b6c56772` **run-4 8/8、v2 10/10**；**ticket run-7 PASS**（改密 40119→verify TOTP→ticket→重放成功；40119=4、v2 16 signed、审计 challenge_issued→ticket_issued→ticket_consumed）；`8e887ca5` / `73941b00` 亦 8/8；录屏见 [Round7 流程媒体](../docs/src/zh-CN/content/monorepo/round7-flow-media.md)。详见 [Round7 实现摘要](../docs/src/zh-CN/content/monorepo/round7-signing-hardening.md)。

- **组合根**：`business/layer.ts` → `createMiniAppBusinessLayer(getAxiosInstance)` 创建 runtime + 三拦截器；
  请求侧 `runtime.prepare`（env headers → auth → 设备 RSA 握手 / `aesKey` 材料 → 浏览器式 signer → sent 会话 state），响应侧
  `runtime.interpret`（码策略 / 预算 / 单飞 endSession / 陈旧守卫 / 错误归一）→ 重放或抛错；传输错误走
  `runtime.handleTransportError`（cancel 原样透传）。
- **端侧 ports**：`request.ts` 的 env（client-type / 语言 / deviceId / Cap token / RT 白名单头）与 signer
  （共享 `@walnut/sign-sdk` 的 `buildMiniAppSignHeaders`，最小三头）；`session.ts` 的 refresh 单飞 + AT 未变
  才覆盖 + 握手单飞 / 40112 失效 `aesKey` 重握手；`effects.ts` 的 CAP 求解（沿用 `ensureFreshCapToken` 并发语义）与
  `onSessionExpired` reLaunch；`overrides.ts` 的码/端点覆盖；`routes.ts` 的 CAP bypass / sign-free / RT 白名单。
- **错误**：`MiniAppHttpError` 继承 `BusinessRequestError`（保留 `code / message / name`，并带
  `kind / meta / sessionEnded`），页面既有 `instanceof MiniAppHttpError` + code 映射不变；
  40122 作为 canonical 能力拒绝由请求层原样透传。
- **行为对齐**：40101/40120 刷新重放一次；Round6 起 40112 失效 `aesKey` + 重握手重放、40113 重握手重放（旧 signKey 语义已退役），耗尽清态；
  40111/40116/40117 CAP 求解重放（RAW CAP 端点绕过信封/码策略）；40109 / 40121 单飞撤 RT → 清态 → 回登录；
  40122 保留会话；40102（含 `revokeReason=rotate`）按 miniapp 旧行为清态；40100/40123/40124 终态清态；
  迟到响应受 `sentAccessToken` / version 陈旧守卫保护（不刷新 / 不重放 / 不清态 / 不提示）；未知新码不会登出。
- **旧 flag 兼容**：`__authRetried / __signRetried / __capRetried` 读入预算、重放时回写；`__rawResponse /
  __capRequest` 走 raw；旧 `_duplicateAuthRetried` / `_carryToken` 口径沿用 shared adapter。
- **无回滚开关**：唯一管线是 `@walnut/request` 业务层；旧 request/response 拦截器与 `USE_LEGACY_INTERCEPTORS` 已删除（Round7）。
- **未接点**：不改 `@walnut/http` 机制层字段 / cache / throttle（miniapp 未使用）；无 `./fetch` 适配器
  （mobile 另批）；不接管登录协议 / CAP 求解器 / WASM / 加密存储 / 页面文案 i18n。

## tabBar：page registry + custom-tab-bar（方案 C）

- `src/app-page-registry.ts` 是**构建期**页面 / tab 成员真源：`app.vue` 的 `defineAppJson`
  由它生成 `pages` 与 `tabBar.list`（必须相对导入 —— 宏求值阶段由 Node 执行 registry，
  `@/` 别名会 `UNRESOLVED_IMPORT`）。tab 成员必须 2–5 项，新增页面要同时改 registry 与
  `src/pages/**/index.vue`（registry 测试双向校验）。
- `tabBar.custom: true` 时底栏由 `src/custom-tab-bar/` 渲染（按目录约定被框架发现，自动产出
  4 件套）。菜单投影只能在这组固定成员内重排 / 改文案 / 图标 / 徽标 / 隐藏；每个 tab 页的
  `onShow` 调 `syncCustomTabBar()` 同步选中态。custom 模式下 `wx.setTabBarItem` 失效。
- 图标由 `pnpm --filter @walnut/miniapp generate:tabbar-icons` 生成到 `src/static/tabbar/`
  （81×81 PNG，普通 / 选中各一套），产物提交仓库、不要手改；重新生成后确认 `wv build`
  把它们发射到 `dist/static/tabbar/`。
- 降级路径：把 `CUSTOM_TAB_BAR` 改成 `false` 走原生 tabBar（`applyTabBarTexts` 用
  `wx.setTabBarItem` 覆盖文案 / 图标；原生接口不能重排 / 隐藏，成员仍由 registry 决定），
  同时同步改 `app-page-registry.test.ts` 的开关断言。

## 主包 2MB 门禁

`scripts/check-main-package-size.ts` 在 `build` / `bootstrap:weapp` 后置执行：

- 读 `dist/app.json` 的 `subPackages` / `subpackages`，把分包目录排除在主包之外；
- 开发期文件（`project.config.json` / `project.private.config.json` / sourcemap）不计入；
- 其余文件字节数求和，超过 **2 * 1024 * 1024** 退出 1，并列出最大的 10 个文件。

单独可跑：`pnpm --filter @walnut/miniapp check:size`。缺 `dist/app.json` 时直接失败，
避免「主包 0 KB 也算过」的假结论。

## 测试

```bash
pnpm --filter @walnut/miniapp test          # 纯逻辑单测（进 turbo test）
pnpm --filter @walnut/miniapp test:runtime  # headless 渲染（需一次完整编译）
pnpm --filter @walnut/miniapp test:weapp    # 编译 + 微信开发者工具 automator
```

- **`test`**：纯逻辑单测 —— 信封解包 / axios 实例接缝与 401 快照、`@walnut/request` 业务层适配
  （`src/http/business/__tests__/*`：码/端点策略、错误归一、40102-rotate、并发 refresh / 40109 单飞、
  传输错误、旧拦截器回滚路径）、token store 与 storage 边界、三层守卫、菜单投影、keep-alive、过渡名、
  fixture 形状；不启动真实请求、不加载微信全局。
- **`test:runtime`**：用 `weapp-vite/test` 的 `buildTestArtifact()` + `createTestProject()`
  编译并挂载 home / login / components / profile / navigation 五个 spec；网络由 `host.request`
  mock（返回 JSON 文本，见 `MIGRATION-DECISIONS.md` D21），**不需要 DevTools，也不依赖真实后端**。
  与 `test` 分开是因为它要跑一次完整编译。
- **`test:weapp`**：先 `build:weapp`（production 模式，`.env.production` 是占位域名，首页
  允许走错误态），再用 `@weapp-vite/miniprogram-automator` 启动开发者工具；登录链路用
  stub token 绕过占位域名。
- **真链路认证 e2e（显式开启）**：`MINIAPP_REAL_AUTH_E2E=1 pnpm --filter @walnut/miniapp exec vitest run --config vitest.e2e.config.ts test/auth-wasm.e2e.spec.ts`。
  需本地后端 `:3300`（`APP_PORT=3300 pnpm --filter @walnut/server dev`）与用本地基址构建的 dist
  （`VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3300/w/v1 pnpm --filter @walnut/miniapp build:weapp`）；
  覆盖能力探测、OTP 登录、CAP/OPAQUE 写入 / 改密 / 登录、持久化与 40120 刷新；默认不设该变量时整组 skip。
  前置与降级：
  - `dist/app.json` 存在；
  - 本机装了微信开发者工具，且「设置 → 安全设置」打开了 CLI / HTTP 调用；
  - 默认 `cliPath` 找不到时，用 `MINIAPP_DEVTOOLS_CLI` 指向 `cli.bat`；
  - 缺 dist 或缺 CLI 时整组**优雅 skip**（控制台写明缺什么），不会把「没装工具」判成失败。
    文本断言归 headless，e2e 只断言路由、组件挂载与页面 data 探针（D21）；不要在 e2e 里加回文本断言。

## 发版（发布 = 手动上传微信后台）

本端没有 `miniprogram-ci`、不产出任何 CI 发版资产；发布链路是开发者工具 + 微信公众平台：

1. 装好并登录开发者工具（见「本机环境准备」）。
2. 确认 `project.config.json` 的 `appid` 是目标小程序 AppID（当前已配置
   `wx9028775f9f42e6aa`；换主体 / 换小程序时修改）。
3. 上传前把 `setting.urlCheck` 改回 `true`，并在微信公众平台登记接口的 https 合法域名；
   同时把 `.env.production` 的占位域名换成同一域名。
4. 在开发者工具里打开 `apps/miniapp`，点 **预览** 扫码真机自测；确认后点 **上传**，
   填写版本号与备注。
5. 到微信公众平台「版本管理」：把上传的版本设为体验版做内测，或提交审核 → 审核通过后发布。

## 分发

- 内测：上传后在公众平台设为**体验版**，把体验成员加到成员列表。
- 正式：提交审核并发布，用户在微信里搜索 / 扫码进入小程序。
- 本端不产出可侧载的安装包；「分发」即微信平台内的体验版 / 正式版流转。

## 工具链覆盖

| 面   | 命令（本仓入口）                                                                      | 本端覆盖                                                                                                                |
| ---- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 格式 | `pnpm walnut format:check`（oxfmt，唯一真源）                                         | `src/**`、`scripts/**`、`test/**`、`*.config.ts`、README、MIGRATION 文档                                                |
| Lint | `pnpm --filter @walnut/miniapp lint`（ESLint；`@weapp-vite/eslint` 两段预设）         | `src/**`（含 `.vue` 模板）、`scripts/**`、`test/**`、`*.config.ts`                                                      |
| Lint | `pnpm walnut lint:oxlint`（根 `.oxlintrc.json`）                                      | 与 ESLint 同一 ignore 面；`.vue` 只跑 script 块，模板归 ESLint                                                          |
| 类型 | `pnpm --filter @walnut/miniapp types:check`（`wv prepare` + 两段 `vue-tsc --noEmit`） | 应用侧：`src/**/*.ts`、`src/**/*.vue`、`types/**/*.d.ts`、`.weapp-vite/**/*.d.ts`；Node 侧：配置 / 脚本 / 测试 / eslint |
| 构建 | `pnpm --filter @walnut/miniapp build`（`wv build` + 主包体积核对）                    | `dist/**`；体积门禁读 `dist/app.json`                                                                                   |
| 分析 | `pnpm --filter @walnut/miniapp check:analyze`（`wv analyze --budget-check`）          | 信息性判据；不进 CI                                                                                                     |

`tsconfig` 分治是**有意**的：

- `tsconfig.json` 的 `types` 只列 `miniprogram-api-typings` 与 `weapp-vite/client`，**不引入
  `@types/node`** —— `src/**` 里出现 `process` / `Buffer` 应当直接编译失败（platform-any 纯度纪律）。
- `tsconfig.node.json` 才给配置 / 脚本 / 测试 / `eslint.config.ts` 补 Node 全局。
- 不 adopt `.weapp-vite` 生成的 tsconfig solution：生成的 `tsconfig.app.json` 带 DOM lib、
  缺 `noUncheckedIndexedAccess`（S5 结论）；手写配置只 `include` 生成的 `.d.ts`。

有意排除 / 不适用：

- `dist/` 与 `.weapp-vite/`：构建 / 生成产物，全仓 ignore 面。
- `types/**/*.d.ts`：oxlint 与 ESLint 都不 lint 手写声明文件（ADR 0031），类型正确性由
  `types:check` 承接。
- 微信端 Java / Gradle：本端没有原生工程；小程序运行容器由微信开发者工具提供。

## 迁移状态

- 分支：`feat/weapp-vite-migration`；Batch 0–6 已全部提交。
- 大纲与批次判据：[`MIGRATION-PLAN.md`](./MIGRATION-PLAN.md)；逐条决策与实测约束：
  [`MIGRATION-DECISIONS.md`](./MIGRATION-DECISIONS.md)。
- 当前口径：**L0 / L1 均已验证**（见文首）；动态菜单已接真实 `GET /auth/permissions`
  （未登录 / 失败回落 registry 默认；fixture 仅留作投影形状测试），隐藏 tab / 菜单隐藏页
  由页面级访问守卫拦截；管理员 MFA / 扫码确认已落地（客户端 UI + 服务端 K7c 允许集）；
  40122 按能力拒绝保留会话 / 签名材料（对齐 mobile-app）；Round6：40100 三端 `business`、40118 锁定页、40119 step-up 指引页、notify 3s 去重。其余里程碑见
  [`miniapp-roadmap.md`](../docs/src/zh-CN/content/plans/miniapp-roadmap.md)。
- 不要重新引入 Taro 依赖或旧 Webpack5 构建链；共享包接入只走 `resolve.conditions` 的
  `source` 条件，不要再加 `compile.include` / webpack alias 两层 hack。
