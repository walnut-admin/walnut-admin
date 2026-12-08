# @walnut/ui-composite

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`b42ce0d`](https://github.com/walnut-admin/walnut-admin/commit/b42ce0ddb79843d53527b6866f542eaeb0bfd36f) by @Zhaocl1997 **ui-composite** 建包并把 5 个 composite 组件从 base 平移
- [`e5e6289`](https://github.com/walnut-admin/walnut-admin/commit/e5e62896de55e43da8370d15b91313fe811fb598) by @Zhaocl1997 **ui** add accessibility seat and wire Scrollbar to it
- [`5541612`](https://github.com/walnut-admin/walnut-admin/commit/5541612178a17b597d706361c127c62c420f7db9) by @Zhaocl1997 **ui-composite** 迁入 ApiSelect 并改消费面
- [`19b4870`](https://github.com/walnut-admin/walnut-admin/commit/19b4870269d0e568ff10ba790291ba8cc01539bd) by @Zhaocl1997 **ui-composite** 迁入 DemoCard 并改消费面
- [`08df712`](https://github.com/walnut-admin/walnut-admin/commit/08df712368d80102d3705c4e05470d2a971d3f37) by @Zhaocl1997 **ui-composite** 迁入 ButtonRetry 倒计时包装
- [`4e4c699`](https://github.com/walnut-admin/walnut-admin/commit/4e4c699c85c67ce10e66581e130126db7f96724b) by @Zhaocl1997 **ui-composite** 迁入 AppFullScreen
- [`d703ffb`](https://github.com/walnut-admin/walnut-admin/commit/d703ffb07013c850016e86e1afe84edc10bfef41) by @Zhaocl1997 **ui-composite** 迁入 AppNotAuthorized
- [`bdf2cb1`](https://github.com/walnut-admin/walnut-admin/commit/bdf2cb10eec8577659ca2b57bfa6461d056176c9) by @Zhaocl1997 **ui-composite** 迁入 DictLabel 并 generic 化字典展示
- [`227b949`](https://github.com/walnut-admin/walnut-admin/commit/227b9495b5f791986cf19504a6d4c8c4af212e0a) by @Zhaocl1997 **ui-composite** 迁入 Dict 并 generic 化字典字段
- [`5808f2e`](https://github.com/walnut-admin/walnut-admin/commit/5808f2ee5220a01c28981ed3a945d5588db3e603) by @Zhaocl1997 **ui-composite** 迁入 Modal 并改消费面
- [`17bbfd2`](https://github.com/walnut-admin/walnut-admin/commit/17bbfd22c5b87097be55be37292569cace917dbb) by @Zhaocl1997 **ui-composite** 迁入 Drawer 并移除 showInContent
- [`bf4d958`](https://github.com/walnut-admin/walnut-admin/commit/bf4d95856c87343935144b4de99472bca6c9075e) by @Zhaocl1997 **ui-composite** 迁入 Descriptions 并改消费面
- [`5c3fec3`](https://github.com/walnut-admin/walnut-admin/commit/5c3fec30ac2a1bfea2ae38d5568d7829bb0615f5) by @Zhaocl1997 **ui-composite** 迁入 CountryCallingSelect 并解耦 geo store
- [`cb6b98b`](https://github.com/walnut-admin/walnut-admin/commit/cb6b98bcf36d2289f7cca818572bea186912232f) by @Zhaocl1997 **ui-composite** 迁入 AreaCascader 并改为 loader props
- [`e576199`](https://github.com/walnut-admin/walnut-admin/commit/e576199c24f35bbe9b687231e45ee9fa1022db9e) by @Zhaocl1997 **ui-composite** Radio/Checkbox/Select 用 defineModel 接值语义 codec
- [`3338af4`](https://github.com/walnut-admin/walnut-admin/commit/3338af4b7e7095381ebd6258f5662cafa7e8867f) by @Zhaocl1997 **ui-composite** ApiSelect 显式值语义 props 并走 Select 公开入口
- [`6a5ad9e`](https://github.com/walnut-admin/walnut-admin/commit/6a5ad9e4412f1b6387876872ae7734b1150b3e70) by @Zhaocl1997 **ui** 新增 form-item 校验座位并迁移 VerifyCode
- [`4f62eff`](https://github.com/walnut-admin/walnut-admin/commit/4f62effc3a48ede9327a6960478532539a963842) by @Zhaocl1997 **ui-composite** 补 test runner 与组件挂载冒烟测试
- [`ee6a9b7`](https://github.com/walnut-admin/walnut-admin/commit/ee6a9b7341b850081e02e7896896f576c31a2143) by @Zhaocl1997 **ui-composite** 迁入 IconPicker 组件（icons/sets 注入 + 本地分页）

### 修复

- [`ae577dd`](https://github.com/walnut-admin/walnut-admin/commit/ae577dd51a3fdb867a0e52d9cdc731cb12f425ae) by @Zhaocl1997 **ui-motion** declare animate.css and import it with Transition
- [`8375b5f`](https://github.com/walnut-admin/walnut-admin/commit/8375b5fa895e90b390e15bad5181e4617e2c0953) by @Zhaocl1997 **ui** give package i18n keys neutral English fallbacks
- [`ae21306`](https://github.com/walnut-admin/walnut-admin/commit/ae213060d4499c78a3601a0a795a655187d7bfc1) by @Zhaocl1997 **ui-composite** 保留 CountryCallingSelect 空默认国家码行为
- [`da723cb`](https://github.com/walnut-admin/walnut-admin/commit/da723cb93bdeeecae2d0d5c6acd098dd36101198) by @Zhaocl1997 **ui-composite** Dict 按 valueType 映射 options 修复布尔回显
- [`3893edc`](https://github.com/walnut-admin/walnut-admin/commit/3893edc6f3c166f2553f7d0a9856bbf1954ccfac) by @Zhaocl1997 **ui-composite** DictLabel/Descriptions 按布尔协议匹配字典值
- [`6813976`](https://github.com/walnut-admin/walnut-admin/commit/68139760cd97499dc7c4d494f96ea9a4b4494608) by @Zhaocl1997 **ui** form-item 继承字段显式声明 undefined 默认值

### 重构

- [`ba459d3`](https://github.com/walnut-admin/walnut-admin/commit/ba459d35eccc6791c4f4f774dd66030c250f2bf5) by @Zhaocl1997 **ui-composite** 迁入 ButtonRetry 纯展示件与倒计时 hook
- [`0d7688f`](https://github.com/walnut-admin/walnut-admin/commit/0d7688fc66d2a012d60a2d8ac8e1e6a87d70502f) by @Zhaocl1997 **ui-composite** 迁入 Scrollbar 并解耦 reducedMotion
- [`9cb22d0`](https://github.com/walnut-admin/walnut-admin/commit/9cb22d03d48731883e24e85fd6f0807ae9b0e023) by @Zhaocl1997 **ui-composite** 迁入 Button 族与 Card 组合组件
- [`5c84477`](https://github.com/walnut-admin/walnut-admin/commit/5c8447778f546306f3754fedc710602b195a5488) by @Zhaocl1997 **ui-composite** 迁入 Copy/VerifyCode 与 EmailInput/CapsLockTooltip
- [`4cc9a4e`](https://github.com/walnut-admin/walnut-admin/commit/4cc9a4e0a62f65f6980da1e5d06ab2fa4f7ed83d) by @Zhaocl1997 **admin** 三处同步切到 ui-composite 并删除已迁组件
- [`702cc5d`](https://github.com/walnut-admin/walnut-admin/commit/702cc5de9c980d4c674faaf242215c0b04953d4e) by @Zhaocl1997 **ui-composite** 迁入 QRCode/JSON/TransitionSelect 并改显式依赖
- [`9dfead4`](https://github.com/walnut-admin/walnut-admin/commit/9dfead4b63e2f8f42534b600882f40b500410f36) by @Zhaocl1997 **hoc** 删除 WithValue HOC 并清理依赖与全仓引用
- [`b9dcb43`](https://github.com/walnut-admin/walnut-admin/commit/b9dcb439e985577bb54cad75abad7d066cbd9a25) by @Zhaocl1997 **ui-composite** 用 naive 公开类型替代私有深路径类型
- [`566b680`](https://github.com/walnut-admin/walnut-admin/commit/566b680ea9a086a69de17e532097ad0fdcb4a4e9) by @Zhaocl1997 **ui-composite** TreeSelect 组件名与模板 ref 命名清理
- [`da1394b`](https://github.com/walnut-admin/walnut-admin/commit/da1394b5f9382fb933844cb8bd86ebede89083b2) by @Zhaocl1997 **ui-composite** 删除四个组件的 valueSeparator prop
