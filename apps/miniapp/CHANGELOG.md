# @walnut/miniapp

## 0.2.7

### 新功能

- [`85f91f3`](https://github.com/walnut-admin/walnut-admin/commit/85f91f34a2859e3771be1774dcf9575a0328a04d) by @Zhaocl1997 **miniapp** 声明 weapp-vite/wevu/Wot UI/Tailwind 依赖（Taro 暂留）
- [`cd94ec4`](https://github.com/walnut-admin/walnut-admin/commit/cd94ec47d4174a508b0cad4aff05fb035aa35619) by @Zhaocl1997 **miniapp** weapp-vite 构建配置与类型/Lint/Knip 骨架
- [`2646be5`](https://github.com/walnut-admin/walnut-admin/commit/2646be52ef3defb81674ddb863d7599d25350bb6) by @Zhaocl1997 **miniapp** wevu 应用壳与 tabBar 三页，移除 Taro 壳与旧页面
- [`cb85bac`](https://github.com/walnut-admin/walnut-admin/commit/cb85bac6130da0ff557fe5d2cdb5c0022a39c9ee) by @Zhaocl1997 **miniapp** 接入构建期 env 与 appPrelude webRuntime
- [`e239d23`](https://github.com/walnut-admin/walnut-admin/commit/e239d233bdf462e9a1fdefe6a6ca35002b61839d) by @Zhaocl1997 **miniapp** axios 请求层与首页真实接口接入（纯逻辑接缝 + 传输适配）
- [`e4bda41`](https://github.com/walnut-admin/walnut-admin/commit/e4bda41baf4b005ff214023a53b9a3382125a804) by @Zhaocl1997 **miniapp** 接入 Wot UI 组件库与 Tailwind 4（rem2rpx）
- [`e1b5390`](https://github.com/walnut-admin/walnut-admin/commit/e1b539080fba3d38553ef73075b757e03e67c2de) by @Zhaocl1997 **miniapp** tabBar 三页成型（首页请求卡片/组件演示/契约与构建信息）
- [`e62f6fe`](https://github.com/walnut-admin/walnut-admin/commit/e62f6fe97d86c98d0059266fae9791fbe9ab6640) by @Zhaocl1997 **miniapp** L1 联调打通（appid、DevTools UA 豁免、WeChat 白名单、e2e 超时适配）
- [`0a14008`](https://github.com/walnut-admin/walnut-admin/commit/0a14008ce422f2af25ad13f913864b17233d6c0b) by @Zhaocl1997 **miniapp** 登录/守卫/i18n/主题与导航接缝落地
- [`504fc3d`](https://github.com/walnut-admin/walnut-admin/commit/504fc3d13d8252e77adb048614fc11573c1ea4dc) by @Zhaocl1997 **miniapp** 页面动画/骨架屏/keep-alive 与动态菜单投影接入
- [`95e19e0`](https://github.com/walnut-admin/walnut-admin/commit/95e19e0e858fc4404431876d4d581273dee2e8a9) by @Zhaocl1997 **miniapp** 微信 openid 登录与 40109 自愈
- [`91bf73e`](https://github.com/walnut-admin/walnut-admin/commit/91bf73e53763572ddb1688c4028c708417a421cb) by @Zhaocl1997 **miniapp** OTP 登录页与 capabilities
- [`5d0ec67`](https://github.com/walnut-admin/walnut-admin/commit/5d0ec67121dabc641b7171d12ad5eb595bb25065) by @Zhaocl1997 **server** B4 app 密码与 reauth OTP
- [`4ac05f1`](https://github.com/walnut-admin/walnut-admin/commit/4ac05f13124da547281b7a0b489118bb368bcbe6) by @Zhaocl1997 **miniapp** MFA 与扫码确认 UI

### 修复

- [`ac3d817`](https://github.com/walnut-admin/walnut-admin/commit/ac3d817d149cbfcfb685eb642473d541ca73e83c) by @Zhaocl1997 **miniapp** 替换 miniprogram-automator 为 @weapp-vite 实现，移除 jimp 远古链
- [`807426d`](https://github.com/walnut-admin/walnut-admin/commit/807426d845dc056fbd1aaf872efa9f3c650d06f3) by @Zhaocl1997 **miniapp** 复审修复 keep-alive 跨账号泄漏与投影/校验缺口
- [`e1f3741`](https://github.com/walnut-admin/walnut-admin/commit/e1f37414d559ae78dc878144d53a44ccf9527538) by @Zhaocl1997 **miniapp** 移除管理端登录误导提示
- [`abb0883`](https://github.com/walnut-admin/walnut-admin/commit/abb0883170a4394207e4e22a3731fdd8e385c254) by @Zhaocl1997 **miniapp** 引导未绑定 MFA 的管理员

### 重构

- [`6280b0a`](https://github.com/walnut-admin/walnut-admin/commit/6280b0a9e8054050beba2bdf8c5ddca7f44a2173) by @Zhaocl1997 **miniapp** 请求层复用 @walnut/http（axios 实例 + 信封拦截器）

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`cefe54f`](https://github.com/walnut-admin/walnut-admin/commit/cefe54f34425a5dc6c399a1bf232ddb4905f6e1f) by @Zhaocl1997 **miniapp** 建微信小程序骨架（Taro Vue3，共享层 compile.include 打通）
