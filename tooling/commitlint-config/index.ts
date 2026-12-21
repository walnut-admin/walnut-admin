/** 允许的 scope：包名（含 apps 与 packages 下所有 workspace 包）+ 基础设施 scope */
const SCOPES = [
  // apps
  'admin',
  // 桌面壳（apps/desktop：Electron + electron-vite）
  'desktop',
  // 移动端（apps/mobile-app：Vue 3 + Vite web 内核 + Capacitor Android 壳）
  'mobile-app',
  // 微信小程序（apps/miniapp：weapp-vite 7 + wevu + Vue 3）
  'miniapp',
  'server',
  'docs',
  // 全链路沙盒测试包（apps/e2e：真实浏览器 × 真实后端 × 独立库）
  'e2e',
  // platform-any
  'utils',
  'contract',
  'types',
  // 请求签名 SDK（packages/platform-any/sdk/sign → @walnut/sign-sdk）
  'sign-sdk',
  // 无状态密码学机制 SDK（packages/platform-any/sdk/crypto → @walnut/crypto-sdk）
  'crypto-sdk',
  // 认证 / 会话编排 SDK（packages/platform-any/sdk/auth → @walnut/auth-sdk）
  'auth-sdk',
  // 本地加密存储 SDK（packages/platform-any/sdk/storage → @walnut/storage-sdk）
  'storage-sdk',
  // 会话 P-256 密钥生命周期 / v3 请求签名 SDK（packages/platform-any/sdk/session-key → @walnut/session-key-sdk）
  'session-key-sdk',
  // 设备身份核心 SDK（packages/platform-any/sdk/device → @walnut/device-identity-sdk）
  'device-identity-sdk',
  // business（packages/business/request → @walnut/request；跨端业务请求编排层）
  'request',
  // business（packages/business/error-presentation → @walnut/error-presentation；错误码表现策略表）
  'error-presentation',
  // platform-web
  'client',
  'http',
  // 高阶组件包（从 UI 包拆出、先于它落地；ui 是它的后续兄弟包）
  'hoc',
  'ui',
  // UI 目录组的 composite 层（从 @walnut/ui 平移出 5 个组件后落地）
  'ui-composite',
  // UI 目录组的 motion 层（过渡 / 动效件，peer 只有 vue）
  'ui-motion',
  // UI 目录组的 plugin 层（轻三方能力封装，三方库走 optional peer）
  'ui-plugin',
  // generated（packages/generated/api-types：openapi 生成物，零手写）
  'api-types',
  // tooling
  'eslint-config',
  'commitlint-config',
  'tooling',
  // deploy
  'docker',
  'deploy',
  // repo infra（跨包的基础设施变更：包管理器、workspace 等）
  'pnpm',
  // 发版记账提交专用（`chore(release): vX.Y.Z`）。它不是包 scope：
  // release 编排本身归 @walnut/release（工具链包的改动走 `tooling` scope），
  // 而发版记账提交需要一个人能一眼认出的稳定 scope。
  'release',
]

export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'type-enum': [
      2,
      'always',
      [
        'feat', // 新功能
        'fix', // 修 bug
        'docs', // 文档
        'style', // 格式（不影响代码逻辑）
        'refactor', // 重构
        'perf', // 性能优化
        'test', // 测试
        'chore', // 杂项（依赖更新、配置调整等）
        'ci', // CI/CD
        'build', // 构建系统
        'revert', // 回滚（git revert 生成）
      ],
    ],
    // scope 必填（commit 格式：type(包名): message）
    // 注意：git revert 自动生成的 "Revert ..." 提交不满足格式，需用 --no-verify 或改写为 revert(x): 后提交
    'scope-empty': [2, 'never'],
    // scope 必须是包名或基础设施 scope。
    // 发版脚本用 `chore(release): vX.Y.Z`：`scope-empty: never` 会拒绝无 scope 的
    // `chore: release …`，而 release 提交被拒会让 tag 指向一个不含版本号的提交（后果严重）。
    'scope-enum': [2, 'always', SCOPES],
    // 不启用 `subject-case`：它会把以大写拉丁字母开头的 subject 一律判错，而本仓 changelog
    // 全中文、拉丁词/缩写开头恰是正常写法。type / scope 的大小写与白名单已由
    // `type-case` / `type-enum` / `scope-case` / `scope-enum` 分别守住，门禁没有变松。
    'subject-case': [0],
  },
}
