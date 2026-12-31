# @walnut/commitlint-config

## 0.4.6

## 0.4.5

## 0.4.4

## 0.4.3

## 0.4.2

## 0.4.1

## 0.4.0

### 新功能

- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`9d0257d`](https://github.com/walnut-admin/walnut-admin/commit/9d0257db1e5cc158af2649fdb69c9662c16ba983) by @Zhaocl1997 **sdk** split sign-sdk, move primitives to crypto-sdk, add device identity SDK core
- [`a9a48fd`](https://github.com/walnut-admin/walnut-admin/commit/a9a48fd9f1d39412c1a758fe7a47b3f61653c068) by @Zhaocl1997 **error-presentation** add 90-code presentation policy package

## 0.3.2

## 0.3.1

## 0.3.0

### 新功能

- [`69f497f`](https://github.com/walnut-admin/walnut-admin/commit/69f497fe292d439a0893168b036a69e2ce8765f0) **sign-sdk** add multi-end request signing SDK and pilot integrations
- [`4dda3c3`](https://github.com/walnut-admin/walnut-admin/commit/4dda3c3135ccac8ef98077940a9e02776dd1cfb7) **sign-sdk** merge multi-end request signing SDK pilot
- [`491b553`](https://github.com/walnut-admin/walnut-admin/commit/491b55340d40650b37e11f53a84010df31a281ce) **request** add shared business request layer and wire admin http pipeline
- [`1f7a6f3`](https://github.com/walnut-admin/walnut-admin/commit/1f7a6f3ac78f313d2b006f135051281a58e89190) **crypto-sdk** add stateless crypto SDK and wire admin crypto
- [`fc76ad6`](https://github.com/walnut-admin/walnut-admin/commit/fc76ad62877b67019f11cadd0cb706904fef5bf3) **auth-sdk** add auth session SDK and wire admin session port
- [`c163105`](https://github.com/walnut-admin/walnut-admin/commit/c163105aa9825a7009ef0e72865afa7ec9278118) **storage-sdk** add encrypted storage SDK and Web vault migration

### 重构

- [`228e097`](https://github.com/walnut-admin/walnut-admin/commit/228e0978555ea3469dc43310e4995e762286644f) **sign-sdk** move signing SDK into platform-any/sdk group container

## 0.2.8

## 0.2.7

## 0.2.6

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）
- [`b42ce0d`](https://github.com/walnut-admin/walnut-admin/commit/b42ce0ddb79843d53527b6866f542eaeb0bfd36f) by @Zhaocl1997 **ui-composite** 建包并把 5 个 composite 组件从 base 平移
- [`25576ec`](https://github.com/walnut-admin/walnut-admin/commit/25576ec472aac88c9faf4feb5d9d8f593fa1aca7) by @Zhaocl1997 **ui-motion** 建立 motion 子包与机械登记面
- [`859b24e`](https://github.com/walnut-admin/walnut-admin/commit/859b24eb0e10367831e24882ac98db56c3941f8b) by @Zhaocl1997 **ui-plugin** 建包并登记 optional peer 形态

### 修复

- [`771d06d`](https://github.com/walnut-admin/walnut-admin/commit/771d06da5f375a73f0745753313ca50f5c44247b) by @Zhaocl1997 **pnpm** 依赖安全升版——24 条 catalog + Nest 线 + 6 override，清 72 条 audit 通告

### 重构

- [`9783437`](https://github.com/walnut-admin/walnut-admin/commit/97834370a5e7ee1583ee307bb64ac9c9ac04d202) by @Zhaocl1997 **tooling** tsconfig / eslint / commitlint / vitest-config 四包迁移修正

### 基建（CI / 构建 / 部署）

- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）

## 0.1.0

### 新功能

- [`725a0fc`](https://github.com/walnut-admin/walnut-admin/commit/725a0fc1a40ae502d7359c2b7dea125268189a02) by @Zhaocl1997 **tooling** 抽取 @walnut/commitlint-config 与 @walnut/release 包
- [`a445628`](https://github.com/walnut-admin/walnut-admin/commit/a4456280b3975e548878002755063e36bace72d4) by @Zhaocl1997 **commitlint-config** 强制 scope 必填且为包名，补 revert type
- [`accccc5`](https://github.com/walnut-admin/walnut-admin/commit/accccc5e0863c537804c2d75ae3a8fdb1127d721) by @Zhaocl1997 **commitlint-config** add docker and deploy scopes
- [`8dfde30`](https://github.com/walnut-admin/walnut-admin/commit/8dfde3056634df76017450d7b9a05057d6134805) by @Zhaocl1997 **tooling** 门禁接线反向断言 + catalog 锁步门禁（A1/A2/A3/A4/B1/B2）
- [`f0f2636`](https://github.com/walnut-admin/walnut-admin/commit/f0f2636d86b7c7d1783bba4ab241bcbb316348de) by @Zhaocl1997 **tooling** 新增本地规则「注释里不许有 emoji」+ 全仓清理存量

### 修复

- [`d4089e3`](https://github.com/walnut-admin/walnut-admin/commit/d4089e3254de4b0379cd8446a467ae641cc74932) by @Zhaocl1997 **tooling** lint 的 --concurrency=auto 换成固定 4（12 worker 偶发 0xC0000005）
