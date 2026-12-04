/** 允许的 scope：包名（含 apps 与 packages 下所有 workspace 包）+ 基础设施 scope */
const SCOPES = [
  // apps
  'admin',
  // 桌面壳（apps/desktop：Electron + electron-vite，2026-12-03 P1）
  'desktop',
  // 移动端（apps/mobile-app：Vue 3 + Vite web 内核 + Capacitor Android 壳，2026-12-04 M1）
  'mobile-app',
  // 微信小程序（apps/miniapp：Taro 4.3 + Webpack5 + Vue 3，2026-12-04 M2）
  'miniapp',
  'server',
  'docs',
  // 全链路沙盒测试包（apps/e2e：真实浏览器 × 真实后端 × 独立库）
  'e2e',
  // platform-any
  'utils',
  'contract',
  'types',
  // platform-web
  'client',
  'http',
  // 高阶组件包（2026-12-02 从 UI 包拆出、先于它落地；ui 是它的后续兄弟包）
  'hoc',
  'ui',
  // UI 目录组的 composite 层（2026-12-02 P2a 从 @walnut/ui 平移出 5 个组件后落地）
  'ui-composite',
  // UI 目录组的 motion 层（2026-12-02 P3：过渡 / 动效件，peer 只有 vue）
  'ui-motion',
  // UI 目录组的 plugin 层（2026-12-02 P4：轻三方能力封装，三方库走 optional peer）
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
    // **刻意关掉 `subject-case`**（2026-09-23 裁决）。
    //
    // `@commitlint/config-conventional` 默认把它设成 `never` + `[sentence-case, start-case,
    // pascal-case, upper-case]`，而 `sentence-case` 的实现是 `upperFirst(x) === x`
    // —— 于是**任何以大写拉丁字母开头的 subject 一律被拒**：`fix(admin): F9 裁决…`、
    // `feat(tooling): NODE_ENV …`、`docs(docs): R7 记一笔…` 全中。
    // 实测代价：2026-09-23 一次会话里因此改了 **4 次**提交信息，每次只能改成中文开头。
    //
    // 关掉它**不削弱门禁**：type 的大小写由 `type-case` 管、类型白名单由 `type-enum` 管、
    // scope 的大小写由 `scope-case` 管、scope 白名单由 `scope-enum` 管。
    // 它唯一拦住的「英文 Sentence Case」在本仓没有意义 —— changelog 全中文，
    // 而它误伤的「拉丁词/缩写开头」恰恰是正常写法。
    // 同一条判断的另一面见仓库根 `AGENTS.md` 的关键纪律 11：一个开始误报的门禁等于没有门禁。
    'subject-case': [0],
  },
}
