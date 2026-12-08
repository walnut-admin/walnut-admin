# @walnut/ui

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`69a48a9`](https://github.com/walnut-admin/walnut-admin/commit/69a48a9b37d698e39af060394b752e1c5fcd4264) by @Zhaocl1997 **ui** 新增 i18n 座位契约 useUiT
- [`90240f2`](https://github.com/walnut-admin/walnut-admin/commit/90240f2cac79fdff1cf54af86765e938f279a1b8) by @Zhaocl1997 **ui** 新增权限座位并在 admin bootstrap 接入
- [`efe5291`](https://github.com/walnut-admin/walnut-admin/commit/efe529138f8ab0dab37b28923d1840aa6c07b705) by @Zhaocl1997 **ui** 迁入 Icon/Message/Title/Arrow/Input/ColorPicker/AbsImage/Button 到 base 并解耦宿主依赖
- [`b42ce0d`](https://github.com/walnut-admin/walnut-admin/commit/b42ce0ddb79843d53527b6866f542eaeb0bfd36f) by @Zhaocl1997 **ui-composite** 建包并把 5 个 composite 组件从 base 平移
- [`808232a`](https://github.com/walnut-admin/walnut-admin/commit/808232ad75cc3e65ef1fa603605012842fffdbff) by @Zhaocl1997 **ui** 新增消息座位并将 ApiSelect 改为 inject 消费
- [`e5e6289`](https://github.com/walnut-admin/walnut-admin/commit/e5e62896de55e43da8370d15b91313fe811fb598) by @Zhaocl1997 **ui** add accessibility seat and wire Scrollbar to it
- [`9795ef2`](https://github.com/walnut-admin/walnut-admin/commit/9795ef2decdde02ea2333810da2f3c87f1a65144) by @Zhaocl1997 **ui** 新增主题与语言两个座位供 Vendor 封装解耦
- [`6a5ad9e`](https://github.com/walnut-admin/walnut-admin/commit/6a5ad9e4412f1b6387876872ae7734b1150b3e70) by @Zhaocl1997 **ui** 新增 form-item 校验座位并迁移 VerifyCode
- [`5c03eba`](https://github.com/walnut-admin/walnut-admin/commit/5c03ebad8b7ba2dc3323a443616f69a91a1ed2c4) by @Zhaocl1997 **ui** 补 test runner 与 Arrow 组件冒烟测试

### 修复

- [`03d43d2`](https://github.com/walnut-admin/walnut-admin/commit/03d43d20b576b65a99547a534ea82c56020c5041) by @Zhaocl1997 **ui** base 组件显式 import naive 组件，去除宿主 resolver 依赖

### 重构

- [`fdc99ae`](https://github.com/walnut-admin/walnut-admin/commit/fdc99ae9c9fde227fc4b5c93720610fe04092094) by @Zhaocl1997 **ui** 组容器化并将 @walnut/ui 下沉 base/
- [`365cb30`](https://github.com/walnut-admin/walnut-admin/commit/365cb307fa02449a43e817cc80cc6cf0e6846038) by @Zhaocl1997 **ui** base 依赖收缩并更新组级说明
- [`938934e`](https://github.com/walnut-admin/walnut-admin/commit/938934e7b118ad825586d7fc6f5bf07aca577607) by @Zhaocl1997 **ui** i18n 座位支持插值参数并在 admin bootstrap 提供
- [`9dfead4`](https://github.com/walnut-admin/walnut-admin/commit/9dfead4b63e2f8f42534b600882f40b500410f36) by @Zhaocl1997 **hoc** 删除 WithValue HOC 并清理依赖与全仓引用
