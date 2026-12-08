# @walnut/hoc

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`27a957e`](https://github.com/walnut-admin/walnut-admin/commit/27a957e74edff082868e9bbd8aca478dcc4f07f8) by @Zhaocl1997 **hoc** 建立 @walnut/hoc 并迁入 WithValue
- [`f55a674`](https://github.com/walnut-admin/walnut-admin/commit/f55a6741a0bc9795b01781d8d87d8ffa2bf04cf5) by @Zhaocl1997 **hoc** 统一乐观壳异步组件接管旧 createAsyncComponent
- [`c680aa9`](https://github.com/walnut-admin/walnut-admin/commit/c680aa94fbec44f42238b1b2dc56ff178c1057b0) by @Zhaocl1997 **hoc** 新增值语义 codec（valueType / valueSeparator 纯函数）
- [`e576199`](https://github.com/walnut-admin/walnut-admin/commit/e576199c24f35bbe9b687231e45ee9fa1022db9e) by @Zhaocl1997 **ui-composite** Radio/Checkbox/Select 用 defineModel 接值语义 codec
- [`2f43f80`](https://github.com/walnut-admin/walnut-admin/commit/2f43f801235886f1706e78c42781c125af1b7c41) by @Zhaocl1997 **hoc** 新增 createSeparatorCodec 供 Form 层做分隔符序列化

### 修复

- [`1e5a82b`](https://github.com/walnut-admin/walnut-admin/commit/1e5a82b710ef06406347f599d067d02d1200dddb) by @Zhaocl1997 **hoc** 缓存键改 loader 身份修复 componentMap 串组件
- [`cf6cfa5`](https://github.com/walnut-admin/walnut-admin/commit/cf6cfa51119e946880ede670955fffc9bb56e219) by @Zhaocl1997 **hoc** 乐观壳即时模式改流内、延迟模式 stage 叠放并补齐重试与监听修复

### 重构

- [`9dfead4`](https://github.com/walnut-admin/walnut-admin/commit/9dfead4b63e2f8f42534b600882f40b500410f36) by @Zhaocl1997 **hoc** 删除 WithValue HOC 并清理依赖与全仓引用
