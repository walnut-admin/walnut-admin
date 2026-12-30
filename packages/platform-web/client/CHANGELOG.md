# @walnut/client

## 0.4.3

### 修复

- [`fc88b5f`](https://github.com/walnut-admin/walnut-admin/commit/fc88b5fb2a5ca3c6c02fcee1fecc1ff964d5c20e) by @Zhaocl1997 **tooling** 修复 Cloudflare Oxlint 采纳规则命中的跨包源码

## 0.4.0

### 新功能

- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`f73cfe6`](https://github.com/walnut-admin/walnut-admin/commit/f73cfe678d500f2f4288027e3ba10db3726714d6) by @Zhaocl1997 **server** remove signing legacy, integrate device SDK and add docs norms

### 修复

- [`fef4462`](https://github.com/walnut-admin/walnut-admin/commit/fef446268b4aff59ef38c4fb9f252c171c92fd39) by @Zhaocl1997 **scripts** satisfy new oxlint correctness rules

### 重构

- [`fcae7cf`](https://github.com/walnut-admin/walnut-admin/commit/fcae7cfc65d196141cb7e5a339ab68f8136b71d6) by @Zhaocl1997 **utils** drop v1 raw builder and move terminal auth copy

## 0.3.0

### 新功能

- [`e08a1a6`](https://github.com/walnut-admin/walnut-admin/commit/e08a1a6a8e0778663e7745ace8e854bb1c9cac99) **client** add shared OPAQUE and password strength primitives
- [`1f7a6f3`](https://github.com/walnut-admin/walnut-admin/commit/1f7a6f3ac78f313d2b006f135051281a58e89190) **crypto-sdk** add stateless crypto SDK and wire admin crypto
- [`c163105`](https://github.com/walnut-admin/walnut-admin/commit/c163105aa9825a7009ef0e72865afa7ec9278118) **storage-sdk** add encrypted storage SDK and Web vault migration
- [`b446998`](https://github.com/walnut-admin/walnut-admin/commit/b4469989bd5b8f9d50a699032c794ea0b63659b2) **admin** add non-extractable Web device RSA keypair path
- [`a10e113`](https://github.com/walnut-admin/walnut-admin/commit/a10e113b4562963c4ab7073295004b5867976fd7) **client** retire old vault keys after rotation and add rotate/close helpers

### 修复

- [`babbf72`](https://github.com/walnut-admin/walnut-admin/commit/babbf7229559ab2fcc19962c7a1cb96ec8ab65d5) **client** serialize vault key initialization
- [`43f51f6`](https://github.com/walnut-admin/walnut-admin/commit/43f51f67f831692d3044da02464471010a72d6d3) **admin** keep session on client-not-allowed capability denial
- [`837c953`](https://github.com/walnut-admin/walnut-admin/commit/837c953dea94340d716b7499be9c781e59497455) **client** isolate corrupt encrypted storage reads
- [`479026e`](https://github.com/walnut-admin/walnut-admin/commit/479026ec125397e79070ece33e48c2e39a49c634) **admin** drop legacy device RSA migration and document four-end coverage

### 重构

- [`af240b4`](https://github.com/walnut-admin/walnut-admin/commit/af240b4d1f4d4157ff0ffb91c7f1bae4988ecb6c) **storage-sdk** 移出 Web adapter 与旧主密钥迁移到 client
- [`ee8ceb6`](https://github.com/walnut-admin/walnut-admin/commit/ee8ceb6280c4144a8d6662323cc0788ea11c4c05) **server** retire native signKey service and legacy interceptors

## 0.2.7

### 新功能

- [`c8e3d33`](https://github.com/walnut-admin/walnut-admin/commit/c8e3d33589798109c8cc806fe0c22f3c65cea21d) by @Zhaocl1997 **client** 新增 sessionStorage 持久化适配

### 修复

- [`01d921f`](https://github.com/walnut-admin/walnut-admin/commit/01d921f99bfd4d11e9b9a304668843b73fd87fad) by @Zhaocl1997 **client** 终态 auth 错误码统一登出
- [`f7de88a`](https://github.com/walnut-admin/walnut-admin/commit/f7de88ad1979bee9d1c8311340b140a667eeec44) by @Zhaocl1997 **client** 新增 40121/40122 服务端撤销判定

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`5b05134`](https://github.com/walnut-admin/walnut-admin/commit/5b051346a1b0cd3d5eeba8469be1ee0b42e7bd9c) by @Zhaocl1997 **utils** U3——server 消费 @walnut/utils，签名原文与路径序列化真上收
- [`c7dcdaf`](https://github.com/walnut-admin/walnut-admin/commit/c7dcdaf1843e39598e1a94129646186787f3a076) by @Zhaocl1997 **contract** list 入参换显式 filters wire，排序补主键兜底
- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）
- [`6f57279`](https://github.com/walnut-admin/walnut-admin/commit/6f572799bf278b9d316399126677ebce084caffd) by @Zhaocl1997 **client** 迁入暗色模式控制器与 OAuth 弹窗打开函数
- [`6681c65`](https://github.com/walnut-admin/walnut-admin/commit/6681c6592ff7650e000c6a02f07403319aa00a60) by @Zhaocl1997 **client** BaseAPI 解绑宿主 axios 实例并下沉平台包
- [`9428fab`](https://github.com/walnut-admin/walnut-admin/commit/9428fab08f612c81829af8290fa339513e041483) by @Zhaocl1997 **client** 补 path 路由工具与 BaseAPI 单测
- [`d5dc2fb`](https://github.com/walnut-admin/walnut-admin/commit/d5dc2fb7d841c0d64639f1b21b7c6d3a36941fe8) by @Zhaocl1997 **client** 删除 mockListApi 死导出

### 修复

- [`ff5ffdf`](https://github.com/walnut-admin/walnut-admin/commit/ff5ffdfe45bbbc8e035e64a0085e2b5772c35e6f) by @Zhaocl1997 **admin** 表单组件注册表改静态映射并删除 @walnut/ui
- [`4436d82`](https://github.com/walnut-admin/walnut-admin/commit/4436d825cda73d7749898f43cd1fad155da4b8fb) by @Zhaocl1997 **tooling** 两个全仓扫描用例显式放宽超时，避免大树上假红
- [`b382a58`](https://github.com/walnut-admin/walnut-admin/commit/b382a5800886841f04e4654dad93decc98b28beb) by @Zhaocl1997 **admin** device initial 用 wire 真源 + satisfies，两处类型松动真修
- [`671ccd9`](https://github.com/walnut-admin/walnut-admin/commit/671ccd916f640c629b3bbfb69186f9cf10f3b404) by @Zhaocl1997 **client** crossOrigin 改小写 anonymous，跨域图转 base64 静默失败
- [`771d06d`](https://github.com/walnut-admin/walnut-admin/commit/771d06da5f375a73f0745753313ca50f5c44247b) by @Zhaocl1997 **pnpm** 依赖安全升版——24 条 catalog + Nest 线 + 6 override，清 72 条 audit 通告
- [`9093911`](https://github.com/walnut-admin/walnut-admin/commit/90939115baced15993c912aa74aa47e4989612d9) by @Zhaocl1997 **client** wbtoa/watob 弃用 escape/unescape 技巧改 TextEncoder/TextDecoder

### 重构

- [`9238dcc`](https://github.com/walnut-admin/walnut-admin/commit/9238dcc885b2cb06ab7aca675cbafe2aa8c95ca6) by @Zhaocl1997 **server** 测试目录重整——接口按模块、集成按领域、单测收进 __tests__/
- [`75f0703`](https://github.com/walnut-admin/walnut-admin/commit/75f0703e73f309ed79faa2b4513ff92f22aacd89) by @Zhaocl1997 **tooling** 全仓启用 noUncheckedIndexedAccess 并清零（三刀约 990 处）
- [`f185790`](https://github.com/walnut-admin/walnut-admin/commit/f1857904754491687b7e9ee606d4ce499a50fe17) by @Zhaocl1997 **client** 退役 createWalnutStore / useDraggableElement / useExpireTimer

### 基建（CI / 构建 / 部署）

- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`6086088`](https://github.com/walnut-admin/walnut-admin/commit/60860886f37d45c7997e076de794973eaa162319) by @Zhaocl1997 **pnpm** tsrs 影子接线（types:check:tsrs report-only），server tsBuildInfo 分离
- [`6e0e68d`](https://github.com/walnut-admin/walnut-admin/commit/6e0e68db007611fdc41a46f6be2687d884bc2857) by @Zhaocl1997 **pnpm** tsrs 整批转正——types:check 主脚本切换，影子面退役
- [`413f6ad`](https://github.com/walnut-admin/walnut-admin/commit/413f6ad995baa187304a190d3e1f85d1a29032bb) by @Zhaocl1997 **pnpm** knip 修绿（142→0）与依赖卫生，docs 接入 vue-tsc，迁移 Ledger 落盘
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）

## 0.1.0

### 新功能

- [`dec4619`](https://github.com/walnut-admin/walnut-admin/commit/dec4619e0da22d78f469fc97651fb390bbb4e92d) by @Zhaocl1997 Step 3.4 — add createWalnutStore() factory + Cookie to @walnut/client, admin Cookie re-exports
- [`ca07d53`](https://github.com/walnut-admin/walnut-admin/commit/ca07d532bb10416e41e200eed4a5922c36831134) by @Zhaocl1997 **tooling** 新增共享测试预设 @walnut/vitest-config（第 6 个 tooling 包，P3-14）
- [`ffb03cb`](https://github.com/walnut-admin/walnut-admin/commit/ffb03cb69f62e31cfdbd856d9e4c0faea488bdd4) by @Zhaocl1997 **tooling** 字数门禁 + 文档架构（F7/F8）+ prepush 长串改成门禁表与并行执行器
- [`f0f2636`](https://github.com/walnut-admin/walnut-admin/commit/f0f2636d86b7c7d1783bba4ab241bcbb316348de) by @Zhaocl1997 **tooling** 新增本地规则「注释里不许有 emoji」+ 全仓清理存量

### 修复

- [`d4089e3`](https://github.com/walnut-admin/walnut-admin/commit/d4089e3254de4b0379cd8446a467ae641cc74932) by @Zhaocl1997 **tooling** lint 的 --concurrency=auto 换成固定 4（12 worker 偶发 0xC0000005）
