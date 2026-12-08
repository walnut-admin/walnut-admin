# @walnut/desktop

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
