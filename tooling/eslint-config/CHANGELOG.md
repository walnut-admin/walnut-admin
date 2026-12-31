# @walnut/eslint-config

## 0.4.6

## 0.4.5

## 0.4.4

## 0.4.3

### 新功能

- [`26185c7`](https://github.com/walnut-admin/walnut-admin/commit/26185c777893716e018dc1c06bc43bfb388edcb4) by @Zhaocl1997 **eslint-config** 接入 Cloudflare Oxlint 预设并迁移类型感知规则

## 0.4.2

### 修复

- [`9151c24`](https://github.com/walnut-admin/walnut-admin/commit/9151c24c0963a8a521d2cdb1a89d110b695b5f1a) by @Zhaocl1997 **tooling** sync param decorator order to ParamUuid

## 0.4.1

## 0.4.0

## 0.3.2

## 0.3.1

## 0.3.0

## 0.2.8

## 0.2.7

### 新功能

- [`ebace9c`](https://github.com/walnut-admin/walnut-admin/commit/ebace9c33d2d0ae0bd8ebd1a875eb6b8b0b9efc3) by @Zhaocl1997 **tooling** 注释规范 Lint 规则（禁临时信息/行数阈值）
- [`dd2bfd5`](https://github.com/walnut-admin/walnut-admin/commit/dd2bfd53a113e9243a4bab9af7bc77a188d7badb) by @Zhaocl1997 **tooling** 依赖安全例外登记迁至 dependency-exceptions.yaml（单一真源 + 投影/门禁改造）

### 修复

- [`b29efe3`](https://github.com/walnut-admin/walnut-admin/commit/b29efe350d93e7ace485b68857cfb78b19fb83df) by @Zhaocl1997 **pnpm** dedupe 合并 esbuild 重复副本（GHSA-g7r4 命中消失）
- [`622bf48`](https://github.com/walnut-admin/walnut-admin/commit/622bf48ab502c36234a9f932d8035b836fad0073) by @Zhaocl1997 **eslint-config** 放行 audit.ignore 登记元数据的 review-by 日期

## 0.2.6

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）
- [`6dd54e3`](https://github.com/walnut-admin/walnut-admin/commit/6dd54e351dfaf77b36be4046cd2d7ebe793e689c) by @Zhaocl1997 **eslint-config** 禁止 workspace 包深路径说明符

### 修复

- [`771d06d`](https://github.com/walnut-admin/walnut-admin/commit/771d06da5f375a73f0745753313ca50f5c44247b) by @Zhaocl1997 **pnpm** 依赖安全升版——24 条 catalog + Nest 线 + 6 override，清 72 条 audit 通告

### 重构

- [`9783437`](https://github.com/walnut-admin/walnut-admin/commit/97834370a5e7ee1583ee307bb64ac9c9ac04d202) by @Zhaocl1997 **tooling** tsconfig / eslint / commitlint / vitest-config 四包迁移修正
- [`75f0703`](https://github.com/walnut-admin/walnut-admin/commit/75f0703e73f309ed79faa2b4513ff92f22aacd89) by @Zhaocl1997 **tooling** 全仓启用 noUncheckedIndexedAccess 并清零（三刀约 990 处）

### 基建（CI / 构建 / 部署）

- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`396320b`](https://github.com/walnut-admin/walnut-admin/commit/396320b42e12214f7e5bf9b8652e7c9f8f64c97d) by @Zhaocl1997 **tooling** oxfmt 正式接入，ESLint 拆除 stylistic，format:check 进门禁三表
- [`6ee45d6`](https://github.com/walnut-admin/walnut-admin/commit/6ee45d62353e1a0cf516e7c8719d72efbb445c6a) by @Zhaocl1997 **tooling** oxlint 双轨接入（correctness 兜底+去重两段式），lint:oxlint 进 CI
- [`6086088`](https://github.com/walnut-admin/walnut-admin/commit/60860886f37d45c7997e076de794973eaa162319) by @Zhaocl1997 **pnpm** tsrs 影子接线（types:check:tsrs report-only），server tsBuildInfo 分离
- [`6e0e68d`](https://github.com/walnut-admin/walnut-admin/commit/6e0e68db007611fdc41a46f6be2687d884bc2857) by @Zhaocl1997 **pnpm** tsrs 整批转正——types:check 主脚本切换，影子面退役
- [`413f6ad`](https://github.com/walnut-admin/walnut-admin/commit/413f6ad995baa187304a190d3e1f85d1a29032bb) by @Zhaocl1997 **pnpm** knip 修绿（142→0）与依赖卫生，docs 接入 vue-tsc，迁移 Ledger 落盘
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）
- [`ca080bf`](https://github.com/walnut-admin/walnut-admin/commit/ca080bf06d76f5045711d84a3f20fd82f914d054) by @Zhaocl1997 **tooling** review 收口——规则选项对齐/排序所有权窄版/ignore 语义/check 入口

## 0.1.0

### 新功能

- [`23d63c4`](https://github.com/walnut-admin/walnut-admin/commit/23d63c45a35f30da6fe2971d3fda58051e3169a2) by @Zhaocl1997 **tooling** 接 eslint-plugin-turbo，未声明的环境变量不再被静默剥离
- [`b88227d`](https://github.com/walnut-admin/walnut-admin/commit/b88227d0d035da8d71764f15874e08f4a5d90c50) by @Zhaocl1997 **eslint-config** 两条脚本入口规则（文件头 / 退出码三态）+ 本包第一套测试
- [`f0f2636`](https://github.com/walnut-admin/walnut-admin/commit/f0f2636d86b7c7d1783bba4ab241bcbb316348de) by @Zhaocl1997 **tooling** 新增本地规则「注释里不许有 emoji」+ 全仓清理存量
- [`7426bfc`](https://github.com/walnut-admin/walnut-admin/commit/7426bfcf4d0068c4fb97feda2e446418231c3192) by @Zhaocl1997 **tooling** 新增 `pnpm lint:emoji` —— 注释里不许有 emoji（跨所有被跟踪文本文件）+ 常驻文档去 emoji

### 修复

- [`d4089e3`](https://github.com/walnut-admin/walnut-admin/commit/d4089e3254de4b0379cd8446a467ae641cc74932) by @Zhaocl1997 **tooling** lint 的 --concurrency=auto 换成固定 4（12 worker 偶发 0xC0000005）
- [`ce60ac0`](https://github.com/walnut-admin/walnut-admin/commit/ce60ac0097864560cd84010999a06f6c27ea60ce) by @Zhaocl1997 **tooling** 规则误伤版权符号 —— 豁免 © ® ™ 并恢复被改掉的 JSDoc
