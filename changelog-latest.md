## 0.4.3

### 新功能

- [`b2eede7`](https://github.com/walnut-admin/walnut-admin/commit/b2eede75a9772c7942cf8b95b1c235801631665a) by @Zhaocl1997 **contract** 账号-角色-权限与多端会话契约统一为全局单一模型
- [`cd472db`](https://github.com/walnut-admin/walnut-admin/commit/cd472db06508e2cdca90f0c83e70ea87d56d08a4) by @Zhaocl1997 **utils** 登录标识工具同步全局账号模型
- [`7f4a631`](https://github.com/walnut-admin/walnut-admin/commit/7f4a6315910c88388a8ba8fe252b77b66a2a9031) by @Zhaocl1997 **auth-sdk** 会话编排 SDK 的会话记录与类型对齐全局模型
- [`88b85dd`](https://github.com/walnut-admin/walnut-admin/commit/88b85dd0f7c25f5bda537358e60a535c4e9cddd9) by @Zhaocl1997 **error-presentation** 错误码表现策略表移除按端拆分的旧维度文案
- [`a1de212`](https://github.com/walnut-admin/walnut-admin/commit/a1de212604e4b7c1d2c1c4ee7639db991e104f33) by @Zhaocl1997 **request** 请求层准入与响应签验签改为端无关统一规则
- [`e86a506`](https://github.com/walnut-admin/walnut-admin/commit/e86a506cea2a9d76e8756551ca1b4178273adc0b) by @Zhaocl1997 **server** 迁移链重写为最终结构并归一种子数据
- [`0d6a5d0`](https://github.com/walnut-admin/walnut-admin/commit/0d6a5d00f07432f2994de1d06bb868fc65cf9fed) by @Zhaocl1997 **server** 准入、授权与会话内核统一
- [`cda5e9e`](https://github.com/walnut-admin/walnut-admin/commit/cda5e9ecb40948a7430baf245d417d9814b04129) by @Zhaocl1997 **server** API 模块、准入清单与 openapi 产物同步统一模型
- [`1510e2c`](https://github.com/walnut-admin/walnut-admin/commit/1510e2c3e7fb7a9b391515633e98a9f25568672d) by @Zhaocl1997 **api-types** OpenAPI 生成物按统一模型重导
- [`760ceb6`](https://github.com/walnut-admin/walnut-admin/commit/760ceb652639c8b53acf0bd390a6de1c232c7148) by @Zhaocl1997 **admin** 管理端会话、角色与策略页面对齐全局模型
- [`3bea372`](https://github.com/walnut-admin/walnut-admin/commit/3bea37242479ef0493a1a821deeeefe6ec5418df) by @Zhaocl1997 **mobile-app** 请求准入统一并新增共享能力消费
- [`dfa7bc8`](https://github.com/walnut-admin/walnut-admin/commit/dfa7bc8c11d7c7223c974e309fa2b2c1ecd4d692) by @Zhaocl1997 **miniapp** 登录通道与扫码确认对齐服务端能力口径
- [`26185c7`](https://github.com/walnut-admin/walnut-admin/commit/26185c777893716e018dc1c06bc43bfb388edcb4) by @Zhaocl1997 **eslint-config** 接入 Cloudflare Oxlint 预设并迁移类型感知规则

### 修复

- [`258342d`](https://github.com/walnut-admin/walnut-admin/commit/258342dc1d3dbd0315ff15698f947553f5e26d3c) by @Zhaocl1997 **server** 设备接口移除角色门后重导 openapi.json
- [`876194e`](https://github.com/walnut-admin/walnut-admin/commit/876194e7fe8768dc88710f9457a4a3009cb0af16) by @Zhaocl1997 **e2e** 录制脚本 ps1 去除 UTF-8 BOM 并移除误提交的 python 缓存
- [`455973d`](https://github.com/walnut-admin/walnut-admin/commit/455973dc2da2530db2229c7bb0bc51d16eaf7d6c) by @Zhaocl1997 **server** 设备接口移除角色门后重导准入清单
- [`9a88a97`](https://github.com/walnut-admin/walnut-admin/commit/9a88a979f06839132ff6c2b17761d3cf3ad2d56f) by @Zhaocl1997 **server** 认证审计空 userId 归一为 null，修复 OPAQUE 失败路径 50000
- [`fc88b5f`](https://github.com/walnut-admin/walnut-admin/commit/fc88b5fb2a5ca3c6c02fcee1fecc1ff964d5c20e) by @Zhaocl1997 **tooling** 修复 Cloudflare Oxlint 采纳规则命中的跨包源码
- [`96a48df`](https://github.com/walnut-admin/walnut-admin/commit/96a48dfc474410be68aaf465b896f3aa1ca7c741) by @Zhaocl1997 **server** 适配 Oxlint 类型感知与采纳规则并同步准入清单
- [`ec6a4fd`](https://github.com/walnut-admin/walnut-admin/commit/ec6a4fd41f70cf5b8645e73b43d8ea1f12413432) by @Zhaocl1997 **tooling** 等待 OPAQUE ready 后再创建 seed serverSetup

### 性能

- [`0aaa87e`](https://github.com/walnut-admin/walnut-admin/commit/0aaa87e03cb0a693d5664cb46635e11ef1b8a8f9) by @Zhaocl1997 **admin** 启用 chunkImportMap 与 inlineChunks 优化首屏与回访加载
- [`e1f2807`](https://github.com/walnut-admin/walnut-admin/commit/e1f28070e6fd89beef1eb89119f14ede398d9fcc) by @Zhaocl1997 **tooling** 为 Iconify 虚拟模块插件增加 hook filter
- [`81d32a2`](https://github.com/walnut-admin/walnut-admin/commit/81d32a273d07e4f13ecc92e8e684968553136a55) by @Zhaocl1997 **server** 按可用并行度自适应限制 Vitest worker 上限
- [`7d2dac8`](https://github.com/walnut-admin/walnut-admin/commit/7d2dac8b5abcc3dae612cb153a8ce652f461289c) by @Zhaocl1997 **admin** 启用路由级 CSS 拆分并移除 untyper 依赖
- [`c740bf8`](https://github.com/walnut-admin/walnut-admin/commit/c740bf81a5083698b537572d69cd51fb49ad4d82) by @Zhaocl1997 **ui-plugin** zxcvbn 仅在需要密码强度时动态加载
- [`bbeab45`](https://github.com/walnut-admin/walnut-admin/commit/bbeab45917be465086cc3c03ca4f3be7229eb304) by @Zhaocl1997 **server** 新增本地 roundNumber 替代 mathjs round

### 基建（CI / 构建 / 部署）

- [`aaa4e5c`](https://github.com/walnut-admin/walnut-admin/commit/aaa4e5c2587cc0ee88e93f8126f4f430968df453) by @Zhaocl1997 **deploy** CI/CD 工作流与监控告警同步统一模型
- [`8c9a6ba`](https://github.com/walnut-admin/walnut-admin/commit/8c9a6baed6df31ff05c41d08632a5d9b8d790112) by @Zhaocl1997 **deploy** PR CI 移除 DB-backed 集成与真实进程 e2e job
- [`13baa9c`](https://github.com/walnut-admin/walnut-admin/commit/13baa9cd9fde3d4843daa204edf6ecf8eb19bffd) by @Zhaocl1997 **deploy** OpenAPI job 改为无数据库、无密钥的纯静态检查
- [`dffa017`](https://github.com/walnut-admin/walnut-admin/commit/dffa01754b9321c2c105227ee515864c93e56b1d) by @Zhaocl1997 **tooling** 按需安装浏览器并补跑根文件扫描测试

---
由 `pnpm release` 生成（v0.4.3）。