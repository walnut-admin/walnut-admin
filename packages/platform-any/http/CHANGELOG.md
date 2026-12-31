# @walnut/http

## 0.4.6

## 0.4.5

## 0.4.4

## 0.4.3

## 0.4.2

## 0.4.1

## 0.4.0

## 0.3.2

## 0.3.1

## 0.3.0

## 0.2.8

## 0.2.7

### 新功能

- [`88778f3`](https://github.com/walnut-admin/walnut-admin/commit/88778f3981366921726172cb254aaedbeec3af14) by @Zhaocl1997 **http** 上收 platform-any 并新增 ADR 0041（miniapp/admin 跨端复用）

## 0.2.6

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`c7dcdaf`](https://github.com/walnut-admin/walnut-admin/commit/c7dcdaf1843e39598e1a94129646186787f3a076) by @Zhaocl1997 **contract** list 入参换显式 filters wire，排序补主键兜底
- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）

### 修复

- [`4436d82`](https://github.com/walnut-admin/walnut-admin/commit/4436d825cda73d7749898f43cd1fad155da4b8fb) by @Zhaocl1997 **tooling** 两个全仓扫描用例显式放宽超时，避免大树上假红
- [`771d06d`](https://github.com/walnut-admin/walnut-admin/commit/771d06da5f375a73f0745753313ca50f5c44247b) by @Zhaocl1997 **pnpm** 依赖安全升版——24 条 catalog + Nest 线 + 6 override，清 72 条 audit 通告
- [`c937ac9`](https://github.com/walnut-admin/walnut-admin/commit/c937ac99447bdb3b239c6f22f6f565bf23f54a32) by @Zhaocl1997 **http** requestInterceptors 可选字段与新签名对齐——内部守卫空值

### 重构

- [`75f0703`](https://github.com/walnut-admin/walnut-admin/commit/75f0703e73f309ed79faa2b4513ff92f22aacd89) by @Zhaocl1997 **tooling** 全仓启用 noUncheckedIndexedAccess 并清零（三刀约 990 处）
- [`5aa128f`](https://github.com/walnut-admin/walnut-admin/commit/5aa128f5a99ccc587f6bf2773f3197d303d59021) by @Zhaocl1997 **admin** axios 分层收敛 C0–C2——接缝清理，@walnut/http 零 workspace 依赖
- [`e3a067d`](https://github.com/walnut-admin/walnut-admin/commit/e3a067d13315b85564b8e528957de4197694d1bf) by @Zhaocl1997 **http** 删除永不触发的 requestInterceptorsCatch 死接线
- [`fd113d2`](https://github.com/walnut-admin/walnut-admin/commit/fd113d2be984a9425ac10e09926518da3baa75ff) by @Zhaocl1997 **http** types 补删 requestInterceptorsCatch 字段（上批遗漏）

### 基建（CI / 构建 / 部署）

- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`6086088`](https://github.com/walnut-admin/walnut-admin/commit/60860886f37d45c7997e076de794973eaa162319) by @Zhaocl1997 **pnpm** tsrs 影子接线（types:check:tsrs report-only），server tsBuildInfo 分离
- [`6e0e68d`](https://github.com/walnut-admin/walnut-admin/commit/6e0e68db007611fdc41a46f6be2687d884bc2857) by @Zhaocl1997 **pnpm** tsrs 整批转正——types:check 主脚本切换，影子面退役
- [`413f6ad`](https://github.com/walnut-admin/walnut-admin/commit/413f6ad995baa187304a190d3e1f85d1a29032bb) by @Zhaocl1997 **pnpm** knip 修绿（142→0）与依赖卫生，docs 接入 vue-tsc，迁移 Ledger 落盘
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）

## 0.1.0

### 新功能

- [`ffb03cb`](https://github.com/walnut-admin/walnut-admin/commit/ffb03cb69f62e31cfdbd856d9e4c0faea488bdd4) by @Zhaocl1997 **tooling** 字数门禁 + 文档架构（F7/F8）+ prepush 长串改成门禁表与并行执行器

### 修复

- [`d4089e3`](https://github.com/walnut-admin/walnut-admin/commit/d4089e3254de4b0379cd8446a467ae641cc74932) by @Zhaocl1997 **tooling** lint 的 --concurrency=auto 换成固定 4（12 worker 偶发 0xC0000005）
