# @walnut/desktop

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

### 新功能

- [`6d9525b`](https://github.com/walnut-admin/walnut-admin/commit/6d9525b7e682353b0b4eecf14dc15809238a92b7) **desktop** deliver QR confirmation deep links to renderer
- [`07b8cff`](https://github.com/walnut-admin/walnut-admin/commit/07b8cff3f6327590d5a21c0fbc0619e013eff682) **desktop** add loopback probe diagnostics and fallback status UI

### 修复

- [`e67cf3d`](https://github.com/walnut-admin/walnut-admin/commit/e67cf3ddede3a8042fef6d016cbc9194b6942ab2) **desktop** harden clipboard permissions, deep-link bridge, and verification tests
- [`cf0771d`](https://github.com/walnut-admin/walnut-admin/commit/cf0771da0982e102706fa34f19130a0149f00a73) **desktop** keep desktop UA on loopback summary requests
- [`2400137`](https://github.com/walnut-admin/walnut-admin/commit/2400137df2dc555c4cb055b5ceff164673cebf69) **server** require proof of possession for signing key registration

### 性能

- [`78c9ce6`](https://github.com/walnut-admin/walnut-admin/commit/78c9ce62116cc81880bc62a3f1d9b2af3394c817) **desktop** trim packaged locales and unused assets

## 0.2.8

## 0.2.7

### 新功能

- [`1cc7267`](https://github.com/walnut-admin/walnut-admin/commit/1cc72671a19877126f609cf0d5be76d550432895) by @Zhaocl1997 **desktop** 深链解析与冷启动排队
- [`2e55108`](https://github.com/walnut-admin/walnut-admin/commit/2e5510896e0b5ecee59383f35bb1b8b47de69228) by @Zhaocl1997 **desktop** loopback 固定端口本地通道
- [`b1bae73`](https://github.com/walnut-admin/walnut-admin/commit/b1bae7348ae3a94e25914ae0f2bdb57b93937338) by @Zhaocl1997 **server** 设备密钥原语与 auth_device_key
- [`4bd5d4e`](https://github.com/walnut-admin/walnut-admin/commit/4bd5d4e212790baf4d8de1ccc7da5b9ff3dd0325) by @Zhaocl1997 **desktop** 原生确认与设备签名

### 修复

- [`b530b45`](https://github.com/walnut-admin/walnut-admin/commit/b530b45ce6ba6b20d3c4e5872792b70739020658) by @Zhaocl1997 **server** 真实端 clientType/OAuth/device header/CSRF
- [`f9de7eb`](https://github.com/walnut-admin/walnut-admin/commit/f9de7ebabdff7bd891008a996f361231b95e3df4) by @Zhaocl1997 **desktop** 修正 loopback 反代与测试
- [`95c28e0`](https://github.com/walnut-admin/walnut-admin/commit/95c28e0f8646c2610d22d618bad1efa90df1e995) by @Zhaocl1997 **desktop** 移除 summary 账号暴露

## 0.2.6

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`dc09b18`](https://github.com/walnut-admin/walnut-admin/commit/dc09b184e5208ace63cefabf1078eefb1864f4c9) by @Zhaocl1997 **desktop** 建桌面壳应用骨架（electron-vite 三段构建跑通）
- [`b1a2fab`](https://github.com/walnut-admin/walnut-admin/commit/b1a2fabc1fa04202805a07811f545966d6a65857) by @Zhaocl1997 **desktop** P2 壳最小闭环与 loopback 接入
- [`407aa5e`](https://github.com/walnut-admin/walnut-admin/commit/407aa5e75b96695e1c278b0ce6e71cd4a6db653a) by @Zhaocl1997 **desktop** P3 NSIS 分发配置与 Fuses 烧制
- [`8e8a423`](https://github.com/walnut-admin/walnut-admin/commit/8e8a423a0eff7b8d2b5d95bde7aa813c23a75dcc) by @Zhaocl1997 **desktop** 接入 electron-updater 自动更新与托盘检查入口

### 重构

- [`3dda2cb`](https://github.com/walnut-admin/walnut-admin/commit/3dda2cb3a0ddc4e30dc52ac61f49190c6e5d1fa1) by @Zhaocl1997 **desktop** 兜底页脚本纳入 lint/类型面并校正注释与 README

### 基建（CI / 构建 / 部署）

- [`858c915`](https://github.com/walnut-admin/walnut-admin/commit/858c915ffd891774f8095bc70aecaf89b7da1d07) by @Zhaocl1997 **desktop** publish 切 GitHub Releases，electron-updater 转运行时依赖
