import type { KnipConfig } from 'knip'

/**
 * **`pnpm knip` 是绿的（exit 0）** —— 收口；此前长期按「有意维持红、非门禁」运行。
 *
 * 它**仍不在任何门禁里**（prepush / CI / 发版电池都没有它），所以这份文件就是「为什么这里这么配」
 * 的唯一落脚点。这里**不写命中计数**：数会变，要看就跑 `pnpm knip`。
 *
 * ## 为什么之前红、现在怎么绿的（先读这三条判据）
 *
 * 1. **公共面 = 入口导出的符号**。本仓是模板项目，「未用导出」不等于死代码 —— 最典型的是
 */
const config: KnipConfig = {
  // `export` 给同文件内部复用（含递归）不是死代码的判据。「导出给外部消费」由 barrel / entry
  // 表达；这一开关只影响那些**没有外部消费者、但自己还在用**的符号（如 `STEP_TIMEOUT_MS`、
  // `DEFAULT_ALLOWED`、`mfaVerifiedKey`），否则它们会被误报成可删。
  ignoreExportsUsedInFile: true,

  // ============================================================
  // Workspace 包入口
  //
  workspaces: {
    // --- 前端 Vue3 应用 ---
    // vite: false：阻止 knip 的 vite 插件尝试 jiti 加载 vite.config.ts
    // （它依赖 loadEnv/回调执行，knip 无法安全执行）；entry 已手动指定。
    'apps/admin': {
      entry: ['src/main.ts', 'src/router/index.ts', 'src/router/routes/**/*.ts'],
      // `tsx` 不能漏：本仓有 `*.tsx`（如 views/system/menu/useMenuFormSchema.tsx），漏掉它
      // 会让「只被 tsx 消费」的导出全部误报（之前的 `menuTypeOptions` 等）。
      // `build/**` 也不能再整块 ignore：`predev` / `prebuild` / `pretypes:check` 由
      project: ['src/**/*.{ts,tsx,vue}', 'build/**/*.ts'],
      vite: false,
      // `@iconify/vue` 由 **构建期的虚拟模块**消费：`@walnut/vite-config` 的 iconify 插件把
      // `import { addCollection } from '@iconify/vue'` 生成到 `virtual:icon/bundle` 里
      // （`src/main.ts` 只 import 这个虚拟 id），Vite 再以 **app 根** 为基准解析裸包名 ——
      ignoreDependencies: ['@iconify/vue'],
      ignore: [
        // `unplugin-vue-components` 自动注册：组件目录的 `index.ts` 默认导出与 .vue 文件
        // 都不在 import 图里（实际消费者是模板里的标签名）。这是本仓唯一必须整块豁免的目录。
        'src/components/**',
        // 常量 / 派生类型（`ValueOfAppConst*`）是组件层的公共词汇，消费方在 components
        // 与模板里；components 已整块忽略，这里跟着豁免，避免把公共词汇判成死导出。
        'src/const/**',
        // socket 事件 / 房间常量与 @walnut/contract 同源，由 socket 层按事件名动态使用。
        'src/socket/**',
      ],
    },

    // --- 后端 NestJS 应用 ---
    //
    // `entry` 必须把**三类非 import 入口**点名，否则它们不是"死文件"就是"死导出"：
    'apps/server': {
      entry: [
        'apps/api/src/main.ts',
        'apps/api/migrations/**/*.ts',
        'apps/cli/src/**/*.ts',
        'apps/worker/src/main.ts',
        'libs/*/src/index.ts',
      ],
      project: ['apps/**/*.ts', 'libs/**/*.ts'],
      ignore: [
        // 装饰器是模板公共面（如 `OtpDecoratorAuthLog` 由组合根/使用方按需取用）；
        // 装饰器的"消费"发生在装饰器语法里，knip 看不到这层 API 语义。
        '**/*.decorator.ts',
        // 集成/API 测试的 helper 由 vitest 的 globalSetup / 用例按路径加载，不是 import 图。
        '**/test/**',
        // e2e / integration 的 vitest 配置由包脚本显式 `--config` 指定，不是被 import 的模块。
        '**/vitest.config.*.ts',
      ],
    },

    // --- 文档站 ---
    // 不写 `entry`：VitePress 插件会从 `.vitepress/config` / `.vitepress/theme` 的约定推出
    // 两个入口（knip 的 hint 一直在提示这两条是冗余的）。`project` 仍显式限定分析面。
    'apps/docs': {
      project: ['.vitepress/**/*.ts'],
    },

    // --- 全链路 E2E（Playwright，进分析面）---
    //
    // `entry` 必须手写：这个包没有 bin / exports，而它的入口不是「谁 import 它」——
    'apps/e2e': {
      entry: ['scripts/**/*.ts', 'tests/**/*.ts'],
      project: ['**/*.ts'],
    },

    // --- 桌面壳（Electron）---
    //
    // `entry` 不写：knip 的 electron-vite 插件会从 `electron.vite.config.ts` 的 main / preload
    'apps/desktop': {
      // electron-builder 通过配置字符串加载 afterPack，不是静态 import —— 显式登记成 entry，
      // 否则它会被当成「无人使用的文件」，里面的 @electron/fuses 也会跟着误报。
      entry: ['build/after-pack.ts'],
      project: ['src/**/*.ts', 'build/**/*.ts'],
    },

    // --- 移动端 App（Vue 3 + Vite + Capacitor，· M1）---
    //
    // `entry` 不写：knip 的 vite 插件会从 index.html / vite.config.ts 推出 src/main.ts。
    'apps/mobile-app': {
      project: ['src/**/*.{ts,vue}', 'build/**/*.ts', 'scripts/**/*.ts'],
    },

    // --- 微信小程序（weapp-vite 7 + wevu + Vue SFC，· 迁移）---
    //
    // weapp-vite 是**约定式入口**，入口不是 import 图：
    'apps/miniapp': {
      entry: [
        'weapp-vite.config.ts',
        'src/app.vue',
        'src/pages/**/*.vue',
        // `tabBar.custom: true` 时微信按 `custom-tab-bar/` 目录约定发现组件，不是 import 边
        // （weapp-vite 会自动产出 4 件套）；同页面组件，靠目录名被框架消费。
        'src/custom-tab-bar/index.vue',
        // 组件 barrel 是纪律 8 的公共面（页面必须直接 import `index.vue`，不走这层
        // re-export：weapp-vite 需要直接 `.vue` 导入才能推断 slot 元数据，barrel 导入会丢
        // `vue-slots`，页面塞进组件的 slot 内容将无法渲染）。
        'src/components/**/index.ts',
      ],
      project: ['src/**/*.{ts,vue}', 'scripts/**/*.ts', 'test/**/*.ts', 'types/**/*.d.ts'],
      // 收口：`@walnut/{types,utils,http}` / `@wot-ui/ui` / `wevu` / `vue`
      // 都已产生真实 import 边（`home` 页直引共享层、`axios-client.ts` 经 `@walnut/http`
      // 建实例、页面从 `wevu` 取 API；`@wot-ui/ui` 由 `app.vue` 的主题 scss 副作用 import，
      ignoreDependencies: ['@wevu/web-apis', 'tailwindcss'],
    },

    // --- 共享包（严格检查 — 这里 knip 价值最大）---
    //
    // 每个包都写 `project`：不写时 knip 只分析「entry 领进来的文件」，非 entry 的深层文件
    'packages/platform-any/contract': {
      project: ['src/**/*.ts'],
    },
    'packages/platform-any/utils-core': {
      project: ['src/**/*.ts'],
    },
    'packages/platform-any/types': {
      project: ['src/**/*.ts'],
    },
    // client / http 的桶入口（`src/index.ts`）**已于 删除**：
    // 两个 barrel 共 75 个导出、全仓裸包名 import 站点 **0** 个，等于「公共 API 面」本身
    // 没有任何消费者 —— 之前 `entry: ['src/index.ts']` 会把这些导出全判成「公共 API」，
    'packages/platform-web/client': {
      project: ['src/**/*.ts'],
    },
    'packages/platform-any/http': {
      project: ['src/**/*.ts'],
    },
    // 业务请求层（packages/business 目录组；`./*` 导出按 http 口径推导公共面）。
    'packages/business/request': {
      project: ['src/**/*.ts'],
    },
    // 错误表现策略（packages/business 目录组）：纯数据 + 纯函数；`exports` 的 `.` 与 `./*` 推导公共面。
    'packages/business/error-presentation': {
      project: ['src/**/*.ts'],
    },
    // 签名 SDK：`src/iife.ts` 是 tsdown 的单文件 IIFE 入口（不挂 package exports），显式登记成 entry。
    // 位于 SDK 目录组容器 `packages/platform-any/sdk/` 下（容器无 manifest，规则见其 README）。
    'packages/platform-any/sdk/sign': {
      project: ['src/**/*.ts', 'scripts/**/*.ts'],
      entry: ['src/iife.ts'],
    },
    // 无状态密码学机制 SDK：`src/iife.ts` 是 tsdown 的单文件 IIFE 入口（不挂 package exports），显式登记成 entry。
    // `scripts/` 是 tsdown 后处理 / 产物验证脚本（与 sign-sdk 同形）；公共入口由 `exports` 推导。
    'packages/platform-any/sdk/crypto': {
      project: ['src/**/*.ts', 'scripts/**/*.ts'],
      entry: ['src/iife.ts'],
    },
    // 认证 / 会话编排 SDK：`src/iife.ts` 是 IIFE 入口；其余公共入口（含子路径）由 `exports` 推导。
    'packages/platform-any/sdk/auth': {
      project: ['src/**/*.ts', 'scripts/**/*.ts'],
      entry: ['src/iife.ts'],
    },
    // 本地加密存储 SDK：`src/iife.ts` 是 IIFE 入口；公共入口由 `exports` 推导。
    'packages/platform-any/sdk/storage': {
      project: ['src/**/*.ts', 'scripts/**/*.ts'],
      entry: ['src/iife.ts'],
    },
    // 会话 P-256 密钥生命周期 / v3 请求签名 SDK：`src/iife.ts` 是 IIFE 入口；公共入口由 `exports` 推导。
    'packages/platform-any/sdk/session-key': {
      project: ['src/**/*.ts', 'scripts/**/*.ts'],
      entry: ['src/iife.ts'],
    },
    // 设备身份核心 SDK（Device ID / 设备 RSA / PoP / R2-B / aesKey 解包）：`src/iife.ts` 是 IIFE 入口；
    // 公共入口（含 /id /key /pop /handshake /errors 子路径）由 `exports` 推导。
    'packages/platform-any/sdk/device': {
      project: ['src/**/*.ts', 'scripts/**/*.ts'],
      entry: ['src/iife.ts'],
    },
    // 纯 `.ts`（WithValue 的 `.tsx` 已于 删除）：不写 `entry`，
    // `./valueCodec` 与 `./*` 两个 exports 会按 client / http 口径推导公共面。
    'packages/platform-web/hoc': {
      project: ['src/**/*.ts'],
    },
    // 有 `.vue`（组件实现）：project 必须把三种扩展名都收进来。
    // 刻意不写 entry —— `./*` 子路径通配按 client / http 口径推导入口。
    // 起 `packages/platform-web/ui/` 是目录组容器（无 package.json），
    'packages/platform-web/ui/base': {
      project: ['src/**/*.{ts,tsx,vue}'],
    },
    // composite 层：同样有 `.vue`，不写 entry（`./*` 子路径通配即公共面）。
    'packages/platform-web/ui/composite': {
      project: ['src/**/*.{ts,tsx,vue}'],
    },
    // motion 层：过渡 / 动效件，同样不写 entry。
    'packages/platform-web/ui/motion': {
      project: ['src/**/*.{ts,tsx,vue}'],
    },
    // plugin 层：轻三方能力封装，同样不写 entry。
    'packages/platform-web/ui/plugin': {
      project: ['src/**/*.{ts,tsx,vue}'],
    },
    // tooling/* 刻意**不写 entry**：knip 能从 package.json 的 `exports`（预设/通用能力）
    // 与 `bin`（命令入口）自己推出入口文件。显式列一遍既是重复，也会随包结构变化而腐化 ——
    // knip 的 Configuration hints 一直在提示这一点，本轮按其建议删掉。
  },

  // ============================================================
  // 文件级豁免（只给「工具看不见」的公共面）
  // ============================================================
  ignoreIssues: {
    // 暂无文件级豁免。
  },

  // ============================================================
  // 全局忽略
  // ============================================================
  ignore: ['tooling/tsconfig/**', '**/vitest.config.ts', 'infra/native/**'],

  // 收尾状态：`pnpm knip` exit 0，issues 为 0；剩余的 configuration hint
  // 全是 "Compiled extension excluded by project"（admin 的 .sass/.scss、client/docs 的 .vue）——
  // 样式与编译扩展不在分析面内，knip 无法解析，也不代表未使用代码。**不要**为了消掉这些

  // ============================================================
  // 以下**二进制**来自工具自身，不是任何依赖提供的（knip 会把它们报成 unlisted）
  // ============================================================
  ignoreBinaries: [
    // `pnpm change` 是 pnpm 12 的原生命令（发行版自带，不在 node_modules/.bin 里）。
    // 出现在根 `prepush` 脚本与 ci.yml 的 quality job 里（fixed 组锁步门禁）。
    'change',
    // `actionlint` 是**外部工具**，刻意不进依赖：`lint-workflows` 探测不到就抛 SkippedError
    // （退出码 3，跳过不等于通过），权威闸门是 CI 的 workflow-lint.yml。
    'actionlint',
    // `wsl` 是 Windows 自带的可执行文件（e2e 的 pg-container 在 win32 上经
    // `wsl -e bash -c` 进 WSL 的 Docker），不是 npm 依赖。
    'wsl',
    // `maestro` 是移动端 E2E 的外部 CLI（apps/mobile-app 的 `test:e2e:android`）：
    // 按 README 装在本机（`%LOCALAPPDATA%\walnut-android\maestro`），刻意不进 npm 依赖。
    'maestro',
    // `netsh` 是 Windows 自带的网络配置工具（apps/desktop 的 loopback 启动前用它读
    // `int ipv4 show excludedportrange protocol=tcp`，跳过 Hyper-V / WSL 保留的端口段）；
    // 不是 npm 依赖，非 Windows 上根本不会调用。
    'netsh',
    // `du` 是系统命令（coreutils / Git Bash），出现在 `.github/workflows/release.yml` 的
    // 体积汇报步骤里（`du -sh` 量 backend / frontend 产物、`du -h` 量 exe / apk）。
    // 它不是 npm 包，没法也不能声明成依赖；knip 扫 shell 步骤时只能看见这层调用。
    'du',
    // `osv-scanner` 是**外部工具**（tooling/scripts/src/ci/osv-scan.ts）：第二审计源，
    // 官方 release 二进制钉版本、按 README 装进 PATH，刻意不进 npm 依赖 ——
    // 本机缺失时 `osv:scan` 抛 SkippedError（退出码 3），权威闸门是 CI 的
    'osv-scanner',
  ],

  // ============================================================
  // 以下依赖 knip 会报告为 unused/missing，但实际上是需要的
  // ============================================================
  ignoreDependencies: [
    // --- tooling：动态拼接的模块路径 / 配置字符串，knip 的静态分析看不见 ---
    // @walnut/vite-config 的 iconify 插件用模板字符串 import @iconify/json/json/<name>.json。
    '@iconify/json',
    // Nest CLI 从 infra/nest/*.json 的 collection 字符串加载它，不是 TS import。
    '@nestjs/schematics',
    // commitlint 从 extends 字符串数组加载，不是 TS import。
    '@commitlint/config-conventional',

    // --- 命令表间接调用（pnpm walnut <id> 的 argv 在运行时拼出） ---
    'syncpack',
    'taze',
    'tsrs',

    // --- pnpm packageExtensions 的 peer（knip 的 pnpm 插件把它当根配置依赖） ---
    'rxjs',
    // electron-vite 缺声明 electron（见 pnpm-workspace.yaml 的 packageExtensions）；
    // 它不是根包的依赖，而是 apps/desktop 的 devDependency，knip 按根配置归因时看不见。
    'electron',

    // --- 桌面壳：catalog 已进、按批次接线 ---
    // electron-builder 已由 的 dist:pack 脚本与 afterPack 钩子消费（knip 能从脚本里的 bin
    // 与 build/after-pack.ts 的 import 看见它）；electron-updater 的更新通道留，现在声明
    'electron-updater',

    // --- 移动端：Capacitor 的 Android 平台包由 `cap sync android` 消费（写入
    // infra/native/android 的 Gradle 工程），没有 import 边。---
    '@capacitor/android',

    // --- 只在被 ignore 的目录里被消费 ---
    // 类型包是 codemirror 的类型来源（tsc 消费，不产生 import 边）；`codemirror` 本身在
    // components 里 import，knip 顺着 barrel / vue-codemirror 也能看到它，所以不必 ignore。
    '@types/codemirror',

    // --- 运行时按名字 require ---
    // @nestjs-modules/mailer 的 HandlebarsAdapter 在运行期 require('handlebars')（可选 peer，
    // 本仓不直接 import； 起显式声明以固定邮件渲染面）。
    'handlebars',
  ],
}

export default config
