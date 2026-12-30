# @walnut/utils

## 0.4.3

### 新功能

- [`cd472db`](https://github.com/walnut-admin/walnut-admin/commit/cd472db06508e2cdca90f0c83e70ea87d56d08a4) by @Zhaocl1997 **utils** 登录标识工具同步全局账号模型

## 0.4.0

### 新功能

- [`9d0257d`](https://github.com/walnut-admin/walnut-admin/commit/9d0257db1e5cc158af2649fdb69c9662c16ba983) by @Zhaocl1997 **sdk** split sign-sdk, move primitives to crypto-sdk, add device identity SDK core

### 重构

- [`fcae7cf`](https://github.com/walnut-admin/walnut-admin/commit/fcae7cfc65d196141cb7e5a339ab68f8136b71d6) by @Zhaocl1997 **utils** drop v1 raw builder and move terminal auth copy

## 0.3.0

### 新功能

- [`a36bbaa`](https://github.com/walnut-admin/walnut-admin/commit/a36bbaa2d76ba0d641514db01a941b7be282a7ca) **sign-sdk** fold native key id into X-Sign v1 envelope
- [`82e39a0`](https://github.com/walnut-admin/walnut-admin/commit/82e39a018b2ab4746ec24a3ee16131bee97198c0) **sign-sdk** add sign v2 protocol across four ends and guard
- [`1f06018`](https://github.com/walnut-admin/walnut-admin/commit/1f06018bbbb3ac33634454bf6a580f1d69faf147) **sign-sdk** add sign v2 protocol across four ends and guard

## 0.2.7

### 新功能

- [`e85d1bc`](https://github.com/walnut-admin/walnut-admin/commit/e85d1bc6bc9535c170760ca313c0eb0e924170e0) by @Zhaocl1997 **utils** 下沉响应信封/语言包/过渡名，mobile-app 与小程序共用
- [`f20905f`](https://github.com/walnut-admin/walnut-admin/commit/f20905f26e09e3356c5b3ab448605452573b1432) by @Zhaocl1997 **server** Auth 内核 K0-K3
- [`8236e74`](https://github.com/walnut-admin/walnut-admin/commit/8236e74d60f09e4129ecbb5147bd49693f0ee38d) by @Zhaocl1997 **server** B2 account OTP
- [`50d3814`](https://github.com/walnut-admin/walnut-admin/commit/50d38144a4bb52ae83875061bea17e591c7fd4fb) by @Zhaocl1997 **utils** admin-mobile 原生签名 UA
- [`08e2f81`](https://github.com/walnut-admin/walnut-admin/commit/08e2f81b8893629dc8dd398f331981965ce2d88f) by @Zhaocl1997 **server** K7c admin native 与移除 admin-mobile

### 修复

- [`807426d`](https://github.com/walnut-admin/walnut-admin/commit/807426d845dc056fbd1aaf872efa9f3c650d06f3) by @Zhaocl1997 **miniapp** 复审修复 keep-alive 跨账号泄漏与投影/校验缺口

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`5b05134`](https://github.com/walnut-admin/walnut-admin/commit/5b051346a1b0cd3d5eeba8469be1ee0b42e7bd9c) by @Zhaocl1997 **utils** U3——server 消费 @walnut/utils，签名原文与路径序列化真上收
- [`c7dcdaf`](https://github.com/walnut-admin/walnut-admin/commit/c7dcdaf1843e39598e1a94129646186787f3a076) by @Zhaocl1997 **contract** list 入参换显式 filters wire，排序补主键兜底
- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）
- [`a58072c`](https://github.com/walnut-admin/walnut-admin/commit/a58072c5e3ecdd546a5f2e509142f9635d64910c) by @Zhaocl1997 **server** ESM P0 预备——contract/utils 双格式 dist、170 处 import type、lodash 子路径
- [`22f3570`](https://github.com/walnut-admin/walnut-admin/commit/22f3570a4663b6be677f4b0e0cc86fea8818aaa2) by @Zhaocl1997 **utils** 收编 error-boundary / list-filters / nonce 三个平台无关纯函数

### 修复

- [`4436d82`](https://github.com/walnut-admin/walnut-admin/commit/4436d825cda73d7749898f43cd1fad155da4b8fb) by @Zhaocl1997 **tooling** 两个全仓扫描用例显式放宽超时，避免大树上假红
- [`0e2362b`](https://github.com/walnut-admin/walnut-admin/commit/0e2362bd6578fda66f6db59f2d9263aafff9c982) by @Zhaocl1997 **admin** 死枚举清理与 dts 注释收口；utils-core 补 drift 测试
- [`771d06d`](https://github.com/walnut-admin/walnut-admin/commit/771d06da5f375a73f0745753313ca50f5c44247b) by @Zhaocl1997 **pnpm** 依赖安全升版——24 条 catalog + Nest 线 + 6 override，清 72 条 audit 通告
- [`b2e2263`](https://github.com/walnut-admin/walnut-admin/commit/b2e2263d7075a546edf340289e4d55702808b752) by @Zhaocl1997 **tooling** utils 测试去掉脚本内重建 dist，消除与 e2e 读产物的竞态（X1）

### 重构

- [`9238dcc`](https://github.com/walnut-admin/walnut-admin/commit/9238dcc885b2cb06ab7aca675cbafe2aa8c95ca6) by @Zhaocl1997 **server** 测试目录重整——接口按模块、集成按领域、单测收进 __tests__/
- [`75f0703`](https://github.com/walnut-admin/walnut-admin/commit/75f0703e73f309ed79faa2b4513ff92f22aacd89) by @Zhaocl1997 **tooling** 全仓启用 noUncheckedIndexedAccess 并清零（三刀约 990 处）

### 基建（CI / 构建 / 部署）

- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`55258b8`](https://github.com/walnut-admin/walnut-admin/commit/55258b80778ecfcf6e41b7e4953e365bec1ee086) by @Zhaocl1997 **contract** tsdown 接管共享包 CJS 构建（utils-core+contract），移除 vite lib 管线
- [`6086088`](https://github.com/walnut-admin/walnut-admin/commit/60860886f37d45c7997e076de794973eaa162319) by @Zhaocl1997 **pnpm** tsrs 影子接线（types:check:tsrs report-only），server tsBuildInfo 分离
- [`6e0e68d`](https://github.com/walnut-admin/walnut-admin/commit/6e0e68db007611fdc41a46f6be2687d884bc2857) by @Zhaocl1997 **pnpm** tsrs 整批转正——types:check 主脚本切换，影子面退役
- [`413f6ad`](https://github.com/walnut-admin/walnut-admin/commit/413f6ad995baa187304a190d3e1f85d1a29032bb) by @Zhaocl1997 **pnpm** knip 修绿（142→0）与依赖卫生，docs 接入 vue-tsc，迁移 Ledger 落盘
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）

## 0.1.0

### 新功能

- [`04130cf`](https://github.com/walnut-admin/walnut-admin/commit/04130cf295d6bb7acfbade28b4becb5097859f48) by @Zhaocl1997 Step 2.1 — add socket/cookie/token/AES-GCM constants to contract, de-duplicate across FE/BE
- [`ca07d53`](https://github.com/walnut-admin/walnut-admin/commit/ca07d532bb10416e41e200eed4a5922c36831134) by @Zhaocl1997 **tooling** 新增共享测试预设 @walnut/vitest-config（第 6 个 tooling 包，P3-14）
- [`ffb03cb`](https://github.com/walnut-admin/walnut-admin/commit/ffb03cb69f62e31cfdbd856d9e4c0faea488bdd4) by @Zhaocl1997 **tooling** 字数门禁 + 文档架构（F7/F8）+ prepush 长串改成门禁表与并行执行器

### 修复

- [`5c64f2a`](https://github.com/walnut-admin/walnut-admin/commit/5c64f2a4f494c652911c4acb22f741e7739e8791) by @Zhaocl1997 **utils** anchor phone regex with ^, commit contract snapshots
- [`d4089e3`](https://github.com/walnut-admin/walnut-admin/commit/d4089e3254de4b0379cd8446a467ae641cc74932) by @Zhaocl1997 **tooling** lint 的 --concurrency=auto 换成固定 4（12 worker 偶发 0xC0000005）
