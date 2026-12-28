import type { DefaultTheme } from 'vitepress'
import type { SearchConfig } from 'vitepress-plugin-pagefind'
import { defineConfig } from 'vitepress'
import { chineseSearchOptimize } from 'vitepress-plugin-pagefind'

import docsPackage from '../../package.json'

// 版本号直接取 docs 包版本（fixed 组随 release 自动 bump），不再维护单独的 version.json。
const DOCS_VERSION = `v${docsPackage.version}`
const GITHUB_CHANGELOG_URL =
  'https://github.com/walnut-admin/walnut-admin/blob/main/changelog-latest.md'

/**
 * 导航 / 侧栏布局（Round14 重构）：
 * - 顶栏按章节拆成轻量下拉；每个下拉首项是总览入口，所有条目都有有效 link。
 * - 侧栏用 VitePress 多 sidebar（最长前缀匹配）：每个章节只显示自己的导航，不再整站堆叠。
 * - 公告页保留（`/announcement/v1.0.0`，仍进搜索与 sitemap），但顶栏先不放入口。
 * - 新增页面仍必须在对应章节的 sidebar 登记（或由可达的章节 index 收录）。
 */

type SidebarItem = DefaultTheme.SidebarItem

// ── ADR：57 项按编号熔成两组折叠清单，避免任何页面侧栏一次铺开 ─────────────

const ADR_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ['0001-package-naming', '0001 包命名'],
  ['0002-dual-mode-consumption', '0002 双模式消费'],
  ['0003-no-env-defaults', '0003 无默认环境值'],
  ['0004-direct-contract-consumption', '0004 直接契约消费'],
  ['0005-jit-vs-build', '0005 JIT vs 构建'],
  ['0006-runtime-api-separation', '0006 运行时 API 分离'],
  ['0007-backend-libs-not-workspace', '0007 后端不参与 workspace'],
  ['0008-unified-versioning-separate-deploy', '0008 统一版本独立部署'],
  ['0009-ci-quality-gates', '0009 CI 质量门禁'],
  ['0010-no-ts-project-references', '0010 不用 TS Project References'],
  ['0011-dependency-governance-release', '0011 依赖治理与发布'],
  ['0012-toolchain-divergence', '0012 前后端工具链分歧'],
  ['0013-barrel-exports-policy', '0013 Barrel Export 策略'],
  ['0014-eslint-config-strategy', '0014 ESLint 配置策略'],
  ['0015-testing-strategy', '0015 测试策略'],
  ['0016-validation-strategy', '0016 验证策略'],
  ['0017-package-reorganization', '0017 包重组'],
  ['0018-git-hooks-lefthook', '0018 Git 钩子迁 lefthook'],
  ['0019-tsconfig-presets-and-no-mjs', '0019 tsconfig 预设与无 .mjs'],
  ['0020-remove-unplugin-auto-import', '0020 移除 auto-import'],
  ['0021-postgresql-migration', '0021 MongoDB 迁 PostgreSQL'],
  ['0022-backend-lib-layering-and-composition-roots', '0022 领域 lib 分层与组合根'],
  ['0023-contract-uplift-and-route-parity-gates', '0023 契约上收与路由门禁'],
  ['0024-health-probes-liveness-readiness-separation', '0024 健康探针 liveness/readiness'],
  ['0025-cron-single-instance-lock-and-bootstrap-ownership', '0025 定时任务锁与 bootstrap 归属'],
  ['0026-shared-sign-raw-across-frontend-and-backend', '0026 签名原文跨端统一'],
  ['0027-data-scope-row-level-six-tier-and-rls', '0027 数据权限行级设计'],
  ['0028-top-level-tooling-directory', '0028 tooling 提升为顶层目录组'],
  ['0029-command-table-and-entry', '0029 命令表与统一入口'],
  ['0030-admin-build-config-as-tooling-package', '0030 admin 构建配置抽出为 tooling 包'],
  ['0031-rust-toolchain-migration', '0031 工具链 Rust 化'],
  ['0032-backend-tsconfig-single-source-and-build-assertions', '0032 后端 tsconfig 单真源'],
  ['0033-server-esm-migration', '0033 server ESM 迁移'],
  ['0034-ui-package-phased-rebuild', '0034 UI 包分批重建'],
  ['0035-platform-any-purity-admission', '0035 platform-any 纯度准入'],
  ['0036-contract-uplift-cipher-uuid-separator', '0036 契约上收 C1/C2/C4'],
  ['0037-component-sinking-criteria', '0037 组件下沉判据'],
  ['0038-value-conversion-in-component-boundary', '0038 值转换下沉组件边界'],
  ['0039-multi-end-client-selection', '0039 多端客户端选型'],
  ['0040-desktop-shell-loopback-integration', '0040 桌面壳 loopback 集成'],
  ['0041-http-uplift-to-platform-any', '0041 @walnut/http 上收'],
  ['0042-desktop-quick-login-fixed-port-device-key', '0042 桌面固定端口与设备密钥'],
  ['0043-auth-capability-matrix-and-unified-opaque', '0043 Auth 能力矩阵与统一 OPAQUE'],
  ['0044-native-cap-strategy-and-miniapp-wxwebassembly-gate', '0044 原生 CAP 与小程序 WX 门禁'],
  ['0045-internal-typed-policy-center-evolution', '0045 内部策略中心演进'],
  ['0046-backend-env-config-governance', '0046 后端 env 治理'],
  ['0047-auth-multi-instance-readiness-shared-state', '0047 多实例就绪与共享状态'],
  ['0048-totp-recovery-replay-and-account-linking-mfa', '0048 TOTP 恢复与账号互联 / MFA'],
  [
    '0049-desktop-loopback-progressive-enhancement-diagnostics',
    '0049 桌面 loopback 渐进增强与诊断',
  ],
  ['0050-database-data-planes-demo-prod-sync', '0050 数据库数据平面与 Demo ↔ Prod 同步'],
  ['0051-client-sdk-auth-and-logging-boundaries', '0051 客户端 SDK 下沉边界'],
  ['0052-client-business-request-layer-and-business-group', '0052 业务请求层与 business 目录组'],
  [
    '0053-client-sdk-four-packages-and-session-key-policies',
    '0053 客户端 SDK 四包与会话 / 密钥策略',
  ],
  ['0054-request-signing-hardening-v2-and-device-proof', '0054 请求签名 v2 与设备证明方向'],
  ['0055-session-p256-v3-request-signing', '0055 每会话 P-256 请求签名与 v3'],
  ['0056-device-identity-sdk', '0056 设备身份 SDK'],
  ['0057-permission-convergence', '0057 权限体系收敛（已取代）'],
  ['0058-package-entrypoints-and-barrel-boundaries', '0058 包入口与子路径边界'],
  [
    '0059-unified-account-role-permission-and-multiclient-access',
    '0059 统一账号—角色—权限与多端准入',
  ],
  ['0060-unified-permission-model-migration-boundaries', '0060 统一权限模型的迁移边界'],
  ['0061-response-signing-default-coverage', '0061 响应签默认覆盖与端无关策略'],
]

const adrNo = (text: string): number => {
  const match = /^(\d{4})\s/.exec(text)
  return match === null ? 0 : Number(match[1])
}
const adrItem = ([slug, text]: readonly [string, string]): SidebarItem => ({
  text,
  link: `/content/adr/${slug}`,
})
const adrFoundation = ADR_ENTRIES.filter(([, text]) => adrNo(text) >= 1 && adrNo(text) <= 38)
const adrMultiEnd = ADR_ENTRIES.filter(([, text]) => adrNo(text) >= 39)
const adrOther = ADR_ENTRIES.filter(([, text]) => adrNo(text) === 0)

// ── 顶栏：按章节拆的轻量下拉 ──────────────────────────────────────────────

const nav: DefaultTheme.NavItem[] = [
  {
    text: '怎么读',
    link: '/content/start/',
  },
  {
    text: '架构',
    activeMatch: '^/content/(monorepo|backend|frontend|shared)/',
    items: [
      { text: '架构总览', link: '/content/monorepo/' },
      { text: 'Monorepo 架构地图', link: '/content/monorepo/architecture' },
      { text: '后端总览', link: '/content/backend/' },
      { text: '前端介绍', link: '/content/frontend/introduction' },
      { text: '共享能力总览', link: '/content/shared/' },
      { text: '术语表', link: '/content/monorepo/glossary' },
    ],
  },
  {
    text: '流程与错误码',
    activeMatch: '^/content/(flows|errors)/',
    items: [
      { text: '流程总览', link: '/content/flows/' },
      { text: '登录认证全流程（三套端）', link: '/content/flows/auth-login' },
      { text: '设备禁用 / 锁定流程', link: '/content/flows/device-banned' },
      { text: '40102 / 40117 / 40119 关键交互', link: '/content/flows/auth-interactions' },
      { text: '错误码总览', link: '/content/errors/' },
      { text: '90 码 × 三套端行为矩阵', link: '/content/errors/matrix' },
      { text: '错误码影像归档', link: '/content/errors/evidence' },
      { text: '证据 · Web toast 全量', link: '/content/errors/evidence-web-toasts' },
      { text: '证据 · v3 自愈与失败面', link: '/content/errors/evidence-v3' },
      { text: '证据 · 四端缺口', link: '/content/errors/evidence-native' },
    ],
  },
  {
    text: '依赖',
    activeMatch: '^/content/dependencies/',
    items: [
      { text: '依赖总览', link: '/content/dependencies/' },
      { text: 'Oxc 与 Rolldown 工具链', link: '/content/dependencies/oxc-rolldown' },
      { text: '依赖升级与验证', link: '/content/dependencies/upgrade' },
      { text: 'pnpm Catalog', link: '/content/monorepo/pnpm-catalog' },
      { text: '依赖安全', link: '/content/dependencies/security/' },
    ],
  },
  {
    text: '测试',
    activeMatch:
      '^/content/testing/|^/content/(monorepo/four-end-|backend/permissions/testing-troubleshooting)',
    items: [
      { text: '测试总览', link: '/content/testing/' },
      { text: '三套端测试架构与边界', link: '/content/testing/architecture' },
      { text: '功能测试（功能域 × 三套端）', link: '/content/testing/functional-testing' },
      { text: '集成测试（API / DB / 真实 server）', link: '/content/testing/integration-testing' },
      { text: 'E2E 测试（Web / Desktop 共用）', link: '/content/testing/e2e-testing' },
      { text: '一推一测试（推送 / PR 门禁）', link: '/content/testing/one-push-one-test' },
      { text: '证据与视频归档', link: '/content/testing/evidence' },
      { text: '验证证据地图与复现手册', link: '/content/testing/verification-evidence' },
      { text: '性能测试（Lighthouse / Perf Kit）', link: '/content/testing/performance-testing' },
    ],
  },
  {
    text: '基础设施',
    activeMatch: '^/content/infrastructure/',
    items: [
      { text: '基础设施总览', link: '/content/infrastructure/' },
      { text: 'CI 流程总览', link: '/content/infrastructure/ci/' },
      { text: '发布（release.yml）', link: '/content/infrastructure/ci/release' },
      { text: '部署（deploy.yml）', link: '/content/infrastructure/ci/deploy' },
    ],
  },
  {
    text: '交付与记录',
    activeMatch:
      '^/content/(reports|roadmap|adr|plans|industry-research|archive)/|^/(component|guide)/',
    items: [
      { text: '报告与证据', link: '/content/reports/' },
      { text: '路线图', link: '/content/roadmap/' },
      { text: 'ADR 索引', link: '/content/adr/' },
      { text: '计划总览', link: '/content/plans/' },
      { text: '行业调研', link: '/content/industry-research/' },
      { text: '归档', link: '/content/archive/' },
      { text: '组件文档（legacy 快照）', link: '/component/' },
      { text: '旧版指南（归档）', link: '/guide/' },
    ],
  },
  {
    text: '记录',
    activeMatch: '^/record/',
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
    text: '支持',
    link: '/support',
  },
  {
    text: DOCS_VERSION,
    items: [
      {
        text: '更新日志',
        link: GITHUB_CHANGELOG_URL,
      },
      { text: '参与贡献', link: 'https://github.com/walnut-admin' },
      { text: 'B站账号', link: 'https://space.bilibili.com/3546944343378671' },
      { text: '个人X账号', link: 'https://x.com/Martin971222' },
    ],
  },
]

// ── 各章节 sidebar ───────────────────────────────────────────────────────

const startSidebar: SidebarItem[] = [
  {
    text: '开始',
    items: [
      { text: '文档怎么读', link: '/content/start/' },
      { text: '文档怎么更新', link: '/content/start/contributing' },
      { text: '文档类型与稳定性', link: '/content/start/doc-types' },
      { text: '文档模板', link: '/content/start/templates' },
    ],
  },
  {
    text: '总览',
    items: [
      { text: '内容总览', link: '/content' },
      { text: '项目简介', link: '/content/introduction' },
    ],
  },
]

const monorepoSidebar: SidebarItem[] = [
  {
    text: '架构总览',
    items: [
      { text: 'Monorepo 架构与设计', link: '/content/monorepo/' },
      { text: 'Monorepo 架构地图', link: '/content/monorepo/architecture' },
      { text: '术语表', link: '/content/monorepo/glossary' },
    ],
  },
  {
    text: '工程配置',
    items: [
      { text: 'TypeScript 配置', link: '/content/monorepo/typescript' },
      { text: 'ESLint 配置', link: '/content/monorepo/eslint' },
      { text: '注释规范', link: '/content/monorepo/comment-conventions' },
      { text: 'package.json & Scripts', link: '/content/monorepo/package-scripts' },
      { text: 'pnpm Catalog', link: '/content/monorepo/pnpm-catalog' },
      { text: 'pnpm-workspace.yaml 配置详解', link: '/content/monorepo/pnpm-workspace-config' },
      { text: 'Turbo', link: '/content/monorepo/turbo' },
      { text: 'Turborepo 缓存边界（实测判据表）', link: '/content/monorepo/turbo-cache-boundary' },
      { text: 'Syncpack 依赖版本一致性', link: '/content/monorepo/syncpack' },
      { text: '包入口与子路径规范', link: '/content/monorepo/package-entrypoints' },
      { text: 'Markdown 单一真源（文档之家）', link: '/content/monorepo/markdown-source-of-truth' },
    ],
  },
  {
    text: '交付与治理',
    collapsed: true,
    items: [
      { text: '发布 & 发版指南', link: '/content/monorepo/release' },
      { text: 'CI/CD 与容器构建', link: '/content/monorepo/ci-cd' },
      { text: 'Knip：死代码与无用依赖检测', link: '/content/monorepo/knip' },
      { text: '环境变量加密管理', link: '/content/monorepo/env-management' },
      { text: 'Worktree 环境初始化', link: '/content/monorepo/worktree' },
      { text: '与参考仓 Z 的基建交叉对比', link: '/content/monorepo/reference-repo-comparison' },
    ],
  },
  {
    text: '架构待办',
    collapsed: true,
    items: [
      { text: '架构待办事项', link: '/content/monorepo/architecture-todo' },
      {
        text: '　⤷ 搁置（等条件成熟）',
        link: '/content/monorepo/architecture-todo#搁置-等条件成熟',
      },
      {
        text: '　⤷ 未裁决（等你一句话）',
        link: '/content/monorepo/architecture-todo#未裁决-等所有者一句话',
      },
    ],
  },
]

const backendSidebar: SidebarItem[] = [
  {
    text: '总览',
    items: [
      { text: '后端文档总览', link: '/content/backend/' },
      { text: '介绍', link: '/content/backend/introduction' },
    ],
  },
  {
    text: '架构与规范',
    items: [
      { text: '后端架构与模块结构', link: '/content/backend/architecture' },
      { text: 'DTO 与装饰器', link: '/content/backend/dto' },
      { text: 'PostgreSQL 事务', link: '/content/backend/transactions' },
      { text: '环境配置', link: '/content/backend/configuration' },
      { text: '代码风格', link: '/content/backend/code-style' },
      { text: '代码文档（compodoc）', link: '/content/backend/code-doc' },
      { text: '跨域', link: '/content/backend/cors' },
      { text: '数据库与初始化数据', link: '/content/backend/postgresql' },
      { text: '数据模型与表设计（PostgreSQL）', link: '/content/backend/schema' },
    ],
  },
  {
    text: '模块设计',
    collapsed: true,
    items: [
      { text: '模块设计总览', link: '/content/backend/modules/' },
      { text: '认证全链（auth 模块）', link: '/content/backend/modules/auth' },
      { text: '安全与 guard 链', link: '/content/backend/modules/security' },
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
    ],
  },
  {
    text: '权限与安全',
    collapsed: true,
    items: [
      { text: '权限与安全', link: '/content/backend/permissions/' },
      { text: '登录与账号', link: '/content/backend/permissions/login-account' },
      { text: 'Token 与会话', link: '/content/backend/permissions/token-session' },
      { text: '认证与权限错误码目录', link: '/content/backend/permissions/error-codes' },
      { text: '四端错误码决策矩阵', link: '/content/backend/permissions/error-code-matrix' },
      {
        text: '数据库与接口变更：多端认证改造到底改了什么',
        link: '/content/backend/permissions/database-and-api-changes',
      },
      { text: 'MFA', link: '/content/backend/permissions/mfa' },
      { text: '设备与请求安全', link: '/content/backend/permissions/request-security' },
      { text: '公共接口与 Guard 边界', link: '/content/backend/permissions/public-endpoints' },
      { text: '授权', link: '/content/backend/permissions/authorization' },
      { text: '数据权限', link: '/content/backend/permissions/data-scope' },
      { text: '审计与指标', link: '/content/backend/permissions/audit-metrics' },
      { text: '认证运维 Runbook', link: '/content/backend/permissions/runbook' },
      { text: '测试与故障排查', link: '/content/backend/permissions/testing-troubleshooting' },
    ],
  },
]

const frontendSidebar: SidebarItem[] = [
  {
    text: '入门',
    items: [{ text: '介绍', link: '/content/frontend/introduction' }],
  },
  {
    text: '基础配置',
    items: [
      { text: '前端基础配置总览', link: '/content/frontend/base/' },
      { text: '简化的项目配置', link: '/content/frontend/base/project' },
      { text: 'naive-ui', link: '/content/frontend/base/naive-ui' },
      { text: 'i18n', link: '/content/frontend/base/i18n' },
      { text: 'vite插件', link: '/content/frontend/base/plugin' },
      { text: 'axios', link: '/content/frontend/base/axios' },
      { text: '图标icon', link: '/content/frontend/base/icon' },
      { text: '路由router', link: '/content/frontend/base/router' },
      { text: '第三方插件', link: '/content/frontend/base/vendor' },
      { text: 'hooks', link: '/content/frontend/base/hooks' },
    ],
  },
  {
    text: '组件与功能',
    items: [
      { text: '组件', link: '/content/frontend/component/' },
      { text: '前端功能集成', link: '/content/frontend/features/' },
    ],
  },
]

const sharedSidebar: SidebarItem[] = [
  {
    text: '共享能力',
    items: [
      { text: '共享能力总览', link: '/content/shared/' },
      { text: '介绍', link: '/content/shared/introduction' },
      { text: '设备追踪', link: '/content/shared/device' },
      { text: 'Cap.js 简易人机验证', link: '/content/shared/capjs' },
      { text: '签名与加密体系（唯一入口）', link: '/content/shared/sign' },
      { text: 'SDK 与业务包消费矩阵', link: '/content/shared/sdk-consumption' },
      { text: 'OPAQUE 认证', link: '/content/shared/opaque' },
    ],
  },
]

const flowsSidebar: SidebarItem[] = [
  {
    text: '流程',
    items: [
      { text: '流程总览', link: '/content/flows/' },
      { text: '登录认证全流程（三套端）', link: '/content/flows/auth-login' },
      { text: '设备禁用 / 锁定流程', link: '/content/flows/device-banned' },
      { text: '40102 / 40117 / 40119 关键交互', link: '/content/flows/auth-interactions' },
    ],
  },
  {
    text: '相关',
    items: [{ text: '错误码总览', link: '/content/errors/' }],
  },
]

const errorsSidebar: SidebarItem[] = [
  {
    text: '错误码',
    items: [
      { text: '错误码总览', link: '/content/errors/' },
      { text: '90 码 × 三套端行为矩阵', link: '/content/errors/matrix' },
      { text: '错误码影像归档', link: '/content/errors/evidence' },
      { text: '证据 · Web toast 全量', link: '/content/errors/evidence-web-toasts' },
      { text: '证据 · v3 自愈与失败面', link: '/content/errors/evidence-v3' },
      { text: '证据 · 四端缺口', link: '/content/errors/evidence-native' },
    ],
  },
  {
    text: '相关',
    items: [
      { text: '流程总览', link: '/content/flows/' },
      { text: '40102 / 40117 / 40119 关键交互', link: '/content/flows/auth-interactions' },
    ],
  },
]

const testingSidebar: SidebarItem[] = [
  {
    text: '测试',
    items: [
      { text: '测试总览（先读这一页）', link: '/content/testing/' },
      { text: '三套端测试架构与边界', link: '/content/testing/architecture' },
      { text: '功能测试（功能域 × 三套端）', link: '/content/testing/functional-testing' },
      { text: '集成测试（API / DB / 真实 server）', link: '/content/testing/integration-testing' },
      { text: 'E2E 测试（Web / Desktop 共用）', link: '/content/testing/e2e-testing' },
      { text: '一推一测试（推送 / PR 门禁）', link: '/content/testing/one-push-one-test' },
      { text: '真机与真实运行时验证', link: '/content/testing/real-device' },
      { text: '证据与视频归档', link: '/content/testing/evidence' },
      { text: '验证证据地图与复现手册', link: '/content/testing/verification-evidence' },
      { text: '性能测试（Lighthouse / Perf Kit）', link: '/content/testing/performance-testing' },
      { text: '如何新增 / 维护测试', link: '/content/testing/how-to-add' },
    ],
  },
  {
    text: '关联入口',
    collapsed: true,
    items: [
      { text: '测试与故障排查', link: '/content/backend/permissions/testing-troubleshooting' },
      {
        text: '四端基线截图与关键节点图库',
        link: '/content/monorepo/four-end-screenshot-gallery',
      },
      {
        text: '四端演示视频（Web / Desktop / 小程序 / Mobile）',
        link: '/content/monorepo/four-end-video-demos',
      },
      {
        text: '跨端 / 跨账号分栏录屏手册',
        link: '/content/monorepo/cross-end-video-playbook',
      },
    ],
  },
]

const roadmapSidebar: SidebarItem[] = [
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
      { text: '轻量错误监控（Sentry 替代）路线图', link: '/content/roadmap/error-monitoring' },
    ],
  },
]

const plansSidebar: SidebarItem[] = [
  {
    text: '计划与设计',
    items: [
      { text: '计划总览', link: '/content/plans/' },
      { text: '依赖安全长期治理计划', link: '/content/plans/dependency-security-longterm-plan' },
      { text: 'E2E 沙盒测试工程', link: '/content/plans/e2e-sandbox-plan' },
      { text: '测试基建 Rust 化', link: '/content/plans/testing-infrastructure-rust-plan' },
      { text: 'Auth 多实例就绪评估清单', link: '/content/plans/auth-multi-instance-readiness' },
      {
        text: '移动端真机验收清单',
        link: '/content/plans/mobile-app-real-device-acceptance-checklist',
      },
      { text: 'F-09 大文件清单与拆分建议', link: '/content/plans/f09-large-files-inventory' },
      { text: 'libs 解耦终审残留事项', link: '/content/plans/libs-decoupling-residuals' },
      { text: '已退役计划登记（归宿）', link: '/content/archive/round13-retired-plans' },
    ],
  },
]

const reportsSidebar: SidebarItem[] = [
  {
    text: '报告与证据',
    items: [
      { text: '报告与证据', link: '/content/reports/' },
      {
        text: 'GitHub 安全基线首轮启用报告（2026-12-24）',
        link: '/content/reports/github-security-baseline-2026-12-24',
      },
      { text: 'Oxc / Rolldown 升级验证', link: '/content/reports/oxc-rolldown-upgrade-2026-12-24' },
      { text: 'Auth 审计收口报告', link: '/content/reports/auth-audit-2026-12' },
      { text: 'V3 / pre-auth 验证快照', link: '/content/reports/round12-v3-validation' },
      { text: '需要拍板的（历史报告）', link: '/content/reports/decisions' },
      { text: '批次执行记录（历史报告）', link: '/content/reports/batches' },
    ],
  },
  {
    text: '评审快照',
    items: [
      { text: '评审快照总览', link: '/content/reports/review/' },
      { text: '后端评审汇总（FINDINGS）', link: '/content/reports/review/backend/' },
      {
        text: 'Auth 权限模块审计评审（2026-12-15 快照）',
        link: '/content/reports/review/backend/auth-module-audit-2026-12-15',
      },
      {
        text: '认证权限反复 review 的根因',
        link: '/content/reports/review/backend/auth-repeated-findings-root-cause',
      },
    ],
  },
]

const industryResearchSidebar: SidebarItem[] = [
  {
    text: '行业调研',
    items: [
      { text: '行业调研总览', link: '/content/industry-research/' },
      {
        text: '工程 / 工具链调研',
        collapsed: true,
        items: [
          {
            text: 'TypeScript 配置策略',
            link: '/content/industry-research/01-typescript-configuration',
          },
          {
            text: 'ESLint 与代码质量',
            link: '/content/industry-research/02-eslint-configuration',
          },
          { text: 'CI/CD 流水线设计', link: '/content/industry-research/03-ci-cd-pipeline' },
          { text: '测试体系', link: '/content/industry-research/04-testing-strategy' },
          {
            text: 'Package Scripts 与 Turbo',
            link: '/content/industry-research/05-package-scripts',
          },
          {
            text: '版本管理与发布日志',
            link: '/content/industry-research/06-versioning-and-changelog',
          },
          {
            text: 'Vue3 + NestJS 全栈架构',
            link: '/content/industry-research/07-fullstack-architecture',
          },
          {
            text: 'E2E 与沙盒测试',
            link: '/content/industry-research/08-e2e-and-sandbox-testing',
          },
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
            text: '依赖安全治理调研（2026-12）',
            link: '/content/industry-research/dependency-security-governance-research',
          },
        ],
      },
      {
        text: '多端 / 认证调研',
        collapsed: true,
        items: [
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
            text: '多端类型 / 会话 / 授权收口调研（2026-12）',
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
            text: 'Electron 体积与运行时选型调研（2026-12-19）',
            link: '/content/industry-research/electron-size-and-runtime-research-2026-12-19',
          },
          {
            text: '移动端一号码与指纹调研（2026-12-19）',
            link: '/content/industry-research/mobile-number-auth-and-biometric-research-2026-12-19',
          },
          {
            text: '权限目录与导航菜单：业界做法与本仓取舍（2026-12）',
            link: '/content/industry-research/permission-vs-menu',
          },
        ],
      },
      {
        text: '后端架构调研（归档）',
        collapsed: true,
        items: [
          {
            text: '调研索引与总览',
            link: '/content/industry-research/backend-architecture-review/',
          },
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
    ],
  },
]

const archiveSidebar: SidebarItem[] = [
  {
    text: '归档：设计 / 计划 / 评审',
    items: [
      { text: '归档：设计 / 计划 / 评审', link: '/content/archive/' },
      { text: '已退役计划登记（Round13）', link: '/content/archive/round13-retired-plans' },
      {
        text: 'Auth 审计归档摘要（2026-12）',
        link: '/content/archive/auth-audit-2026-12-summary',
      },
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
]

/** `/content` 根页与 `/content/introduction` 等根页用的简洁通用侧栏。 */
const contentRootSidebar: SidebarItem[] = [
  {
    text: '总览',
    items: [
      { text: '内容总览', link: '/content' },
      { text: '项目简介', link: '/content/introduction' },
      { text: '文档怎么读', link: '/content/start/' },
    ],
  },
  {
    text: '章节',
    items: [
      { text: '架构', link: '/content/monorepo/' },
      { text: '后端', link: '/content/backend/' },
      { text: '前端', link: '/content/frontend/introduction' },
      { text: '共享能力', link: '/content/shared/' },
      { text: '流程与错误码', link: '/content/flows/' },
      { text: '错误码', link: '/content/errors/' },
      { text: '依赖', link: '/content/dependencies/' },
      { text: '测试', link: '/content/testing/' },
      { text: '基础设施', link: '/content/infrastructure/' },
      { text: '多端与路线图', link: '/content/roadmap/' },
      { text: '计划', link: '/content/plans/' },
      { text: '报告与证据', link: '/content/reports/' },
      { text: 'ADR', link: '/content/adr/' },
      { text: '行业调研', link: '/content/industry-research/' },
      { text: '归档', link: '/content/archive/' },
    ],
  },
]

const infrastructureSidebar: SidebarItem[] = [
  {
    text: '基础设施',
    items: [
      { text: '基础设施总览', link: '/content/infrastructure/' },
      { text: 'CI 流程总览', link: '/content/infrastructure/ci/' },
    ],
  },
  {
    text: '合并前门禁与周期任务',
    collapsed: true,
    items: [
      { text: 'ci.yml：质量、构建、契约与 DB 测试', link: '/content/infrastructure/ci/ci' },
      {
        text: 'workflow-lint.yml：workflow 与 shell 校验',
        link: '/content/infrastructure/ci/workflow-lint',
      },
      {
        text: 'dependency-review.yml：PR 依赖增量',
        link: '/content/infrastructure/ci/dependency-review',
      },
      { text: 'osv-scanner.yml：每周跨源扫描', link: '/content/infrastructure/ci/osv-scanner' },
      { text: 'E2E 与全量集成测试（本地运行）', link: '/content/infrastructure/ci/e2e' },
    ],
  },
  {
    text: '发布与交付',
    collapsed: true,
    items: [
      {
        text: 'release.yml：质量门、镜像与 Release 资产',
        link: '/content/infrastructure/ci/release',
      },
      { text: 'deploy.yml：纯部署、校验与回滚', link: '/content/infrastructure/ci/deploy' },
      {
        text: 'warm-registry-base.yml：预暖基础镜像',
        link: '/content/infrastructure/ci/warm-registry-base',
      },
    ],
  },
  {
    text: '运维与数据',
    collapsed: true,
    items: [
      { text: 'db-export.yml：生产库导出与回灌', link: '/content/infrastructure/ci/db-export' },
      {
        text: 'diagnose-server.yml：只读线上诊断',
        link: '/content/infrastructure/ci/diagnose-server',
      },
    ],
  },
]

const dependenciesSidebar: SidebarItem[] = [
  {
    text: '依赖基座',
    items: [
      { text: '依赖总览', link: '/content/dependencies/' },
      { text: 'Oxc 与 Rolldown 工具链', link: '/content/dependencies/oxc-rolldown' },
      { text: '依赖升级与验证', link: '/content/dependencies/upgrade' },
    ],
  },
  {
    text: '版本与一致性',
    items: [
      { text: 'pnpm Catalog', link: '/content/monorepo/pnpm-catalog' },
      { text: 'pnpm-workspace.yaml 配置详解', link: '/content/monorepo/pnpm-workspace-config' },
      { text: 'Syncpack 依赖版本一致性', link: '/content/monorepo/syncpack' },
    ],
  },
  {
    text: '安全与治理',
    collapsed: true,
    items: [
      { text: '依赖安全总览', link: '/content/dependencies/security/' },
      { text: '规则：三档处置、账本与门禁', link: '/content/dependencies/security/policy' },
      {
        text: '操作手册：新增 / 升级依赖与告警处置',
        link: '/content/dependencies/security/runbook',
      },
      { text: '工具与命令参考', link: '/content/dependencies/security/commands' },
      { text: '可选适配器：GitHub', link: '/content/dependencies/security/github-adapters' },
      { text: 'Knip：死代码与无用依赖检测', link: '/content/monorepo/knip' },
    ],
  },
  {
    text: '相关',
    collapsed: true,
    items: [
      { text: 'package.json & Scripts', link: '/content/monorepo/package-scripts' },
      { text: '发布 & 发版指南', link: '/content/monorepo/release' },
      { text: 'ADR 0031：工具链 Rust 化', link: '/content/adr/0031-rust-toolchain-migration' },
    ],
  },
]

const adrSidebar: SidebarItem[] = [
  { text: 'ADR 索引', link: '/content/adr/' },
  {
    text: '基础架构与工具链（0001–0038）',
    collapsed: true,
    items: adrFoundation.map(adrItem),
  },
  {
    text: '多端、认证与数据（0039–0057）',
    collapsed: true,
    items: adrMultiEnd.map(adrItem),
  },
  { text: '其他评估', collapsed: true, items: adrOther.map(adrItem) },
]

const sidebar: DefaultTheme.Sidebar = {
  // 组件文档：`/component/**` 是与 `/content/` 并列的另一棵树，保留既有轻量入口与折叠分组。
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
  // 多 sidebar：每个章节只挂自己的导航；VitePress 按最长前缀匹配。
  '/content/start/': startSidebar,
  '/content/monorepo/': monorepoSidebar,
  '/content/infrastructure/': infrastructureSidebar,
  '/content/dependencies/': dependenciesSidebar,
  '/content/backend/': backendSidebar,
  '/content/frontend/': frontendSidebar,
  '/content/shared/': sharedSidebar,
  '/content/flows/': flowsSidebar,
  '/content/errors/': errorsSidebar,
  '/content/testing/': testingSidebar,
  '/content/roadmap/': roadmapSidebar,
  '/content/plans/': plansSidebar,
  '/content/reports/': reportsSidebar,
  '/content/adr/': adrSidebar,
  '/content/industry-research/': industryResearchSidebar,
  '/content/archive/': archiveSidebar,
  // 根页（内容总览 / 项目简介）与 /content 无后缀路径各一份简洁通用侧栏。
  '/content/': contentRootSidebar,
  '/content': contentRootSidebar,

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
      message: '基于 MITNC（MIT + NO CLAUDE）许可发布',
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
