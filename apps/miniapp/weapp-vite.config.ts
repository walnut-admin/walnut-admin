import { fileURLToPath, URL } from 'node:url'
import { defaultClientConditions } from 'vite'
import { defineConfig } from 'weapp-vite/config'
import { WotUiResolver } from 'weapp-vite/resolvers'

//在 的请求层骨架上接入 Wot UI（实验兼容层）与 Tailwind 4，
// 形态来自 的 S3 / S4 / S8 spike 结论。
export default defineConfig({
  resolve: {
    // 共享包（@walnut/contract / @walnut/types / @walnut/utils）的 exports 带 `source`
    // 条件，命中后直接吃包内 `src`，旧构建链的 alias + compile.include 双层 hack 不再需要。
    // 必须 spread Vite 的默认 client 条件：显式设置 `conditions` 会整体替换默认值。
    conditions: ['source', ...defaultClientConditions],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    // 与 project.config.json 的 `miniprogramRoot` 保持一致；显式写出，不依赖 CLI 隐式推导。
    outDir: 'dist',
    // 真 DevTools 增强编译（es6+enhance）把块级 let 降成 var，会与 minify 压成单字母的 weapp-vite
    // 顶层 helper（e/t）撞名 → boot 失败；toplevel:false 让 helper 保留 __defProp/__exportAll。
    // 构建后由 scripts/check-main-package-size.ts 机械校验；根因见 round12 报告 miniapp-e2e-fixes.md。
    rolldownOptions: {
      output: {
        minify: { mangle: { toplevel: false } },
      },
    },
  },
  weapp: {
    srcRoot: 'src',
    // axios 依赖 fetch / XMLHttpRequest / AbortController 等 Web API。`usage` 模式由
    // Rolldown 按使用点注入（可 tree-shake，不写全局），Web Runtime 由 @wevu/web-apis
    // 提供 —— / S6 已验证构建级可行，真实请求待 L1 DevTools。
    appPrelude: {
      mode: 'usage',
      webRuntime: true,
    },
    // stateful HMR（DevTools 热重载开启时 `auto` 会选中）与 appPrelude.webRuntime 不兼容：
    // dev 首构建报 MISSING_EXPORT（AbortController / queueMicrotask / FormData 未由
    // `weapp-vite:web-runtime:bindings` 导出），整个 dev 进程退出。upstream 修复前钉
    hmr: {
      runtime: 'classic',
    },
    // Wot UI 是 uni-app 方言的 Vue SFC 组件库（/ S3），只给它开兼容转换；
    // 项目源码自动参与，不需要列进来。
    uniApp: {
      include: ['@wot-ui/ui'],
    },
    // 只让 Wot UI 的 `wd-*` 走 resolver 登记 `usingComponents`（S8）；这是组件注册，
    // 不是 API 自动导入 —— 页面脚本里的 ref / definePageJson 全部显式 import。
    autoImportComponents: {
      resolvers: [WotUiResolver()],
      vueComponents: true,
      vueComponentsModule: 'wevu',
    },
    // 官方内置 Tailwind 4 集成（/ S4）。`cssEntries` 只声明编译器入口，
    // 该 CSS 仍必须被 app.vue 实际 import 进模块图（CSS 进构建图条目）。
    tailwindcss: {
      cssEntries: ['src/app.css'],
      rem2rpx: true,
    },
  },
})
