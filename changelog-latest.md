## 0.2.7

### 新功能

- [`061a436`](https://github.com/walnut-admin/walnut-admin/commit/061a4368086bb4e5c770c1c7e0c79238310cc27b) by @Zhaocl1997 **tooling** reconcile 升级三向对账并生成 auto-triage 规则内容
- [`a29ee78`](https://github.com/walnut-admin/walnut-admin/commit/a29ee7826e24f666fd7ef3f79d3c13e3bb52d8db) by @Zhaocl1997 **tooling** dedupe 卫生门禁进 prepush/CI/发版电池
- [`76645fd`](https://github.com/walnut-admin/walnut-admin/commit/76645fd9380f3f82e6621eb5fe093646ef6afcfc) by @Zhaocl1997 **tooling** 集成 osv-scanner 第二审计源（投影生成器 + CI weekly + SBOM）
- [`85f91f3`](https://github.com/walnut-admin/walnut-admin/commit/85f91f34a2859e3771be1774dcf9575a0328a04d) by @Zhaocl1997 **miniapp** 声明 weapp-vite/wevu/Wot UI/Tailwind 依赖（Taro 暂留）
- [`efa304d`](https://github.com/walnut-admin/walnut-admin/commit/efa304d59c8a0c75e2a8ca2e010bb1d3cb16fcde) by @Zhaocl1997 **tooling** docs-refs 登记迁移规划中的待落地路径
- [`cd94ec4`](https://github.com/walnut-admin/walnut-admin/commit/cd94ec47d4174a508b0cad4aff05fb035aa35619) by @Zhaocl1997 **miniapp** weapp-vite 构建配置与类型/Lint/Knip 骨架
- [`2646be5`](https://github.com/walnut-admin/walnut-admin/commit/2646be52ef3defb81674ddb863d7599d25350bb6) by @Zhaocl1997 **miniapp** wevu 应用壳与 tabBar 三页，移除 Taro 壳与旧页面
- [`cb85bac`](https://github.com/walnut-admin/walnut-admin/commit/cb85bac6130da0ff557fe5d2cdb5c0022a39c9ee) by @Zhaocl1997 **miniapp** 接入构建期 env 与 appPrelude webRuntime
- [`e239d23`](https://github.com/walnut-admin/walnut-admin/commit/e239d233bdf462e9a1fdefe6a6ca35002b61839d) by @Zhaocl1997 **miniapp** axios 请求层与首页真实接口接入（纯逻辑接缝 + 传输适配）
- [`e4bda41`](https://github.com/walnut-admin/walnut-admin/commit/e4bda41baf4b005ff214023a53b9a3382125a804) by @Zhaocl1997 **miniapp** 接入 Wot UI 组件库与 Tailwind 4（rem2rpx）
- [`e1b5390`](https://github.com/walnut-admin/walnut-admin/commit/e1b539080fba3d38553ef73075b757e03e67c2de) by @Zhaocl1997 **miniapp** tabBar 三页成型（首页请求卡片/组件演示/契约与构建信息）
- [`88778f3`](https://github.com/walnut-admin/walnut-admin/commit/88778f3981366921726172cb254aaedbeec3af14) by @Zhaocl1997 **http** 上收 platform-any 并新增 ADR 0041（miniapp/admin 跨端复用）
- [`e62f6fe`](https://github.com/walnut-admin/walnut-admin/commit/e62f6fe97d86c98d0059266fae9791fbe9ab6640) by @Zhaocl1997 **miniapp** L1 联调打通（appid、DevTools UA 豁免、WeChat 白名单、e2e 超时适配）
- [`e85d1bc`](https://github.com/walnut-admin/walnut-admin/commit/e85d1bc6bc9535c170760ca313c0eb0e924170e0) by @Zhaocl1997 **utils** 下沉响应信封/语言包/过渡名，mobile-app 与小程序共用
- [`0a14008`](https://github.com/walnut-admin/walnut-admin/commit/0a14008ce422f2af25ad13f913864b17233d6c0b) by @Zhaocl1997 **miniapp** 登录/守卫/i18n/主题与导航接缝落地
- [`504fc3d`](https://github.com/walnut-admin/walnut-admin/commit/504fc3d13d8252e77adb048614fc11573c1ea4dc) by @Zhaocl1997 **miniapp** 页面动画/骨架屏/keep-alive 与动态菜单投影接入
- [`2c7c649`](https://github.com/walnut-admin/walnut-admin/commit/2c7c649c79cca470e3f2deaf9a8004d1f9f80447) by @Zhaocl1997 **contract** AT 增加 av，新增 40120 AUTHZ_VERSION_STALE
- [`4481fcd`](https://github.com/walnut-admin/walnut-admin/commit/4481fcd36c9390769a4a680fadbb4a43bc6aeea5) by @Zhaocl1997 **server** P0 安全止血（MFA 证明链/authzVersion/覆盖门禁/RT 一致性/OTP）
- [`1c35f38`](https://github.com/walnut-admin/walnut-admin/commit/1c35f38e4eac831ca1b5ccc2830028b60a26ae45) by @Zhaocl1997 **admin** 40120 复用 40101 刷新路径
- [`d38cb5e`](https://github.com/walnut-admin/walnut-admin/commit/d38cb5e49c05aa6f1149d75bdb809ef79f1fe226) by @Zhaocl1997 **server** P1 多端认证内核（realm/clientType/policy/RT 通道/会话管理）
- [`cfdad16`](https://github.com/walnut-admin/walnut-admin/commit/cfdad16225f614d30ae72b3417a86f8e02077a80) by @Zhaocl1997 **server** P2 授权抽象与 P1-7 安全档位
- [`69fc6c8`](https://github.com/walnut-admin/walnut-admin/commit/69fc6c8922a8bd2772b360699369ca636c045991) by @Zhaocl1997 **server** 认证内核收口（P1-9 再认证/P1-10 Google/MFA 入口/WS 撤销）
- [`ed77f74`](https://github.com/walnut-admin/walnut-admin/commit/ed77f74d72a098d4f9f737cdc652f3d269edc2f9) by @Zhaocl1997 **admin** 忘记密码与改密再认证 UI
- [`a19d37a`](https://github.com/walnut-admin/walnut-admin/commit/a19d37a6e9bca42b4c42d28f9d936a8620ead8f7) by @Zhaocl1997 **server** visitor 只读语义 + MFA/visitor effective 口径
- [`ebace9c`](https://github.com/walnut-admin/walnut-admin/commit/ebace9c33d2d0ae0bd8ebd1a875eb6b8b0b9efc3) by @Zhaocl1997 **tooling** 注释规范 Lint 规则（禁临时信息/行数阈值）
- [`95e19e0`](https://github.com/walnut-admin/walnut-admin/commit/95e19e0e858fc4404431876d4d581273dee2e8a9) by @Zhaocl1997 **miniapp** 微信 openid 登录与 40109 自愈
- [`c8e3d33`](https://github.com/walnut-admin/walnut-admin/commit/c8e3d33589798109c8cc806fe0c22f3c65cea21d) by @Zhaocl1997 **client** 新增 sessionStorage 持久化适配
- [`5672cfa`](https://github.com/walnut-admin/walnut-admin/commit/5672cfa84895e03dbb6bd13777d044d0455b094d) by @Zhaocl1997 **contract** 多端契约、错误码与缓存键收口
- [`8eec30a`](https://github.com/walnut-admin/walnut-admin/commit/8eec30adf1eb28bb50431bbb9b4c6a820464eb65) by @Zhaocl1997 **server** admin-mobile 数据面与 auth schema 基线
- [`67ed725`](https://github.com/walnut-admin/walnut-admin/commit/67ed7257fcd698b2742405e19d22dac27334b4e6) by @Zhaocl1997 **server** Q0 login intent 状态机
- [`f20905f`](https://github.com/walnut-admin/walnut-admin/commit/f20905f26e09e3356c5b3ab448605452573b1432) by @Zhaocl1997 **server** Auth 内核 K0-K3
- [`4a983a3`](https://github.com/walnut-admin/walnut-admin/commit/4a983a31bbb8a87cb49a92170f2e3aa3c0528bbb) by @Zhaocl1997 **server** K3.5 元数据回填与覆盖门禁
- [`63f9361`](https://github.com/walnut-admin/walnut-admin/commit/63f936145d976a7ecbc33222a2378dda290f9c0f) by @Zhaocl1997 **server** K4 EnforceAll 与准入收口
- [`1cc7267`](https://github.com/walnut-admin/walnut-admin/commit/1cc72671a19877126f609cf0d5be76d550432895) by @Zhaocl1997 **desktop** 深链解析与冷启动排队
- [`d18089b`](https://github.com/walnut-admin/walnut-admin/commit/d18089b13fb9758dd6d26f54b6c34cf520c928fd) by @Zhaocl1997 **contract** 40137 与 app capabilities
- [`8236e74`](https://github.com/walnut-admin/walnut-admin/commit/8236e74d60f09e4129ecbb5147bd49693f0ee38d) by @Zhaocl1997 **server** B2 app realm OTP
- [`91bf73e`](https://github.com/walnut-admin/walnut-admin/commit/91bf73e53763572ddb1688c4028c708417a421cb) by @Zhaocl1997 **miniapp** OTP 登录页与 capabilities
- [`a509586`](https://github.com/walnut-admin/walnut-admin/commit/a509586c68f63fd36406780628ed2d332b3844c5) by @Zhaocl1997 **tooling** 登录标识审计与 canonical 迁移
- [`9046ff1`](https://github.com/walnut-admin/walnut-admin/commit/9046ff1ce145132a8a01ba53cda20c4be03f946e) by @Zhaocl1997 **contract** 桌面快捷登录契约与 ADR 0042
- [`2e55108`](https://github.com/walnut-admin/walnut-admin/commit/2e5510896e0b5ecee59383f35bb1b8b47de69228) by @Zhaocl1997 **desktop** loopback 固定端口本地通道
- [`b1bae73`](https://github.com/walnut-admin/walnut-admin/commit/b1bae7348ae3a94e25914ae0f2bdb57b93937338) by @Zhaocl1997 **server** 设备密钥原语与 auth_device_key
- [`5abe05f`](https://github.com/walnut-admin/walnut-admin/commit/5abe05f76a333b7f895e16e4494e1ca565c38f4f) by @Zhaocl1997 **server** Q1 QR 登录端点
- [`5fdb3f5`](https://github.com/walnut-admin/walnut-admin/commit/5fdb3f59c53a456053cd6e483f56e7cd2af0516e) by @Zhaocl1997 **server** M0b admin-mobile 登录入口
- [`4d6b08a`](https://github.com/walnut-admin/walnut-admin/commit/4d6b08a748a27a00bb148c670a508c30a29b8405) by @Zhaocl1997 **admin** 扫码登录 UI 与确认页
- [`f2fbf18`](https://github.com/walnut-admin/walnut-admin/commit/f2fbf1887506291f8779887d16dc90def785545c) by @Zhaocl1997 **mobile-app** 移动壳登录地基
- [`5d0ec67`](https://github.com/walnut-admin/walnut-admin/commit/5d0ec67121dabc641b7171d12ad5eb595bb25065) by @Zhaocl1997 **server** B4 app 密码与 reauth OTP
- [`50d3814`](https://github.com/walnut-admin/walnut-admin/commit/50d38144a4bb52ae83875061bea17e591c7fd4fb) by @Zhaocl1997 **utils** admin-mobile 原生签名 UA
- [`b595763`](https://github.com/walnut-admin/walnut-admin/commit/b5957634e53f1835f740f26a91a0edabd29527d2) by @Zhaocl1997 **server** D0 device intent 端点
- [`ac31579`](https://github.com/walnut-admin/walnut-admin/commit/ac31579cfb9bc89c99df95b19e49adb2bc35d04d) by @Zhaocl1997 **mobile-app** 扫码确认与相机权限
- [`f87644c`](https://github.com/walnut-admin/walnut-admin/commit/f87644c06cca9ad4c095403dbdc8cf040b9eeb46) by @Zhaocl1997 **server** D1 设备密钥端点
- [`51e515d`](https://github.com/walnut-admin/walnut-admin/commit/51e515dcf2c7f4dcad4e27d9ab667e03fdd43001) by @Zhaocl1997 **server** mobile-app 原生签名通道
- [`4bd5d4e`](https://github.com/walnut-admin/walnut-admin/commit/4bd5d4e212790baf4d8de1ccc7da5b9ff3dd0325) by @Zhaocl1997 **desktop** 原生确认与设备签名
- [`73e6c96`](https://github.com/walnut-admin/walnut-admin/commit/73e6c96fe9860fd7e2a7f25003c36495cab535b2) by @Zhaocl1997 **server** Q3 QR 审计限流与 40109
- [`7d52b85`](https://github.com/walnut-admin/walnut-admin/commit/7d52b85306b9ac6bda0ad59e21241112b4672963) by @Zhaocl1997 **admin** 桌面深链一键登录
- [`995b061`](https://github.com/walnut-admin/walnut-admin/commit/995b061c4126a59e917c7adba458bc2e3c30600c) by @Zhaocl1997 **server** K5 全局授权与 default-deny
- [`0fa748f`](https://github.com/walnut-admin/walnut-admin/commit/0fa748fccf4890d29a09505e89c5a552549cfe03) by @Zhaocl1997 **server** R3-B2 清理任务与指标
- [`042d4a4`](https://github.com/walnut-admin/walnut-admin/commit/042d4a47b3f47809d8b332c06e087c7b31fb6388) by @Zhaocl1997 **server** R3-B1 跨实例事件总线
- [`a2ccb88`](https://github.com/walnut-admin/walnut-admin/commit/a2ccb88920d2d04aaa68fae68ba32840897e9f0d) by @Zhaocl1997 **tooling** auth:manifest 与源码 digest
- [`bfe41b6`](https://github.com/walnut-admin/walnut-admin/commit/bfe41b62657856c804db3a798486a0785164a69d) by @Zhaocl1997 **server** 准入清单 digest 启动闸
- [`b774ed6`](https://github.com/walnut-admin/walnut-admin/commit/b774ed6d697adb9e5321bcfcc148bb55ee565e0d) by @Zhaocl1997 **server** contract 纳入准入 digest
- [`a649f86`](https://github.com/walnut-admin/walnut-admin/commit/a649f865462a121ebe3090558fd77e3700bf6a15) by @Zhaocl1997 **server** K7a realm 归账号收口
- [`7eef522`](https://github.com/walnut-admin/walnut-admin/commit/7eef522d7c206815d128ca7b18d6ccb971b469df) by @Zhaocl1997 **mobile-app** Android Keystore 安全存储
- [`932d403`](https://github.com/walnut-admin/walnut-admin/commit/932d4033675f3f767aae14d50643e166317082d1) by @Zhaocl1997 **server** K7b 策略按 realm 与安全下限
- [`4ac05f1`](https://github.com/walnut-admin/walnut-admin/commit/4ac05f13124da547281b7a0b489118bb368bcbe6) by @Zhaocl1997 **miniapp** MFA 与扫码确认 UI
- [`e5a5569`](https://github.com/walnut-admin/walnut-admin/commit/e5a55695e4d13324d3a96a1567f45226635a1cc9) by @Zhaocl1997 **mobile-app** 单 APK 与 mobile-app 载体
- [`08e2f81`](https://github.com/walnut-admin/walnut-admin/commit/08e2f81b8893629dc8dd398f331981965ce2d88f) by @Zhaocl1997 **server** K7c admin native 与移除 admin-mobile
- [`a5a34c3`](https://github.com/walnut-admin/walnut-admin/commit/a5a34c3f8d42f906b460630478894f077cf3ed76) by @Zhaocl1997 **tooling** 禁止脚本调用 npx/npm
- [`23c396b`](https://github.com/walnut-admin/walnut-admin/commit/23c396b80c68bd3285481f017374255e6060c65f) by @Zhaocl1997 **tooling** reconcile 输出 EPSS 并校验登记 owner/review-by 元数据
- [`dd2bfd5`](https://github.com/walnut-admin/walnut-admin/commit/dd2bfd53a113e9243a4bab9af7bc77a188d7badb) by @Zhaocl1997 **tooling** 依赖安全例外登记迁至 dependency-exceptions.yaml（单一真源 + 投影/门禁改造）

### 修复

- [`cdf1cb3`](https://github.com/walnut-admin/walnut-admin/commit/cdf1cb39a12425c5935222bf5dbb56a0415c3358) by @Zhaocl1997 **pnpm** audit 登记键迁移 audit.ignore 并启用 ignorePrune
- [`b29efe3`](https://github.com/walnut-admin/walnut-admin/commit/b29efe350d93e7ace485b68857cfb78b19fb83df) by @Zhaocl1997 **pnpm** dedupe 合并 esbuild 重复副本（GHSA-g7r4 命中消失）
- [`ac3d817`](https://github.com/walnut-admin/walnut-admin/commit/ac3d817d149cbfcfb685eb642473d541ca73e83c) by @Zhaocl1997 **miniapp** 替换 miniprogram-automator 为 @weapp-vite 实现，移除 jimp 远古链
- [`4e6e6ea`](https://github.com/walnut-admin/walnut-admin/commit/4e6e6ead8cdc21a08f4be91b5fdfb5a79127c78c) by @Zhaocl1997 **server** OAuth 结果页静态化并移除 hbs 视图引擎（GHSA-7f5c 欠账清零）
- [`0c64572`](https://github.com/walnut-admin/walnut-admin/commit/0c64572ce69a7d42bb187c3b0addddb445e7a413) by @Zhaocl1997 **deploy** 只拉应用镜像，基础镜像不随每次部署重拉
- [`39e677d`](https://github.com/walnut-admin/walnut-admin/commit/39e677db909de4ca3993245cbc3b71d7cee93757) by @Zhaocl1997 **deploy** 每次部署强制重建 worker，重置历史 RestartCount
- [`5f76038`](https://github.com/walnut-admin/walnut-admin/commit/5f76038e3eb2eb3289e6b9fd90c4cbc400746333) by @Zhaocl1997 **deploy** 部署时强制重建全部应用容器
- [`ff6552d`](https://github.com/walnut-admin/walnut-admin/commit/ff6552dfe8bba6e5fce48c8da448a14557c32a8f) by @Zhaocl1997 **tooling** check-catalog-lockstep 支持 scoped override selector 判定
- [`807426d`](https://github.com/walnut-admin/walnut-admin/commit/807426d845dc056fbd1aaf872efa9f3c650d06f3) by @Zhaocl1997 **miniapp** 复审修复 keep-alive 跨账号泄漏与投影/校验缺口
- [`7a035fb`](https://github.com/walnut-admin/walnut-admin/commit/7a035fb388c129ea89a4a9f3b3c87cc8d59524ea) by @Zhaocl1997 **e2e** 授权变更后先刷新再拉权限（40120 语义）
- [`c77b822`](https://github.com/walnut-admin/walnut-admin/commit/c77b822331903fdc6bec423cbadd14b72a6c17a1) by @Zhaocl1997 **contract** clientType header 常量单一真源
- [`a485b22`](https://github.com/walnut-admin/walnut-admin/commit/a485b22693a3f198dc19f7b70f5032dfa3a78119) by @Zhaocl1997 **server** 第二轮复审修复（TOTP status/登录 av/RT 跨端/policy 地板/WS）
- [`01d921f`](https://github.com/walnut-admin/walnut-admin/commit/01d921f99bfd4d11e9b9a304668843b73fd87fad) by @Zhaocl1997 **client** 终态 auth 错误码统一登出
- [`caccffb`](https://github.com/walnut-admin/walnut-admin/commit/caccffbe57601e89f9f5f869dde460d79757cb82) by @Zhaocl1997 **server** 恢复 cache 默认前缀字面量，e2e 防漂移断言继续生效
- [`b03cee9`](https://github.com/walnut-admin/walnut-admin/commit/b03cee92c46f1c80ce3c9200fbc6bb21d48a4911) by @Zhaocl1997 **server** 升级窗口 Redis 租约候选排除 DB15
- [`5a826f8`](https://github.com/walnut-admin/walnut-admin/commit/5a826f8f4267c2b92962717130fc84fd37ad4c01) by @Zhaocl1997 **server** 第三轮核验（RT 跨端/绝对过期/OTP 前移/policy 地板）
- [`f7de88a`](https://github.com/walnut-admin/walnut-admin/commit/f7de88ad1979bee9d1c8311340b140a667eeec44) by @Zhaocl1997 **client** 新增 40121/40122 服务端撤销判定
- [`b349459`](https://github.com/walnut-admin/walnut-admin/commit/b349459170de9d1b7b24b5f9a60e867f03b3fda7) by @Zhaocl1997 **admin** 40121/40122 走服务端登出
- [`cf181c0`](https://github.com/walnut-admin/walnut-admin/commit/cf181c0ff5dd37931b8f76fc3dfadfac3dc4c694) by @Zhaocl1997 **server** 数据库去重迁移（policy.realm/无用索引/CHECK/RT claims）
- [`8312d50`](https://github.com/walnut-admin/walnut-admin/commit/8312d505020866f2a58f71570ed472fc8e6052d2) by @Zhaocl1997 **server** 复审修复（worker DI/AUTHZ-01 SWITCH/CAP 自报/口令 userId/Google/RT-01）
- [`1ad8510`](https://github.com/walnut-admin/walnut-admin/commit/1ad85108c6654f75132bff663b455a664d5131e8) by @Zhaocl1997 **server** 授予侧通配符支持冒号格式；浏览器 refreshToken 省略
- [`bce0a87`](https://github.com/walnut-admin/walnut-admin/commit/bce0a878e7c210f1fbb5ce556f8a9f31956cdc7c) by @Zhaocl1997 **server** AUTHZ-02 配置变更改清快照，不强制重登
- [`c790382`](https://github.com/walnut-admin/walnut-admin/commit/c790382cc35b24ece8cbeb060ee85d0b2b2607a1) by @Zhaocl1997 **server** 授权快照补算 effectiveRoleMode 并更新 visitor 矩阵断言
- [`aa9f8c6`](https://github.com/walnut-admin/walnut-admin/commit/aa9f8c6704c024049b320b8518daa345a6967609) by @Zhaocl1997 **server** 默认配置止血（defaultRole/OTP 注册/visitor 设备）
- [`9f82e6a`](https://github.com/walnut-admin/walnut-admin/commit/9f82e6aabc8a4167022318114d6eb9b92cf08c70) by @Zhaocl1997 **server** 高角色目标保护与权限缓存 after-commit 失效
- [`b530b45`](https://github.com/walnut-admin/walnut-admin/commit/b530b45ce6ba6b20d3c4e5872792b70739020658) by @Zhaocl1997 **server** 真实端 clientType/OAuth/device header/CSRF
- [`d2684ba`](https://github.com/walnut-admin/walnut-admin/commit/d2684ba4db78183219dec7093baca25b7c106856) by @Zhaocl1997 **admin** 恢复登录态与 MFA reauth/40109 自愈
- [`f9de7eb`](https://github.com/walnut-admin/walnut-admin/commit/f9de7ebabdff7bd891008a996f361231b95e3df4) by @Zhaocl1997 **desktop** 修正 loopback 反代与测试
- [`fdd5e82`](https://github.com/walnut-admin/walnut-admin/commit/fdd5e829d06b0032ca5fbc77283160ef8d09afce) by @Zhaocl1997 **server** 授权/数据权限/日志与 MFA 安全加固
- [`8632b6c`](https://github.com/walnut-admin/walnut-admin/commit/8632b6c95ee68ad714ae2f67640ad2669410f041) by @Zhaocl1997 **server** 非法 clientType 统一 40099
- [`b30fb53`](https://github.com/walnut-admin/walnut-admin/commit/b30fb53428235e8d26baff875871c6c8221eb537) by @Zhaocl1997 **server** D0 DeviceModule 装配
- [`e422a1b`](https://github.com/walnut-admin/walnut-admin/commit/e422a1be8a8fc922fc45ec0765405cbc9ec7b351) by @Zhaocl1997 **server** 补 app-password reauth 操作枚举
- [`8bb8682`](https://github.com/walnut-admin/walnut-admin/commit/8bb86829d5c04b82622389cd5ddb4ac27a2d6225) by @Zhaocl1997 **server** R3-B1 OAuth SSE 非持有者不消费
- [`f0483a1`](https://github.com/walnut-admin/walnut-admin/commit/f0483a173d0b81228d00025027ea61307271d909) by @Zhaocl1997 **server** 收紧设备摘要与 MFA 失败口径
- [`7a31463`](https://github.com/walnut-admin/walnut-admin/commit/7a31463fef834d2c0ea5e5560a5ecf2e36598efc) by @Zhaocl1997 **server** T2 集成回归与跨 realm 凭据边界
- [`7eaa0a1`](https://github.com/walnut-admin/walnut-admin/commit/7eaa0a154b4f82aaad108f5f369aa24e6368c291) by @Zhaocl1997 **server** admin-mobile 错误上报可达与 MFA 测试补强
- [`3ed374c`](https://github.com/walnut-admin/walnut-admin/commit/3ed374cdbbe3fc5e6502e49b45e5f92c0947dc2c) by @Zhaocl1997 **server** 收紧清单豁免与 digest 解析
- [`95c28e0`](https://github.com/walnut-admin/walnut-admin/commit/95c28e0f8646c2610d22d618bad1efa90df1e995) by @Zhaocl1997 **desktop** 移除 summary 账号暴露
- [`39b16a7`](https://github.com/walnut-admin/walnut-admin/commit/39b16a764838bcbde03410472ff737f681a5680f) by @Zhaocl1997 **server** K7a 载体白名单校验
- [`7837971`](https://github.com/walnut-admin/walnut-admin/commit/78379719e2a20f3458ec484fbb5fa6db67c7e929) by @Zhaocl1997 **server** K7c entry 双 realm policy
- [`e1f3741`](https://github.com/walnut-admin/walnut-admin/commit/e1f37414d559ae78dc878144d53a44ccf9527538) by @Zhaocl1997 **miniapp** 移除管理端登录误导提示
- [`54d0e86`](https://github.com/walnut-admin/walnut-admin/commit/54d0e86a366e719bc08db891a89f91e35d0548bf) by @Zhaocl1997 **server** admin native 首因子可签发 signKey
- [`abb0883`](https://github.com/walnut-admin/walnut-admin/commit/abb0883170a4394207e4e22a3731fdd8e385c254) by @Zhaocl1997 **miniapp** 引导未绑定 MFA 的管理员
- [`45cf4ad`](https://github.com/walnut-admin/walnut-admin/commit/45cf4adee52d1b57da25902415e6e693e7a02dcc) by @Zhaocl1997 **server** 双 realm CAP 预认证回退
- [`58af35f`](https://github.com/walnut-admin/walnut-admin/commit/58af35f9d3e3d2d703fb29cf884b4e06d5c396ce) by @Zhaocl1997 **server** 拒绝不可满足的 native 端策略
- [`271ad2e`](https://github.com/walnut-admin/walnut-admin/commit/271ad2e8198e015f61abd5cf63a770d9517d7ca8) by @Zhaocl1997 **server** 拒绝非法 clientType 的旧 AT
- [`47e760e`](https://github.com/walnut-admin/walnut-admin/commit/47e760e3ee92ad75b30e29a89eb969e52c18087b) by @Zhaocl1997 **docs** 固定 pagefind 索引命令
- [`3efc8c8`](https://github.com/walnut-admin/walnut-admin/commit/3efc8c822ee35bf49a23878d775e329423a47346) by @Zhaocl1997 **contract** 响应码枚举声明为可扩展
- [`99dc8b2`](https://github.com/walnut-admin/walnut-admin/commit/99dc8b249d4699fcd25294c00f670521d6d9c177) by @Zhaocl1997 **server** 脱敏设备确认 verifier
- [`622bf48`](https://github.com/walnut-admin/walnut-admin/commit/622bf48ab502c36234a9f932d8035b836fad0073) by @Zhaocl1997 **eslint-config** 放行 audit.ignore 登记元数据的 review-by 日期
- [`3b9b496`](https://github.com/walnut-admin/walnut-admin/commit/3b9b496841224568302ec2be91f7d6ef76c89146) by @Zhaocl1997 **pnpm** 统一 sharp 0.35.6 并钉 undici 6.29.2
- [`65ea525`](https://github.com/walnut-admin/walnut-admin/commit/65ea5254de1582a6f2e673835a48b501a74ca2ee) by @Zhaocl1997 **tooling** 补齐 Renovate 护栏（gradle-wrapper 与 node-version）
- [`db6eab3`](https://github.com/walnut-admin/walnut-admin/commit/db6eab37337c5ec8dbccdf2afafb68b05b7149ba) by @Zhaocl1997 **server** 迁移 prom-client 至 @prometheus-io/client（官方续作，清 deprecated）
- [`d83dbfa`](https://github.com/walnut-admin/walnut-admin/commit/d83dbfa8d170a78010b2064f26c5ed4e0da75292) by @Zhaocl1997 **tooling** 管道输出处理 EAGAIN 背压与部分写（修复 E2E 夜跑构建日志写入崩溃）
- [`4ed8e26`](https://github.com/walnut-admin/walnut-admin/commit/4ed8e26b87761ff3fe99568c04b20057013216f5) by @Zhaocl1997 **admin** 自托管 DM Mono 字体，移除构建期 Google Fonts 拉取（修复 E2E prepare 网络超时）
- [`cf9acc4`](https://github.com/walnut-admin/walnut-admin/commit/cf9acc48a0b5a3c7711746ef64aba5129ed56097) by @Zhaocl1997 **admin** 角色切换前断开本页 socket，避免自切换触发 FORCE_QUIT 登出
- [`cb5703d`](https://github.com/walnut-admin/walnut-admin/commit/cb5703d2cdfd99a3968b63477c2688f6ef93efee) by @Zhaocl1997 **docker** split backend image layers and bound registry pushes

### 重构

- [`6280b0a`](https://github.com/walnut-admin/walnut-admin/commit/6280b0a9e8054050beba2bdf8c5ddca7f44a2173) by @Zhaocl1997 **miniapp** 请求层复用 @walnut/http（axios 实例 + 信封拦截器）
- [`e3d8164`](https://github.com/walnut-admin/walnut-admin/commit/e3d8164f33dc6337dc7c6a9e21e63b719bb760a2) by @Zhaocl1997 **server** 类型加固 roleMode/realm/clientType
- [`a53ba7a`](https://github.com/walnut-admin/walnut-admin/commit/a53ba7a46913072197f0613ebab8d881f395a552) by @Zhaocl1997 **server** K6 删除旧开关与第二套判定

### 基建（CI / 构建 / 部署）

- [`5522e54`](https://github.com/walnut-admin/walnut-admin/commit/5522e547acc2e6f4a912a3b936049dce37b7a816) by @Zhaocl1997 **tooling** 引入 Renovate 配置（overrides 冻结 + 周期维护 + 漏洞 PR 插队）
- [`6e96822`](https://github.com/walnut-admin/walnut-admin/commit/6e96822d4f54e53977331d7287da0aee39cf1b5e) by @Zhaocl1997 **tooling** 清单过期门禁
- [`d25cd5a`](https://github.com/walnut-admin/walnut-admin/commit/d25cd5aa0856b931797a870c5ea9e681e3bd5c77) by @Zhaocl1997 **tooling** Renovate 护栏（typescript 冻结 / gradle 关闭 / node+postgres major 关闭 / actions major 分组）

---
由 `pnpm release` 生成（v0.2.7）。