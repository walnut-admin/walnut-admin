# @walnut/ui-plugin

## 0.4.3

### 性能

- [`c740bf8`](https://github.com/walnut-admin/walnut-admin/commit/c740bf81a5083698b537572d69cd51fb49ad4d82) by @Zhaocl1997 **ui-plugin** zxcvbn 仅在需要密码强度时动态加载

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`859b24e`](https://github.com/walnut-admin/walnut-admin/commit/859b24eb0e10367831e24882ac98db56c3941f8b) by @Zhaocl1997 **ui-plugin** 建包并登记 optional peer 形态
- [`772a83a`](https://github.com/walnut-admin/walnut-admin/commit/772a83ade7d5f22f6b7725e9c67204a87c28f59d) by @Zhaocl1997 **ui-plugin** 迁入 PhoneNumberInput 并登记 libphonenumber 可选 peer
- [`91616df`](https://github.com/walnut-admin/walnut-admin/commit/91616df03da73b2f35d2cfb47826a8016c9413e4) by @Zhaocl1997 **ui-plugin** 迁入 Mindmap 并登记 mind-elixir 可选 peer
- [`bd438a9`](https://github.com/walnut-admin/walnut-admin/commit/bd438a92fe490ba80ac1c12e11011f93187df283) by @Zhaocl1997 **ui-plugin** 迁入 CodeMirrorMerge 并登记 codemirror 可选 peer
- [`1dee800`](https://github.com/walnut-admin/walnut-admin/commit/1dee800bc21c796b51294a9eafc8be04715ca3ba) by @Zhaocl1997 **ui-plugin** 迁入 ECharts 并登记 echarts 可选 peer
- [`d3205b3`](https://github.com/walnut-admin/walnut-admin/commit/d3205b34c7492600e5e1c59033f53df9fc480a64) by @Zhaocl1997 **ui-plugin** 迁入 Tinymce 并登记 tinymce-vue 可选 peer
- [`850ccc7`](https://github.com/walnut-admin/walnut-admin/commit/850ccc738552ad287e524427bce2ebed2f08cae2) by @Zhaocl1997 **ui-plugin** 迁入 Cropper 并登记 cropperjs 可选 peer
- [`0290afe`](https://github.com/walnut-admin/walnut-admin/commit/0290afee90b2dc14ef3a22122b70badbbf602080) by @Zhaocl1997 **ui-plugin** 迁入 CodeMirror 并登记 vue-codemirror 可选 peer
- [`87d663b`](https://github.com/walnut-admin/walnut-admin/commit/87d663b1665ebc4eb2e8bd7020c8a81ef5381e8a) by @Zhaocl1997 **ui-plugin** 迁入 JSONEditor 并登记 json-editor-vue 可选 peer
- [`242a751`](https://github.com/walnut-admin/walnut-admin/commit/242a751825bc145d3795dde4cda3f0443c4f2b6f) by @Zhaocl1997 **ui-plugin** 迁入 LocationPicker 并把 baidu AK 与中心点 props 化
- [`657b24d`](https://github.com/walnut-admin/walnut-admin/commit/657b24d28f461c8a9348800eed6797e5e56e8c2d) by @Zhaocl1997 **ui-plugin** 迁入 OSSUpload 并用 stsProvider 修复入口副作用
- [`40caba9`](https://github.com/walnut-admin/walnut-admin/commit/40caba94b184dcaf7bd01fa1abbb8712930e9a7d) by @Zhaocl1997 **tooling** 机械核对 plugin optional peer 三处登记

### 修复

- [`8375b5f`](https://github.com/walnut-admin/walnut-admin/commit/8375b5fa895e90b390e15bad5181e4617e2c0953) by @Zhaocl1997 **ui** give package i18n keys neutral English fallbacks
- [`0ffa63b`](https://github.com/walnut-admin/walnut-admin/commit/0ffa63be1487766a032708ddf938f374a7d37f64) by @Zhaocl1997 **ui-plugin** 修复 CodeMirror 默认 phrasesLoader 失效
- [`451d47e`](https://github.com/walnut-admin/walnut-admin/commit/451d47e8071ff044a4949625c52d959b7d354b5b) by @Zhaocl1997 **ui-plugin** LocationPicker 用 akProvider 消除 AK 未就绪竞态
- [`8b5ab75`](https://github.com/walnut-admin/walnut-admin/commit/8b5ab75027214d5a555e6b901d151e4e56405e85) by @Zhaocl1997 **ui-plugin** OSSUpload 初始化失败恢复可见提示
- [`fa04823`](https://github.com/walnut-admin/walnut-admin/commit/fa048238abea5509b1b9e6ccce40a641dc72b967) by @Zhaocl1997 **ui-plugin** CodeMirror 默认词条移入包内并补 test runner
- [`79558a2`](https://github.com/walnut-admin/walnut-admin/commit/79558a228e700e2c936e613b2c72eef39ef8a192) by @Zhaocl1997 **ui-plugin** LocationPicker 标题改用 app.base.location

### 重构

- [`212bef1`](https://github.com/walnut-admin/walnut-admin/commit/212bef164209ddf91b985d27ba237274b52decb8) by @Zhaocl1997 **ui-plugin** 迁入 Password 并切 admin 三处同步
- [`ce77df5`](https://github.com/walnut-admin/walnut-admin/commit/ce77df544f8509e0e97a3d5ccde176ed33472396) by @Zhaocl1997 **ui-plugin** 迁入 SignPad 并切 admin 三处同步
