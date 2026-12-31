# @walnut/api-types

## 0.4.6

## 0.4.5

## 0.4.4

## 0.4.3

### 新功能

- [`1510e2c`](https://github.com/walnut-admin/walnut-admin/commit/1510e2c3e7fb7a9b391515633e98a9f25568672d) by @Zhaocl1997 **api-types** OpenAPI 生成物按统一模型重导

## 0.4.2

## 0.4.1

### 修复

- [`66bba44`](https://github.com/walnut-admin/walnut-admin/commit/66bba440525eac9a53efeff98d1cfb16e3d05a71) by @Zhaocl1997 **contract** align policy-center mutation wire schema and add parity drift gate

## 0.4.0

### 新功能

- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`452f51b`](https://github.com/walnut-admin/walnut-admin/commit/452f51b5aa2e37cd82ac1d366dd08289379e4d90) by @Zhaocl1997 **security** make request and response signing v3-only

## 0.3.2

## 0.3.1

## 0.3.0

### 新功能

- [`f6216e7`](https://github.com/walnut-admin/walnut-admin/commit/f6216e72bea4d57b0765e20a972601f4f033bdc0) **api-types** regenerate schema after profile DTO narrowing
- [`3a3af38`](https://github.com/walnut-admin/walnut-admin/commit/3a3af38e3103584b3d490f7425c36e2cdf3b85ab) **server** manage WebAuthn credentials with session-scoped MFA proof
- [`5f83ad9`](https://github.com/walnut-admin/walnut-admin/commit/5f83ad97ff4bdb997b2f89adc4d57310b99d6d5c) **server** add client policy channels and unified auth capabilities
- [`70cebb8`](https://github.com/walnut-admin/walnut-admin/commit/70cebb816ef70afbcf0038def8fee896d4c288c1) **server** support neutral QR tickets with same-account confirmation
- [`fe9e4d6`](https://github.com/walnut-admin/walnut-admin/commit/fe9e4d6399df12c545a8e15cf7a788c64b950d6c) **server** unify OPAQUE login and hard cut legacy app passwords
- [`356ed89`](https://github.com/walnut-admin/walnut-admin/commit/356ed89a6df5a55e6c5c820d823475a657e9da9f) **server** unify per-session sessionExportKey across login methods and clients
- [`674037e`](https://github.com/walnut-admin/walnut-admin/commit/674037e53dd43f5ee579ad2a756333ba77d4fe26) **server** switch native signing to browser-only PoP channel
- [`435ba90`](https://github.com/walnut-admin/walnut-admin/commit/435ba90d40a98e4b885684602d75c4fab9ed68d0) **server** require old-key proof for sign rotation and add secure reset (R2-B)
- [`8a04d70`](https://github.com/walnut-admin/walnut-admin/commit/8a04d70cf94779c32c73911f78888aae7e09fedd) **server** one-time sensitive step-up tickets replace device grant

### 修复

- [`2400137`](https://github.com/walnut-admin/walnut-admin/commit/2400137df2dc555c4cb055b5ceff164673cebf69) **server** require proof of possession for signing key registration

### 重构

- [`e8e8d3a`](https://github.com/walnut-admin/walnut-admin/commit/e8e8d3a3edacd8d64d51d4b6921b5441d4da0676) **contract** remove deprecated app-password login channel
- [`82c4c38`](https://github.com/walnut-admin/walnut-admin/commit/82c4c38f6d98fe7fc10e1fbf097e09d691b69d65) **auth** name per-session key sessionDataKey
- [`48e50c4`](https://github.com/walnut-admin/walnut-admin/commit/48e50c474e462984d244282e3aa51b603da7d76d) **server** source exportKey client-side and stop server-issued sessionDataKey
- [`ee8ceb6`](https://github.com/walnut-admin/walnut-admin/commit/ee8ceb6280c4144a8d6662323cc0788ea11c4c05) **server** retire native signKey service and legacy interceptors

## 0.2.8

## 0.2.7

### 新功能

- [`2c7c649`](https://github.com/walnut-admin/walnut-admin/commit/2c7c649c79cca470e3f2deaf9a8004d1f9f80447) by @Zhaocl1997 **contract** AT 增加 av，新增 40120 AUTHZ_VERSION_STALE
- [`d38cb5e`](https://github.com/walnut-admin/walnut-admin/commit/d38cb5e49c05aa6f1149d75bdb809ef79f1fe226) by @Zhaocl1997 **server** P1 多端认证内核（clientType/policy/RT 通道/会话管理）
- [`69fc6c8`](https://github.com/walnut-admin/walnut-admin/commit/69fc6c8922a8bd2772b360699369ca636c045991) by @Zhaocl1997 **server** 认证内核收口（P1-9 再认证/P1-10 Google/MFA 入口/WS 撤销）
- [`5672cfa`](https://github.com/walnut-admin/walnut-admin/commit/5672cfa84895e03dbb6bd13777d044d0455b094d) by @Zhaocl1997 **contract** 多端契约、错误码与缓存键收口
- [`d18089b`](https://github.com/walnut-admin/walnut-admin/commit/d18089b13fb9758dd6d26f54b6c34cf520c928fd) by @Zhaocl1997 **contract** 40137 与 app capabilities
- [`5abe05f`](https://github.com/walnut-admin/walnut-admin/commit/5abe05f76a333b7f895e16e4494e1ca565c38f4f) by @Zhaocl1997 **server** Q1 QR 登录端点
- [`5d0ec67`](https://github.com/walnut-admin/walnut-admin/commit/5d0ec67121dabc641b7171d12ad5eb595bb25065) by @Zhaocl1997 **server** B4 app 密码与 reauth OTP
- [`f87644c`](https://github.com/walnut-admin/walnut-admin/commit/f87644c06cca9ad4c095403dbdc8cf040b9eeb46) by @Zhaocl1997 **server** D1 设备密钥端点

### 修复

- [`4e6e6ea`](https://github.com/walnut-admin/walnut-admin/commit/4e6e6ead8cdc21a08f4be91b5fdfb5a79127c78c) by @Zhaocl1997 **server** OAuth 结果页静态化并移除 hbs 视图引擎（GHSA-7f5c 欠账清零）
- [`95c28e0`](https://github.com/walnut-admin/walnut-admin/commit/95c28e0f8646c2610d22d618bad1efa90df1e995) by @Zhaocl1997 **desktop** 移除 summary 账号暴露
- [`3efc8c8`](https://github.com/walnut-admin/walnut-admin/commit/3efc8c822ee35bf49a23878d775e329423a47346) by @Zhaocl1997 **contract** 响应码枚举声明为可扩展

## 0.2.6

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`c7dcdaf`](https://github.com/walnut-admin/walnut-admin/commit/c7dcdaf1843e39598e1a94129646186787f3a076) by @Zhaocl1997 **contract** list 入参换显式 filters wire，排序补主键兜底
- [`75a308f`](https://github.com/walnut-admin/walnut-admin/commit/75a308f65d0d2861b919921abbd64f9f52491777) by @Zhaocl1997 **tooling** seed 真源重建为 PG 行形态，退役 938 行映射层（D5）
- [`e90cb37`](https://github.com/walnut-admin/walnut-admin/commit/e90cb37f27d2716719f5e4c53d5a17feb60ae09d) by @Zhaocl1997 **server** B5 收尾——设备 id 形态约束、心跳归属修正、90 天留存、deviceName 摘除
- [`a7ba96f`](https://github.com/walnut-admin/walnut-admin/commit/a7ba96f4213afca07d6fa0fa61091ef76ab41038) by @Zhaocl1997 **server** 锁屏密码计次退避与登录口令兜底 verify 端点
- [`9102103`](https://github.com/walnut-admin/walnut-admin/commit/91021031c14c3cd85f201fa25ff7df0fbaaed5ad) by @Zhaocl1997 **tooling** 契约收口 C1——api-types 请求 DTO 语义别名
- [`b0b9bd6`](https://github.com/walnut-admin/walnut-admin/commit/b0b9bd664bfe86e68ac6fea0e4469db8ded506b8) by @Zhaocl1997 **server** 契约收口 C2——响应面 DTO 拆分与 logger/cache 补稳定 id
- [`d27904e`](https://github.com/walnut-admin/walnut-admin/commit/d27904e554131c491c121a0a865aae0c80b55ac2) by @Zhaocl1997 **server** field 装饰器约束同步进 OpenAPI + DTO 消费 C6 常量
- [`1832351`](https://github.com/walnut-admin/walnut-admin/commit/18323514d91f011d8dd8850f4fe27e44b624d4e1) by @Zhaocl1997 **server** Lang CRUD 收口 contract Locale 值集 + sys_lang CHECK（C10-2）
- [`8736a2d`](https://github.com/walnut-admin/walnut-admin/commit/8736a2da9c1f86b4faa58e010d25d5db25ad4056) by @Zhaocl1997 **api-types** 导出 paths 推导工具（ApiPath / EndpointQuery / EndpointData / ApiPathPrefix）

### 修复

- [`4436d82`](https://github.com/walnut-admin/walnut-admin/commit/4436d825cda73d7749898f43cd1fad155da4b8fb) by @Zhaocl1997 **tooling** 两个全仓扫描用例显式放宽超时，避免大树上假红
- [`8b8405a`](https://github.com/walnut-admin/walnut-admin/commit/8b8405acf92800ac1e8a59667db21d46b65be179) by @Zhaocl1997 **server** 批次 5 的联动收尾（@Global 撤销 / locale groupKey / 集成夹具）
- [`d70d8d0`](https://github.com/walnut-admin/walnut-admin/commit/d70d8d045723a63ad2ac21ad839ac7ff32f1dd55) by @Zhaocl1997 **contract** priority 在 OpenAPI 里诚实化、字典布尔值筛选可用、knip 判据与文档收口
- [`ed69cb9`](https://github.com/walnut-admin/walnut-admin/commit/ed69cb959b03185ddc18eda543875dbf65537bbc) by @Zhaocl1997 **contract** 生成时关闭 defaultNonNullable，478 个属性从必填回到可选
- [`c5b8ecc`](https://github.com/walnut-admin/walnut-admin/commit/c5b8ecc590c151f4c5335fd6aeb726f2acc58898) by @Zhaocl1997 **server** 列表分页壳/list 行子集/nickName nullable 的 swagger 标注与生成物同步
- [`f774b85`](https://github.com/walnut-admin/walnut-admin/commit/f774b8567c98e7162006b7559f2fbcc76f4d5e0b) by @Zhaocl1997 **server** role/device/locale 等 list 端点的行 schema 与必填性存量收尾
- [`79d1ffe`](https://github.com/walnut-admin/walnut-admin/commit/79d1ffec5d5380e788846450c8c61a30680c2667) by @Zhaocl1997 **server** update DTO 推广 preserveAbsent 真 PATCH 语义
- [`aa4f5c1`](https://github.com/walnut-admin/walnut-admin/commit/aa4f5c1be4d10b5d63e6ae19b398607093bf66a6) by @Zhaocl1997 **server** 契约收口 C0——BasicMode scope、错误码缺口与死物清理
- [`3332d11`](https://github.com/walnut-admin/walnut-admin/commit/3332d11f1a135891cfaf1c315329b5af6b830bf8) by @Zhaocl1997 **server** locale 响应 schema 按 wire 事实拆分（review P2-1）

### 重构

- [`23544c6`](https://github.com/walnut-admin/walnut-admin/commit/23544c66bed2d25cbe48ed5835fd7959f051d61e) by @Zhaocl1997 **tooling** 契约收口 C2——api-types 别名层删除 id/groupKey 垫层
- [`847047e`](https://github.com/walnut-admin/walnut-admin/commit/847047ebf6ee572ee5414840201e57a0db36f640) by @Zhaocl1997 **tooling** C2 别名层注释订正——dept / user 别名的真源指向响应面 DTO
- [`12d3d01`](https://github.com/walnut-admin/walnut-admin/commit/12d3d0138a8c05697b50ea371f0e454baa3e53b7) by @Zhaocl1997 **tooling** SystemLocale 别名改指 locale list 行 schema
- [`bccf2b6`](https://github.com/walnut-admin/walnut-admin/commit/bccf2b6f3674a3581363463877e0359886430903) by @Zhaocl1997 **tooling** api-types 身份 type/purpose 改显式派生（C5）

### 基建（CI / 构建 / 部署）

- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`6086088`](https://github.com/walnut-admin/walnut-admin/commit/60860886f37d45c7997e076de794973eaa162319) by @Zhaocl1997 **pnpm** tsrs 影子接线（types:check:tsrs report-only），server tsBuildInfo 分离
- [`6e0e68d`](https://github.com/walnut-admin/walnut-admin/commit/6e0e68db007611fdc41a46f6be2687d884bc2857) by @Zhaocl1997 **pnpm** tsrs 整批转正——types:check 主脚本切换，影子面退役
- [`ca080bf`](https://github.com/walnut-admin/walnut-admin/commit/ca080bf06d76f5045711d84a3f20fd82f914d054) by @Zhaocl1997 **tooling** review 收口——规则选项对齐/排序所有权窄版/ignore 语义/check 入口
