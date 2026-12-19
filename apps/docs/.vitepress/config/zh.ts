import type { DefaultTheme } from 'vitepress'
import type { SearchConfig } from 'vitepress-plugin-pagefind'
import { defineConfig } from 'vitepress'
import { chineseSearchOptimize } from 'vitepress-plugin-pagefind'

import versionInfo from '../../version.json'

const frontendContent = [
  {
    text: '介绍',
    link: '/content/frontend/introduction',
  },
  {
    text: '前端基础配置总览',
    link: '/content/frontend/base/',
  },
  {
    text: '简化的项目配置',
    link: '/content/frontend/base/project',
  },
  {
    text: 'naive-ui',
    link: '/content/frontend/base/naive-ui',
  },
  {
    text: 'i18n',
    link: '/content/frontend/base/i18n',
  },
  {
    text: 'vite插件',
    link: '/content/frontend/base/plugin',
  },
  {
    text: 'axios',
    link: '/content/frontend/base/axios',
  },
  {
    text: '图标icon',
    link: '/content/frontend/base/icon',
  },
  {
    text: '路由router',
    link: '/content/frontend/base/router',
  },
  {
    text: '第三方插件',
    link: '/content/frontend/base/vendor',
  },
  {
    text: 'hooks',
    link: '/content/frontend/base/hooks',
  },
  {
    text: '组件',
    link: '/content/frontend/component/',
  },
  {
    text: '前端功能集成',
    link: '/content/frontend/features/',
  },
]

const backendContent = [
  {
    text: '后端文档总览',
    link: '/content/backend/',
  },
  {
    text: '介绍',
    link: '/content/backend/introduction',
  },
  // 「后端规范」一簇：原 apps/server/AGENTS.md 的参考部分（拆分）。
  // 每篇都在 AGENTS.md 的「先看哪份」表里有对应的 repo 相对路径。
  {
    text: '后端架构与模块结构',
    link: '/content/backend/architecture',
  },
  {
    text: 'DTO 与装饰器',
    link: '/content/backend/dto',
  },
  {
    text: 'PostgreSQL 事务',
    link: '/content/backend/transactions',
  },
  {
    text: '环境配置',
    link: '/content/backend/configuration',
  },
  {
    text: '代码风格',
    link: '/content/backend/code-style',
  },
  // 代码结构视图：本地用 compodoc 生成，不是规范篇 —— 也不在 AGENTS.md 的「先看哪份」表里。
  {
    text: '代码文档（compodoc）',
    link: '/content/backend/code-doc',
  },
  {
    text: '跨域',
    link: '/content/backend/cors',
  },
  {
    text: '数据库与初始化数据',
    link: '/content/backend/postgresql',
  },
  {
    text: '测试与夹具（集成库 / Redis / 账号矩阵）',
    link: '/content/backend/testing',
  },
  {
    text: '数据模型与表设计（PostgreSQL）',
    link: '/content/backend/schema',
  },
  // 「模块设计」一簇：按域拆分的模块设计文档（文档大轮次产出）。
  // 接口表/关键流程/已知行为注记；测试规划追踪仍在 apps/server/apps/api/test/api/。
  // 模块设计的章节入口：按域拆分的模块页共用它，避免 `/content/backend/modules/` 404。
  {
    text: '模块设计总览',
    link: '/content/backend/modules/',
  },
  {
    text: '认证全链（auth 模块）',
    link: '/content/backend/modules/auth',
  },
  {
    text: '安全与 guard 链',
    link: '/content/backend/modules/security',
  },
  {
    text: '系统核心域（user / role / menu / dict / lang / locale）',
    link: '/content/backend/modules/system-core',
  },
  {
    text: '系统账户外围域（device / user_device / identity / lock / mfa / preference）',
    link: '/content/backend/modules/system-account',
  },
  {
    text: '数据域与 techniques（deleted / logs / cache / event / queue / task / health）',
    link: '/content/backend/modules/system-data',
  },
  {
    text: 'app 模块族与 shared（demo / error / key / setting / monitor / logger / area / ali）',
    link: '/content/backend/modules/app-shared',
  },
  // 专题指针：权限与安全按安全域重新组织为独立章节；模块页仍是接口细节深潜。
  // 侧栏里单独的「权限与安全」组已提供完整入口，这里不重复挂同一链接。
]

const nav: DefaultTheme.NavItem[] = [
  {
    text: '包含内容',
    activeMatch: '^/(content|component|guide)',
    items: [
      { text: '简介', link: '/content/introduction' },
      { text: '内容总览', link: '/content' },
      { text: '架构', link: '/content/monorepo/' },
      { text: 'ADR', link: '/content/adr/' },
      { text: '后端', link: '/content/backend/' },
      { text: '前端', link: '/content/frontend/introduction' },
      { text: '共享能力', link: '/content/shared/' },
      { text: '路线图', link: '/content/roadmap/' },
      { text: '计划总览', link: '/content/plans/' },
      { text: '评审总览', link: '/content/review/' },
      { text: '行业调研', link: '/content/industry-research/' },
      { text: '归档', link: '/content/archive/' },
      { text: '组件文档（legacy 快照）', link: '/component/' },
      { text: '旧版指南（归档）', link: '/guide/' },
    ],
  },
  {
    // 工程记录：本轮架构收尾的**结论索引**，正文只写结论与证据指针，
    // 过程日志不进文档站；逐批原文与逐条证据已随 收尾归档至 git 历史。
    text: '工程记录',
    activeMatch: '^/content/reports/',
    link: '/content/reports/',
  },
  {
    text: '记录',
    activeMatch: '/record/',
    items: [
      { text: '记录总览', link: '/record/' },
      { text: 'wsl', link: '/record/wsl' },
      { text: '日常记录', link: '/record/daily' },
      { text: '服务器记录', link: '/record/server' },
      { text: '部署记录', link: '/record/deploy' },
      { text: 'docker记录', link: '/record/docker' },
      { text: 'redis记录', link: '/record/redis' },
      { text: 'mongoDB记录', link: '/record/mongo' },
      { text: 'nginx记录', link: '/record/nginx' },
    ],
  },
  {
    text: '公告',
    items: [{ text: '1.0.0', link: '/announcement/v1.0.0' }],
  },
  {
    text: '支持',
    link: '/support',
  },
  {
    text: versionInfo.version,
    items: [
      {
        text: '更新日志',
        link: 'https://github.com/walnut-admin/walnut-admin-client/blob/main/changelog-latest.md',
      },
      { text: '参与贡献', link: 'https://github.com/walnut-admin' },
      { text: 'B站账号', link: 'https://space.bilibili.com/3546944343378671' },
      { text: '个人X账号', link: 'https://x.com/Martin971222' },
    ],
  },
]

const sidebar: DefaultTheme.Sidebar = {
  // 组件文档：`/component/**` 是与 `/content/` **并列的另一棵树**，不共享 sidebar 键。
  // 此前它没有任何 sidebar 条目 ⇒ 42 篇真实组件文档只能手敲 URL 才看得到（违反本站
  // 「新增页面必须登记进 sidebar，否则页面不可达」的规矩）。见架构待办 F9。
  '/component/': [
    {
      text: '组件文档',
      items: [
        {
          text: 'Advanced —— 通用高级组件',
          collapsed: true,
          items: [
            { text: '组件文档总览', link: '/component/' },
            { text: 'ApiSelect', link: '/component/Advanced/apiSelect' },
            { text: 'AreaCascader', link: '/component/Advanced/areaCascader' },
            { text: 'LocaleSelect', link: '/component/Advanced/localeSelect' },
          ],
        },
        {
          text: 'App —— 应用级全局组件',
          collapsed: true,
          items: [
            { text: '权限组件', link: '/component/App/authorize' },
            { text: '暗色模式', link: '/component/App/darkmode' },
            { text: '全屏组件', link: '/component/App/fullscreen' },
            { text: '国际化组件', link: '/component/App/localepicker' },
            { text: '锁屏（AppLock）', link: '/component/App/lock' },
            { text: '开发者设置（AppSettings）', link: '/component/App/settings' },
          ],
        },
        {
          text: 'Extra —— 通用辅助组件',
          collapsed: true,
          items: [
            { text: 'JSON 显示', link: '/component/Extra/JSON' },
            { text: '箭头', link: '/component/Extra/arrow' },
            { text: '翻转卡片', link: '/component/Extra/flipper' },
            { text: '图标选择器', link: '/component/Extra/iconPicker' },
            { text: '提示消息', link: '/component/Extra/message' },
            { text: '滚动条', link: '/component/Extra/scrollbar' },
            { text: '通用标题', link: '/component/Extra/title' },
            { text: '过渡', link: '/component/Extra/transition' },
            { text: '过渡下拉框', link: '/component/Extra/transitionSelect' },
          ],
        },
        {
          text: 'UI —— 原子化基础组件',
          collapsed: true,
          items: [
            { text: '按钮', link: '/component/UI/button' },
            { text: '按钮组', link: '/component/UI/buttonGroup' },
            { text: '卡片', link: '/component/UI/card' },
            { text: '多选框（组）', link: '/component/UI/checkbox' },
            { text: '颜色选择器', link: '/component/UI/colorPicker' },
            { text: '日期选择器', link: '/component/UI/datePicker' },
            { text: '描述', link: '/component/UI/descriptions' },
            { text: '抽屉组件', link: '/component/UI/drawer' },
            { text: '下拉菜单组件', link: '/component/UI/dropdown' },
            { text: '动态标签组件', link: '/component/UI/dynamicTags' },
            { text: '表单', link: '/component/UI/form' },
            { text: '图标', link: '/component/UI/icon' },
            { text: '图标按钮组件', link: '/component/UI/iconButton' },
            { text: '输入框组件', link: '/component/UI/input' },
            { text: '数字输入框', link: '/component/UI/inputNumber' },
            { text: '模态框组件', link: '/component/UI/modal' },
            { text: '单选框（组）', link: '/component/UI/radio' },
            { text: '下拉框', link: '/component/UI/select' },
            { text: '开关', link: '/component/UI/switch' },
            { text: '表格', link: '/component/UI/table' },
            { text: '时间选择器', link: '/component/UI/timePicker' },
          ],
        },
        {
          text: 'Vendor —— 第三方依赖组件',
          collapsed: true,
          items: [
            { text: '头像裁剪上传', link: '/component/Vendor/AvatarUpload' },
            { text: '代码编辑器', link: '/component/Vendor/CodeMirror' },
            { text: '图片裁剪', link: '/component/Vendor/Cropper' },
            { text: '图表', link: '/component/Vendor/Echarts' },
            { text: '坐标选择器(TODO)', link: '/component/Vendor/LocationPicker' },
            { text: '前端文件直传阿里 OSS', link: '/component/Vendor/OSSUpload' },
            { text: '签名板', link: '/component/Vendor/SignPad' },
            { text: '富文本编辑器', link: '/component/Vendor/Tinymce' },
          ],
        },
      ],
    },
  ],
  '/content/': [
    {
      text: '入门',
      items: [
        { text: '简介', link: '/content/introduction' },
        { text: '内容总览', link: '/content' },
      ],
    },
    {
      text: '架构',
      items: [
        { text: 'Monorepo 架构与设计', link: '/content/monorepo/' },
        { text: 'Monorepo 架构地图', link: '/content/monorepo/architecture' },
        { text: '术语表', link: '/content/monorepo/glossary' },
        { text: 'TypeScript 配置', link: '/content/monorepo/typescript' },
        { text: 'ESLint 配置', link: '/content/monorepo/eslint' },
        { text: '注释规范', link: '/content/monorepo/comment-conventions' },
        { text: '文档规范（写之前先看这一页）', link: '/content/monorepo/doc-conventions' },
        { text: 'package.json & Scripts', link: '/content/monorepo/package-scripts' },
        { text: 'pnpm Catalog', link: '/content/monorepo/pnpm-catalog' },
        { text: 'pnpm-workspace.yaml 配置详解', link: '/content/monorepo/pnpm-workspace-config' },
        { text: 'Turbo', link: '/content/monorepo/turbo' },
        {
          text: 'Turborepo 缓存边界（实测判据表）',
          link: '/content/monorepo/turbo-cache-boundary',
        },
        { text: 'Syncpack 依赖版本一致性', link: '/content/monorepo/syncpack' },
        {
          text: '依赖安全治理：三档处置、门禁与对账',
          link: '/content/monorepo/dependency-security',
        },
        { text: '发布 & 发版指南', link: '/content/monorepo/release' },
        { text: 'CI/CD 与容器构建', link: '/content/monorepo/ci-cd' },
        { text: 'Knip：死代码与无用依赖检测', link: '/content/monorepo/knip' },
        { text: '环境变量加密管理', link: '/content/monorepo/env-management' },
        { text: 'Worktree 环境初始化', link: '/content/monorepo/worktree' },
        {
          text: '三端闭环验证手册（Web / Desktop / 小程序）',
          link: '/content/monorepo/three-end-closed-loop-verification',
        },
        {
          text: '四端基线截图与关键节点图库',
          link: '/content/monorepo/four-end-screenshot-gallery',
        },
        {
          text: '四端演示视频（Web / Desktop / 小程序 / Mobile）',
          link: '/content/monorepo/four-end-video-demos',
        },
        {
          text: 'Round5 四 SDK 独立审计与加固摘要',
          link: '/content/monorepo/sdk-audit-round5',
        },
        {
          text: 'Round6 实现摘要（native RSA / exportKey / realm / storage / error）',
          link: '/content/monorepo/round6-native-rsa-exportkey',
        },
        {
          text: 'Round7 实现摘要（Sign v2 / ticket / 响应签 / R2-B / 退役）',
          link: '/content/monorepo/round7-signing-hardening',
        },
        {
          text: 'Round7 四端流程媒体（小程序 DevTools 实录）',
          link: '/content/monorepo/round7-flow-media',
        },
        { text: '与参考仓 Z 的基建交叉对比', link: '/content/monorepo/reference-repo-comparison' },
        { text: '架构待办事项', link: '/content/monorepo/architecture-todo' },
        {
          text: '　⤷ 搁置（等条件成熟）',
          link: '/content/monorepo/architecture-todo#搁置-等条件成熟',
        },
        {
          text: '　⤷ 未裁决（等你一句话）',
          link: '/content/monorepo/architecture-todo#未裁决-等你一句话',
        },
      ],
    },
    {
      text: '架构决策记录 (ADR)',
      // ADR 条目多，默认展开会把侧栏撑满；收起后仍保留索引与全部链接，点组标题即可展开。
      collapsed: true,
      items: [
        { text: 'ADR 索引', link: '/content/adr/' },
        { text: '0001 包命名', link: '/content/adr/0001-package-naming' },
        { text: '0002 双模式消费', link: '/content/adr/0002-dual-mode-consumption' },
        { text: '0003 无默认环境值', link: '/content/adr/0003-no-env-defaults' },
        { text: '0004 直接契约消费', link: '/content/adr/0004-direct-contract-consumption' },
        { text: '0005 JIT vs 构建', link: '/content/adr/0005-jit-vs-build' },
        { text: '0006 运行时 API 分离', link: '/content/adr/0006-runtime-api-separation' },
        { text: '0007 后端不参与 workspace', link: '/content/adr/0007-backend-libs-not-workspace' },
        {
          text: '0008 统一版本独立部署',
          link: '/content/adr/0008-unified-versioning-separate-deploy',
        },
        { text: '0009 CI 质量门禁', link: '/content/adr/0009-ci-quality-gates' },
        {
          text: '0010 不用 TS Project References',
          link: '/content/adr/0010-no-ts-project-references',
        },
        { text: '0011 依赖治理与发布', link: '/content/adr/0011-dependency-governance-release' },
        { text: '0012 前后端工具链分歧', link: '/content/adr/0012-toolchain-divergence' },
        { text: '0013 Barrel Export 策略', link: '/content/adr/0013-barrel-exports-policy' },
        { text: '0014 ESLint 配置策略', link: '/content/adr/0014-eslint-config-strategy' },
        { text: '0015 测试策略', link: '/content/adr/0015-testing-strategy' },
        { text: '0016 验证策略', link: '/content/adr/0016-validation-strategy' },
        { text: '0017 包重组', link: '/content/adr/0017-package-reorganization' },
        { text: '0018 Git 钩子迁 lefthook', link: '/content/adr/0018-git-hooks-lefthook' },
        {
          text: '0019 tsconfig 预设与无 .mjs',
          link: '/content/adr/0019-tsconfig-presets-and-no-mjs',
        },
        { text: '0020 移除 auto-import', link: '/content/adr/0020-remove-unplugin-auto-import' },
        { text: '0021 MongoDB 迁 PostgreSQL', link: '/content/adr/0021-postgresql-migration' },
        {
          text: '0022 领域 lib 分层与组合根',
          link: '/content/adr/0022-backend-lib-layering-and-composition-roots',
        },
        {
          text: '0023 契约上收与路由门禁',
          link: '/content/adr/0023-contract-uplift-and-route-parity-gates',
        },
        {
          text: '0024 健康探针 liveness/readiness',
          link: '/content/adr/0024-health-probes-liveness-readiness-separation',
        },
        {
          text: '0025 定时任务锁与 bootstrap 归属',
          link: '/content/adr/0025-cron-single-instance-lock-and-bootstrap-ownership',
        },
        {
          text: '0026 签名原文跨端统一',
          link: '/content/adr/0026-shared-sign-raw-across-frontend-and-backend',
        },
        {
          text: '0027 数据权限行级设计',
          link: '/content/adr/0027-data-scope-row-level-six-tier-and-rls',
        },
        {
          text: '0028 tooling 提升为顶层目录组',
          link: '/content/adr/0028-top-level-tooling-directory',
        },
        { text: '0029 命令表与统一入口', link: '/content/adr/0029-command-table-and-entry' },
        {
          text: '0030 admin 构建配置抽出为 tooling 包',
          link: '/content/adr/0030-admin-build-config-as-tooling-package',
        },
        {
          text: '0031 工具链 Rust 化',
          link: '/content/adr/0031-rust-toolchain-migration',
        },
        {
          text: '0032 后端 tsconfig 单真源',
          link: '/content/adr/0032-backend-tsconfig-single-source-and-build-assertions',
        },
        { text: '0033 server ESM 迁移', link: '/content/adr/0033-server-esm-migration' },
        { text: '0034 UI 包分批重建', link: '/content/adr/0034-ui-package-phased-rebuild' },
        {
          text: '0035 platform-any 纯度准入',
          link: '/content/adr/0035-platform-any-purity-admission',
        },
        {
          text: '0036 契约上收 C1/C2/C4',
          link: '/content/adr/0036-contract-uplift-cipher-uuid-separator',
        },
        {
          text: '0037 组件下沉判据',
          link: '/content/adr/0037-component-sinking-criteria',
        },
        {
          text: '0038 值转换下沉组件边界',
          link: '/content/adr/0038-value-conversion-in-component-boundary',
        },
        {
          text: '0039 多端客户端选型',
          link: '/content/adr/0039-multi-end-client-selection',
        },
        {
          text: '0040 桌面壳 loopback 集成',
          link: '/content/adr/0040-desktop-shell-loopback-integration',
        },
        {
          text: '0041 @walnut/http 上收',
          link: '/content/adr/0041-http-uplift-to-platform-any',
        },
        {
          text: '0042 桌面固定端口与设备密钥',
          link: '/content/adr/0042-desktop-quick-login-fixed-port-device-key',
        },
        {
          text: '0043 realm 能力矩阵与统一 OPAQUE',
          link: '/content/adr/0043-auth-realm-capability-unification-and-unified-opaque',
        },
        {
          text: '0044 原生 CAP 与小程序 WX 门禁',
          link: '/content/adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate',
        },
        {
          text: '0045 内部策略中心演进',
          link: '/content/adr/0045-internal-typed-policy-center-evolution',
        },
        {
          text: '0046 后端 env 治理',
          link: '/content/adr/0046-backend-env-config-governance',
        },
        {
          text: '0047 多实例就绪与共享状态',
          link: '/content/adr/0047-auth-multi-instance-readiness-shared-state',
        },
        {
          text: '0048 TOTP 恢复与 app 互联 / MFA',
          link: '/content/adr/0048-totp-recovery-replay-and-app-realm-linking-mfa',
        },
        {
          text: '0049 桌面 loopback 渐进增强与诊断',
          link: '/content/adr/0049-desktop-loopback-progressive-enhancement-diagnostics',
        },
        {
          text: '0050 数据库数据平面与 Demo ↔ Prod 同步',
          link: '/content/adr/0050-database-data-planes-demo-prod-sync',
        },
        {
          text: '0051 客户端 SDK 下沉边界',
          link: '/content/adr/0051-client-sdk-auth-and-logging-boundaries',
        },
        {
          text: '0052 业务请求层与 business 目录组',
          link: '/content/adr/0052-client-business-request-layer-and-business-group',
        },
        {
          text: '0053 客户端 SDK 四包与会话 / 密钥策略',
          link: '/content/adr/0053-client-sdk-four-packages-and-session-key-policies',
        },
        {
          text: '0054 请求签名 v2 与设备证明方向',
          link: '/content/adr/0054-request-signing-hardening-v2-and-device-proof',
        },
        { text: 'Zod vs class-validator 评估', link: '/content/adr/zod-evaluation' },
      ],
    },
    {
      text: '后端',
      items: backendContent,
    },
    {
      // 权限与安全专题：按安全域重新组织认证/令牌/MFA/请求安全/授权/数据权限/审计，
      // 每页固定「职责 → 表与缓存 → 接口 → 流程图 → 失败模式 → 测试 → ADR/计划」结构。
      text: '权限与安全',
      items: [
        { text: '权限与安全', link: '/content/backend/permissions/' },
        { text: '登录与账号域', link: '/content/backend/permissions/login-account' },
        { text: 'Token 与会话', link: '/content/backend/permissions/token-session' },
        { text: '认证与权限错误码目录', link: '/content/backend/permissions/error-codes' },
        { text: '四端错误码决策矩阵', link: '/content/backend/permissions/error-code-matrix' },
        {
          text: '数据库与接口变更：多端认证改造到底改了什么',
          link: '/content/backend/permissions/database-and-api-changes',
        },
        { text: 'MFA', link: '/content/backend/permissions/mfa' },
        { text: '设备与请求安全', link: '/content/backend/permissions/request-security' },
        { text: '授权', link: '/content/backend/permissions/authorization' },
        { text: '数据权限', link: '/content/backend/permissions/data-scope' },
        { text: '审计与指标', link: '/content/backend/permissions/audit-metrics' },
        { text: '认证运维 Runbook', link: '/content/backend/permissions/runbook' },
        {
          text: '测试与故障排查',
          link: '/content/backend/permissions/testing-troubleshooting',
        },
      ],
    },
    {
      text: '前端',
      items: frontendContent,
    },
    {
      text: '共享能力',
      items: [
        { text: '共享能力总览', link: '/content/shared/' },
        { text: '介绍', link: '/content/shared/introduction' },
        { text: '设备追踪', link: '/content/shared/device' },
        { text: 'Cap.js 简易人机验证', link: '/content/shared/capjs' },
        { text: '接口签名安全防护', link: '/content/shared/sign' },
        { text: '请求签名 SDK', link: '/content/shared/sign-sdk' },
        { text: '四端签名与加密覆盖矩阵', link: '/content/shared/sign-four-end-coverage' },
        { text: 'OPAQUE 认证', link: '/content/shared/opaque' },
        {
          text: 'Shared 文档编写规范',
          link: '/content/shared/WRITING_GUIDE',
        },
      ],
    },
    {
      text: '多端与路线图',
      items: [
        { text: '路线图总览（共享大纲）', link: '/content/roadmap/' },
        { text: '权限与认证（Auth）路线图', link: '/content/roadmap/auth' },
        { text: '浏览器端（admin-web）路线图', link: '/content/roadmap/admin-web' },
        { text: '桌面端（desktop）路线图', link: '/content/roadmap/desktop' },
        { text: '移动端（mobile-app）路线图', link: '/content/roadmap/mobile-app' },
        { text: '小程序（miniapp）路线图', link: '/content/roadmap/miniapp' },
        { text: '四端客户端 JSSDK 路线图', link: '/content/roadmap/client-sdk' },
        { text: '日志与可观测 SDK 路线图', link: '/content/roadmap/logging-sdk' },
      ],
    },
    {
      // 计划与设计：活跃的设计真源 / 路线图与已完结的实施计划（自仓库根 docs/plans/
      // 迁入）。每篇篇头有状态与后续演进指向；已完全闭环、仅作历史留痕的过程文档归「归档」段；本段的「已完结」篇仍是当前设计真源。
      // 默认收起：先露「计划总览」入口，避免首屏可见条目过多。
      text: '计划与设计',
      collapsed: true,
      items: [
        { text: '计划总览', link: '/content/plans/' },
        { text: '数据权限行级设计', link: '/content/plans/data-scope-design' },
        { text: '数据权限 Phase 2-3 计划', link: '/content/plans/data-scope-phase2-3-plan' },
        { text: '数据权限整改计划', link: '/content/plans/data-scope-remediation-plan' },
        {
          text: '后端多端认证与权限升级计划',
          link: '/content/plans/auth-multi-client-upgrade-plan',
        },
        {
          text: 'Auth R1 生产化收口实施计划',
          link: '/content/plans/auth-r1-production-hardening-plan',
        },
        {
          text: 'Auth R2 授权与策略管理计划',
          link: '/content/plans/auth-r2-policy-management-plan',
        },
        {
          text: 'Auth R3 运维观测与多实例计划',
          link: '/content/plans/auth-r3-multi-instance-observability-plan',
        },
        {
          text: 'Auth 多实例就绪评估清单（2026-12-16）',
          link: '/content/plans/auth-multi-instance-readiness',
        },
        {
          text: 'Auth realm 隔离与能力矩阵统一设计（2026-12-16）',
          link: '/content/plans/auth-realm-capability-unification-plan',
        },
        {
          text: 'app_setting ↔ Policy Center 配置迁移计划（2026-12-16）',
          link: '/content/plans/auth-config-policy-center-migration-plan',
        },
        {
          text: '后端 env / config 治理专项计划（2026-12-16）',
          link: '/content/plans/backend-env-config-governance-plan',
        },
        {
          text: '小程序 WXWebAssembly CAP / OPAQUE spike（2026-12-16）',
          link: '/content/plans/miniapp-wxwebassembly-cap-opaque-spike',
        },
        {
          text: '移动端真机验收清单（2026-12-16）',
          link: '/content/plans/mobile-app-real-device-acceptance-checklist',
        },
        {
          text: '小程序微信 Auth 子模块实施计划',
          link: '/content/plans/auth-miniapp-wechat-plan',
        },
        {
          text: 'App realm 登录（密码 + 手机/邮箱 OTP）计划',
          link: '/content/plans/auth-app-realm-otp-plan',
        },
        {
          text: '账号定 realm（K7）计划（2026-12-13）',
          link: '/content/plans/auth-realm-from-account-plan',
        },
        {
          text: 'Auth 内核重构计划 K0–K6',
          link: '/content/plans/auth-kernel-refactor-plan',
        },
        {
          text: 'Auth 全链路交付路线图（2026-12-12）',
          link: '/content/plans/auth-full-chain-delivery-roadmap',
        },
        {
          text: 'Auth 权限模块夜间审计计划（2026-12-15）',
          link: '/content/plans/auth-module-audit-plan',
        },
        {
          text: 'Auth 权限模块审计遗留台账（2026-12-15）',
          link: '/content/plans/auth-module-audit-2026-12-15-ledger',
        },
        {
          text: 'Auth 权限模块审计决策记录（2026-12-15）',
          link: '/content/plans/auth-module-audit-2026-12-15-decisions',
        },
        {
          text: 'Auth 权限模块审计最终收口计划（2026-12-17）',
          link: '/content/plans/auth-permission-audit-final-closure-plan',
        },
        {
          text: '存储 / 加密 / 密钥 SDK 调研结论与实施计划',
          link: '/content/plans/storage-crypto-sdk-plan',
        },
        {
          text: '请求签名加固与 Sign v2 简化目标计划（2026-12-19）',
          link: '/content/plans/request-signing-hardening-plan',
        },
        {
          text: '四端 SDK 架构与 Sign v2 数据流（2026-12-20）',
          link: '/content/plans/request-signing-architecture',
        },
        {
          text: '请求签名 P1/P2 与长期路线（2026-12-20）',
          link: '/content/plans/request-signing-p1-p2-longterm-plan',
        },
        {
          text: 'DPoP（RFC 9449）采纳计划（2026-12-21 待决定）',
          link: '/content/plans/dpop-rfc9449-adoption-plan',
        },
        {
          text: 'RFC 9421 HTTP Message Signatures 迁移计划（2026-12-20）',
          link: '/content/plans/rfc9421-http-message-signatures-migration-plan',
        },
        {
          text: 'F-09 大文件清单与 @Optional 边界',
          link: '/content/plans/f09-large-files-inventory',
        },
        {
          text: 'Auth 全链路执行清单（2026-12-12）',
          link: '/content/plans/auth-full-chain-execution-plan',
        },
        {
          text: 'Auth 模块组织与文档体系梳理计划',
          link: '/content/plans/auth-module-organization-docs-plan',
        },
        {
          text: '微信生态接入现状评估（2026-12）',
          link: '/content/plans/wechat-ecosystem-integration-assessment',
        },
        { text: '微信生态接入路线图（2026-12）', link: '/content/plans/wechat-ecosystem-roadmap' },
        {
          text: '自建扫码/设备发现仓库评估（2026-12）',
          link: '/content/plans/self-built-qr-device-login-repo-assessment',
        },
        {
          text: '自建扫码 + 本机桌面端一键登录计划（2026-12）',
          link: '/content/plans/self-built-qr-device-login-plan',
        },
        { text: 'PostgreSQL 迁移 Phase 2', link: '/content/plans/postgres-migration-phase2' },
        {
          text: 'PostgreSQL 迁移 Phase 3 计划',
          link: '/content/plans/postgres-migration-phase3-plan',
        },
        { text: '现代化路线图', link: '/content/plans/modernization-roadmap' },
        { text: 'libs 解耦残留与后续', link: '/content/plans/libs-decoupling-residuals' },
        { text: 'Package 下沉提案', link: '/content/plans/package-sinking-proposal' },
        { text: 'Package 抽离实施计划', link: '/content/plans/package-extraction-plan' },
        { text: 'mobile-app / miniapp 实施计划', link: '/content/plans/mobile-miniapp-plan' },
        { text: '小程序（miniapp）路线图', link: '/content/plans/miniapp-roadmap' },
        { text: '夜间任务留痕（Overnight Worklog）', link: '/content/plans/overnight-worklog' },
        { text: '桌面端壳实施计划', link: '/content/plans/desktop-app-plan' },
        { text: 'HOC 包实施计划', link: '/content/plans/hoc-package-plan' },
        { text: 'M1 @walnut/ui 建包细致计划', link: '/content/plans/ui-package-m1-plan' },
        { text: 'UI 层级架构计划', link: '/content/plans/ui-layer-architecture-plan' },
        { text: '中期 M3-M7 实施计划', link: '/content/plans/mid-term-m3-m7-plan' },
        { text: 'tooling 收束与根脚本改造计划', link: '/content/plans/tooling-restructure-plan' },
        { text: 'E2E 沙盒测试计划', link: '/content/plans/e2e-sandbox-plan' },
        { text: 'apps/e2e 改造优化方案', link: '/content/plans/e2e-optimization-plan' },
        { text: 'Rust 化工具链迁移计划', link: '/content/plans/rust-toolchain-migration-plan' },
        {
          text: 'Rust 化工具链迁移执行计划',
          link: '/content/plans/rust-toolchain-migration-execution',
        },
        {
          text: '测试基建 Rust 化计划',
          link: '/content/plans/testing-infrastructure-rust-plan',
        },
        { text: '前后端契约收口计划', link: '/content/plans/contract-completion-plan' },
        { text: '依赖安全整改计划', link: '/content/plans/dependency-security-remediation-plan' },
        {
          text: '依赖安全长期治理计划',
          link: '/content/plans/dependency-security-longterm-plan',
        },
      ],
    },
    {
      // 评审（自 `apps/server/review/` 迁入）：与 ADR 同一条口径 —— md 一律住文档站，
      // 不为任何目录做门禁特例。正文是评审当时的快照，未追改；现状看 ADR 0022 与各专题文档。
      text: '评审',
      items: [
        { text: '评审总览', link: '/content/review/' },
        { text: '评审汇总（FINDINGS）', link: '/content/review/backend/' },
        { text: '接口清单（API Catalog）', link: '/content/review/backend/api-catalog' },
        { text: '接口文档注解审查（DOC）', link: '/content/review/backend/api-docs-findings' },
        { text: '架构与模块构成（ARCH）', link: '/content/review/backend/architecture' },
        { text: '代码质量（CQ）', link: '/content/review/backend/code-quality' },
        { text: '安全审查（SEC）', link: '/content/review/backend/security' },
        { text: '认证与权限专项（AUTHZ）', link: '/content/review/backend/auth-permission-audit' },
        {
          text: '认证与权限复审（2026-12-11 快照）',
          link: '/content/review/backend/auth-audit-2026-12-11',
        },
        {
          text: 'Auth 判定点架构测绘（2026-12-12）',
          link: '/content/review/backend/auth-enforcement-architecture-review',
        },
        {
          text: 'Auth 权限模块全量审计与复审（2026-12-15 快照）',
          link: '/content/review/backend/auth-module-audit-2026-12-15',
        },
        {
          text: '认证权限反复 review 的根因',
          link: '/content/review/backend/auth-repeated-findings-root-cause',
        },
      ],
    },
    {
      // 工程记录：本轮架构收尾的结论索引与执行摘要。原始证据不进文档站
      // （已随收尾归档至 git 历史）；对应的调研快照见下方「后端架构调研（归档）」。
      text: '工程记录',
      items: [
        { text: '工程记录', link: '/content/reports/' },
        { text: '需要拍板的', link: '/content/reports/decisions' },
        { text: '批次执行记录', link: '/content/reports/batches' },
        {
          text: 'Auth 权限模块审计实施报告（2026-12-15）',
          link: '/content/reports/auth-module-audit-2026-12-15-implementation',
        },
      ],
    },
    {
      text: '行业调研',
      // 调研是冻结语料，数量多且不是日常入口；默认收起，索引仍排在首位。
      collapsed: true,
      items: [
        { text: '行业调研', link: '/content/industry-research/' },
        {
          text: 'TypeScript 配置策略',
          link: '/content/industry-research/01-typescript-configuration',
        },
        { text: 'ESLint 与代码质量', link: '/content/industry-research/02-eslint-configuration' },
        { text: 'CI/CD 流水线设计', link: '/content/industry-research/03-ci-cd-pipeline' },
        { text: '测试体系', link: '/content/industry-research/04-testing-strategy' },
        { text: 'Package Scripts 与 Turbo', link: '/content/industry-research/05-package-scripts' },
        {
          text: '版本管理与发布日志',
          link: '/content/industry-research/06-versioning-and-changelog',
        },
        {
          text: 'Vue3 + NestJS 全栈架构',
          link: '/content/industry-research/07-fullstack-architecture',
        },
        { text: 'E2E 与沙盒测试', link: '/content/industry-research/08-e2e-and-sandbox-testing' },
        {
          text: 'Rust 化工具链迁移评估',
          link: '/content/industry-research/rust-toolchain-migration-assessment',
        },
        {
          text: '测试基建 Rust 化评估',
          link: '/content/industry-research/testing-infrastructure-rust-assessment',
        },
        {
          text: '前后端契约方案评估',
          link: '/content/industry-research/frontend-backend-contract-assessment',
        },
        {
          text: 'Package 抽离调研（2026-12）',
          link: '/content/industry-research/package-extraction-research',
        },
        {
          text: 'mobile-app / miniapp 选型调研（2026-12）',
          link: '/content/industry-research/mobile-miniapp-selection-research',
        },
        {
          text: 'i18n 跨端拆包调研（2026-12）',
          link: '/content/industry-research/i18n-cross-end-research',
        },
        {
          text: '桌面端壳选型调研（2026-12）',
          link: '/content/industry-research/desktop-shell-research',
        },
        {
          text: '依赖安全治理调研（2026-12）',
          link: '/content/industry-research/dependency-security-governance-research',
        },
        {
          text: '小程序账号登录方案调研（2026-12）',
          link: '/content/industry-research/miniapp-login-research',
        },
        {
          text: '小程序动态菜单与路由构建调研（2026-12）',
          link: '/content/industry-research/miniapp-dynamic-menu-research',
        },
        {
          text: 'Sa-Token 与多端认证权限调研（2026-12）',
          link: '/content/industry-research/sa-token-auth-system-research',
        },
        {
          text: '多账号域/端类型/会话/授权收口调研（2026-12）',
          link: '/content/industry-research/auth-enforcement-architecture-research',
        },
        {
          text: 'Auth 权限模块架构与加固调研（2026-12-15）',
          link: '/content/industry-research/auth-module-architecture-research-2026-12-15',
        },
        {
          text: 'Auth 策略引擎与策略中心调研（2026-12-16）',
          link: '/content/industry-research/auth-policy-engine-research-2026-12-16',
        },
        {
          text: 'Auth 记住我 / 口令留存调研（2026-12-16）',
          link: '/content/industry-research/auth-remember-me-credential-storage-research-2026-12-16',
        },
        {
          text: 'Auth 收口决策调研（2026-12-17）',
          link: '/content/industry-research/auth-closure-decisions-research-2026-12-17',
        },
        {
          text: '微信小程序快捷登录最新调研（2026-12）',
          link: '/content/industry-research/wechat-miniapp-login-latest-research',
        },
        {
          text: 'Web/PC 微信快捷登录与二维码调研（2026-12，历史）',
          link: '/content/industry-research/wechat-web-pc-qr-login-research',
        },
        {
          text: '自建扫码登录调研（2026-12）',
          link: '/content/industry-research/self-built-qr-login-research',
        },
        {
          text: 'Web 发现本机桌面端一键登录调研（2026-12）',
          link: '/content/industry-research/nearby-device-one-click-login-research',
        },
        {
          text: '小程序无 WASM 密码登录调研（2026-12）',
          link: '/content/industry-research/miniapp-password-login-without-wasm-research',
        },
        {
          text: '扫码抗截图 / 抗翻拍调研（2026-12）',
          link: '/content/industry-research/qr-screenshot-photo-protection-research',
        },
        {
          text: '存储 / 加密 / 密钥 SDK 行业调研（2026-12-19）',
          link: '/content/industry-research/storage-crypto-sdk-research',
        },
        {
          text: 'Electron 体积与运行时选型调研（2026-12-19）',
          link: '/content/industry-research/electron-size-and-runtime-research-2026-12-19',
        },
        {
          text: '移动端一号码与指纹调研（2026-12-19）',
          link: '/content/industry-research/mobile-number-auth-and-biometric-research-2026-12-19',
        },
        {
          text: '请求签名与反爬行业调研（2026-12-19）',
          link: '/content/industry-research/request-signing-and-anti-abuse-research-2026-12-19',
        },
        {
          text: 'DPoP（RFC 9449）调研（2026-12-20）',
          link: '/content/industry-research/dpop-rfc9449-research-2026-12-20',
        },
        {
          text: 'RFC 9421 HTTP Message Signatures 调研（2026-12-20）',
          link: '/content/industry-research/rfc9421-http-message-signatures-research-2026-12-20',
        },
        {
          text: '开源自托管反滥用调研（2026-12-20）',
          link: '/content/industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20',
        },
      ],
    },
    {
      text: '后端架构调研（归档）',
      items: [
        { text: '调研索引与总览', link: '/content/industry-research/backend-architecture-review/' },
        {
          text: '跨批核对',
          link: '/content/industry-research/backend-architecture-review/06-cross-check',
        },
        {
          text: '6 条决策记录',
          link: '/content/industry-research/backend-architecture-review/07-decisions',
        },
        {
          text: '建议方案',
          link: '/content/industry-research/backend-architecture-review/08-recommended-plan',
        },
        {
          text: '调研摘要',
          link: '/content/industry-research/backend-architecture-review/09-research-summaries',
        },
        {
          text: '实施计划（5 批 × 3 轮）',
          link: '/content/industry-research/backend-architecture-review/10-implementation-plan',
        },
      ],
    },
    {
      text: '归档：设计 / 计划 / 评审',
      items: [
        { text: '归档：设计 / 计划 / 评审', link: '/content/archive/' },
        {
          text: '2026-07-26 内部 lib 抽取建议',
          link: '/content/archive/2026-07-26-lib-extraction-recommendations',
        },
        {
          text: '2026-08-08 全容器化部署设计',
          link: '/content/archive/2026-08-08-dockerized-deployment-design',
        },
        {
          text: '2026-08-08 全容器化部署实施计划',
          link: '/content/archive/2026-08-08-dockerized-deployment-plan',
        },
        {
          text: '2026-09-21 CI/CD 重构实施记录',
          link: '/content/archive/2026-09-21-ci-cd-pipeline-plan',
        },
        { text: '2026-09-21 架构 Review', link: '/content/archive/2026-09-21-architecture-review' },
        {
          text: '2026-09-21 行业调研审计',
          link: '/content/archive/2026-09-21-industry-research-audit',
        },
        {
          text: '2026-09-21 pnpm 12 迁移计划',
          link: '/content/archive/2026-09-21-pnpm12-and-hoist-migration-plan',
        },
        {
          text: '2026-09-24 架构待办的历史',
          link: '/content/archive/2026-09-24-architecture-ledger-history',
        },
      ],
    },
  ],

  // 旧版指南：多仓合并前的入门 / 深入文档。页面本身不可删（历史参考），
  // 但统一按「归档」定位，入口页负责把读者送回现行文档。
  '/guide/': [
    {
      text: '旧版指南（归档）',
      items: [
        { text: '指南总览', link: '/guide/' },
        { text: '旧版简介', link: '/guide/introduction' },
        { text: '旧版开始', link: '/guide/start' },
        { text: '项目配置', link: '/guide/configuration' },
        { text: '项目规范（旧版）', link: '/guide/lint' },
        {
          text: '深入（历史实现）',
          collapsed: true,
          items: [
            { text: '配置', link: '/guide/deep/config' },
            { text: '图标', link: '/guide/deep/icon' },
            { text: '菜单', link: '/guide/deep/menu' },
            { text: '权限', link: '/guide/deep/permission' },
            { text: '路由', link: '/guide/deep/route' },
            { text: '状态管理', link: '/guide/deep/state' },
            { text: '选项卡', link: '/guide/deep/tab' },
          ],
        },
      ],
    },
  ],

  '/record/': [
    {
      text: '记录',
      items: [
        { text: '记录总览', link: '/record/' },
        { text: 'wsl', link: '/record/wsl' },
        { text: '日常记录', link: '/record/daily' },
        { text: '服务器记录', link: '/record/server' },
        { text: '部署记录', link: '/record/deploy' },
        { text: 'docker记录', link: '/record/docker' },
        { text: 'redis记录', link: '/record/redis' },
        { text: 'mongoDB记录', link: '/record/mongo' },
        { text: 'nginx记录', link: '/record/nginx' },
      ],
    },
  ],
}

export const search: { [key: string]: SearchConfig } = {
  root: {
    btnPlaceholder: '搜索',
    placeholder: '搜索文档',
    emptyText: '空空如也',
    heading: '共: {{searchResult}} 条结果',
    showDate: false,
    customSearchQuery: chineseSearchOptimize,
  },
}

export const zh = defineConfig({
  lang: 'zh-Hans',
  description: '核桃仁中后台全栈模板文档，仍在编写中。。。',

  themeConfig: {
    nav,
    sidebar,

    search: {
      provider: 'local',
    },

    editLink: {
      pattern: 'https://github.com/walnut-admin/walnut-admin-doc/tree/main/src/:path',
      text: '在 GitHub 上编辑此页面',
    },

    footer: {
      message: '基于 MIT 许可发布',
      copyright: `版权所有 © 2019-${new Date().getFullYear()} 赵成林`,
    },

    docFooter: {
      prev: '上一页',
      next: '下一页',
    },

    outline: {
      label: '页面导航',
    },

    lastUpdated: {
      text: '最后更新于',
      formatOptions: {
        dateStyle: 'short',
        timeStyle: 'medium',
      },
    },

    langMenuLabel: '多语言',
    returnToTopLabel: '回到顶部',
    sidebarMenuLabel: '菜单',
    darkModeSwitchLabel: '主题',
    lightModeSwitchTitle: '切换到浅色模式',
    darkModeSwitchTitle: '切换到深色模式',
  },
})
