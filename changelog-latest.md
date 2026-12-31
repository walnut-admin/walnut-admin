## 0.4.5

### 修复

- [`900ba28`](https://github.com/walnut-admin/walnut-admin/commit/900ba28d28dedf3c77b76ce506a07e27d197d7e8) by @Zhaocl1997 **server** 新增 #38 legacy realm 前向收敛迁移并登记已评审 DML 例外
- [`24f7ebc`](https://github.com/walnut-admin/walnut-admin/commit/24f7ebc9bb6bbdf73ba4087563029b43cf0647aa) by @Zhaocl1997 **deploy** 部署迁移前强制 pg_dump 备份、校验与保留最近 5 份
- [`e9a4e6f`](https://github.com/walnut-admin/walnut-admin/commit/e9a4e6f34c535af1ea399adef20f2c1ed930df3f) by @Zhaocl1997 **server** 将 legacy realm 迁移集成测试接入 test:security 清单
- [`d799f06`](https://github.com/walnut-admin/walnut-admin/commit/d799f06ef2e56ff86b5e9cd11bddf5a6f34ee790) by @Zhaocl1997 **pnpm** 升级传递依赖 override 修复新公告
- [`6f07b1e`](https://github.com/walnut-admin/walnut-admin/commit/6f07b1e704ac9f360e73028519f718479fa29309) by @Zhaocl1997 **pnpm** 将 ws override 升至 8.23.4 修复新公告
- [`735e52d`](https://github.com/walnut-admin/walnut-admin/commit/735e52dda8b6c1fc35061874cb4de94a1611f2dd) by @Zhaocl1997 **pnpm** 升级 glob 至 15.0.20 修复新公告并联动依赖
- [`08f7550`](https://github.com/walnut-admin/walnut-admin/commit/08f755034fc8c2e488ef7c6563593c3cb7e9f2ed) by @Zhaocl1997 **crypto-sdk** 确定性化 RSA 随机测试并将推荐池抬升至 512 KiB
- [`2083e75`](https://github.com/walnut-admin/walnut-admin/commit/2083e7576d21e917707e985d89a1e12535d25215) by @Zhaocl1997 **miniapp** 同步设备 RSA 随机池与 keygen 预留至 512 KiB

---
由 `pnpm release` 生成（v0.4.5）。