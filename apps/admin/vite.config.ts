import type { ViteConfigPackageInfo, ViteConfigPluginsOptions } from '@walnut/vite-config'
import type { ComponentResolver } from 'unplugin-vue-components/types'
import type { ConfigEnv, UserConfig } from 'vite'
import { resolve } from 'node:path'
import { cwd } from 'node:process'
import {
  createVitePlugins,
  createViteProxy,
  resolveChunkImportMap,
  useBuildEnv,
} from '@walnut/vite-config'
import { globSync } from 'tinyglobby'
import { NaiveUiResolver } from 'unplugin-vue-components/resolvers'
import { loadEnv } from 'vite'
import { envDir, publicDir } from './build/constant.ts'
import { componentsDtsPath } from './build/utils/paths.ts'
import pkg from './package.json' with { type: 'json' }

function pathResolve(dir: string) {
  return resolve(import.meta.dirname, '.', dir)
}

/**
 * 迁入 `@walnut/ui` 的组件：admin 的目录 glob 看不到包内组件，这里按名字面量映射。
 * 映射指向包内组件入口（带 `/index` 后缀，exports 的 `./*` 通配不补它）。
 *
 * 查找顺序是「先 admin glob、未命中再查本表」—— 同名的本地组件始终优先。
 * 新增组件仍要在这里登记一行（与 componentMap / components.d.ts 是同一批三处同步）。
 */
const UI_PACKAGE_COMPONENTS: Record<string, string> = {
  AbsImage: '@walnut/ui/components/AbsImage/index',
  ApiSelect: '@walnut/ui-composite/components/ApiSelect/index',
  AppFullScreen: '@walnut/ui-composite/components/AppFullScreen/index',
  AppNotAuthorized: '@walnut/ui-composite/components/AppNotAuthorized/index',
  AreaCascader: '@walnut/ui-composite/components/AreaCascader/index',
  Arrow: '@walnut/ui/components/Arrow/index',
  Button: '@walnut/ui/components/Button/index',
  ButtonConfirm: '@walnut/ui-composite/components/ButtonConfirm/index',
  ButtonGroup: '@walnut/ui-composite/components/ButtonGroup/index',
  ButtonRetry: '@walnut/ui-composite/components/ButtonRetry/index',
  CapsLockTooltip: '@walnut/ui-composite/components/CapsLockTooltip/index',
  Card: '@walnut/ui-composite/components/Card/index',
  Checkbox: '@walnut/ui-composite/components/Checkbox/index',
  CodeMirror: '@walnut/ui-plugin/components/CodeMirror/index',
  CodeMirrorMerge: '@walnut/ui-plugin/components/CodeMirrorMerge/index',
  ColorPicker: '@walnut/ui/components/ColorPicker/index',
  Copy: '@walnut/ui-composite/components/Copy/index',
  CountryCallingSelect: '@walnut/ui-composite/components/CountryCallingSelect/index',
  Cropper: '@walnut/ui-plugin/components/Cropper/index',
  DatePicker: '@walnut/ui/components/DatePicker/index',
  DemoCard: '@walnut/ui-composite/components/DemoCard/index',
  Descriptions: '@walnut/ui-composite/components/Descriptions/index',
  Drawer: '@walnut/ui-composite/components/Drawer/index',
  DynamicTags: '@walnut/ui/components/DynamicTags/index',
  Dropdown: '@walnut/ui-composite/components/Dropdown/index',
  ECharts: '@walnut/ui-plugin/components/ECharts/index',
  EmailInput: '@walnut/ui-composite/components/EmailInput/index',
  FlipClock: '@walnut/ui-motion/components/FlipClock/index',
  Flipper: '@walnut/ui-motion/components/Flipper/index',
  Icon: '@walnut/ui/components/Icon/index',
  IconButton: '@walnut/ui-composite/components/IconButton/index',
  Input: '@walnut/ui/components/Input/index',
  InputNumber: '@walnut/ui/components/InputNumber/index',
  JSON: '@walnut/ui-composite/components/JSON/index',
  JSONEditor: '@walnut/ui-plugin/components/JSONEditor/index',
  LocationPicker: '@walnut/ui-plugin/components/LocationPicker/index',
  Message: '@walnut/ui/components/Message/index',
  Mindmap: '@walnut/ui-plugin/components/Mindmap/index',
  Modal: '@walnut/ui-composite/components/Modal/index',
  OSSUpload: '@walnut/ui-plugin/components/OSSUpload/index',
  Password: '@walnut/ui-plugin/components/Password/index',
  PhoneNumberInput: '@walnut/ui-plugin/components/PhoneNumberInput/index',
  QRCode: '@walnut/ui-composite/components/QRCode/index',
  Radio: '@walnut/ui-composite/components/Radio/index',
  Scrollbar: '@walnut/ui-composite/components/Scrollbar/index',
  Select: '@walnut/ui-composite/components/Select/index',
  SignPad: '@walnut/ui-plugin/components/SignPad/index',
  Switch: '@walnut/ui/components/Switch/index',
  TextScroll: '@walnut/ui-motion/components/TextScroll/index',
  TimePicker: '@walnut/ui/components/TimePicker/index',
  Tinymce: '@walnut/ui-plugin/components/Tinymce/index',
  Title: '@walnut/ui/components/Title/index',
  Transition: '@walnut/ui-motion/components/Transition/index',
  TransitionSelect: '@walnut/ui-composite/components/TransitionSelect/index',
  TreeSelect: '@walnut/ui-composite/components/TreeSelect/index',
  VerifyCode: '@walnut/ui-composite/components/VerifyCode/index',
}

/**
 * admin 的组件命名约定：`src/components/<分类>/<组件>/index.ts` 注册为 `W<组件>`。
 * 这是 app 自己的约定（不是 Vite 配置层的通用能力），所以 resolver 留在这里、经 options 传进去。
 */
function WalnutAdminComponentResolver(): ComponentResolver {
  // 扫描 admin 内部组件
  const allComponents = globSync('src/components/**/**/index.ts', { dot: true })
  const componentMap = Object.fromEntries(
    allComponents
      .filter((i) => !i.includes('utils'))
      .map((i) => [i.split('/').slice(-2, -1)[0], i.replace('src', '@')]),
  )

  return {
    type: 'component',
    resolve: (name) => {
      if (name.startsWith('W')) {
        const componentName = name.slice(1)

        if (componentMap[componentName]) {
          return componentMap[componentName]
        }

        // admin glob 未命中 ⇒ 组件已迁入 @walnut/ui（映射见本文件顶部）
        return UI_PACKAGE_COMPONENTS[componentName]
      }
    },
  }
}

/** 只把构建产物真正用到的字段交给 @walnut/vite-config（banner / 日志前缀 / 分包名） */
const packageInfo: ViteConfigPackageInfo = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  author: { name: pkg.author.name },
  homepage: pkg.homepage,
  dependencies: pkg.dependencies,
}

const pluginOptions: ViteConfigPluginsOptions = {
  pkg: packageInfo,

  // cropperjs 与 cap.js 的组件是浏览器里的原生自定义元素，Vue 模板编译器不该把它们当组件解析
  isCustomElement: (tag) => tag.startsWith('cropper-') || tag === 'cap-widget',

  // 组件自动注册（unplugin-vue-components）：目录、dts 路径与 resolver 都是 app 的约定
  componentsDirs: ['@/components'],
  componentsDtsPath,
  componentsResolvers: [
    // Naive
    NaiveUiResolver(),

    // Custom
    WalnutAdminComponentResolver(),
  ],

  iconify: {
    online: true,
    treeshake: false,
    customPrefix: 'w-svg',
    sets: ['ant-design', 'mdi', 'simple-icons', 'carbon', 'emojione-v1'],
    scanPaths: ['src/**/*.{vue,ts,tsx}'],
    svgDir: '.svg',
  },

  // `watchPath` 相对 vite root 解析；默认的 root 会把 node_modules 一起看
  checkerWatchPath: 'src',
}

/**
 * 只被懒加载路由触达的 node_modules 包 —— 它们必须落进**各自的异步 chunk**，
 * 不能被 `vendor` 组收走（vendor 是首屏静态依赖，会把整包 modulepreload 下来）。
 *
 * 判据（C13 审计后按模块级机械复核，不再靠「看着像懒加载」）：从入口模块沿**静态**
 * `importedIds` 做 BFS 得到「首屏静态集」；组内每个包在该集合里 0 个模块才算合格 ——
 * 因为只要入口链上有任何一条静态边伸进包内，拆出去的 chunk 就会重新被拉回首屏闭包。
 */
const LAZY_VENDOR_GROUPS = [
  {
    // ali-oss 的浏览器入口是自包含的 UMD bundle（连 core-js/regenerator 都在包内），
    // 包边界之外没有需要一起搬走的专属依赖。
    name: 'vendor-ali-oss',
    test: /node_modules[\\/]ali-oss[\\/]/,
  },
  {
    // echarts 的专属传递闭包：zrender（渲染器）+ tslib（运行时 helper，当前仅 echarts 触达）。
    name: 'vendor-echarts',
    test: /node_modules[\\/](?:echarts|zrender|tslib)[\\/]/,
  },
  {
    // codemirror 的专属传递闭包：@codemirror/*、@lezer/* 与几个运行时小包。
    // vue-codemirror / @replit 的 indentation-markers 也只在懒路由里出现，一并收进来；
    // 其中 vue-codemirror 会 import 共享的 vue，所以本组显式枚举闭包、关闭依赖递归，
    name: 'vendor-codemirror',
    test: /node_modules[\\/](?:codemirror[\\/]|@codemirror[\\/]|@lezer[\\/]|style-mod[\\/]|w3c-keyname[\\/]|crelt[\\/]|@marijn[\\/]find-cluster-break[\\/]|vue-codemirror[\\/]|@replit[\\/]codemirror-indentation-markers[\\/])/,
    includeDependenciesRecursively: false,
  },
  {
    // 这一组不是「第四个业务包」，而是 codemirror 隔离的必要条件：vanilla-jsoneditor 在
    // vendor 里静态 import 了 @codemirror/*，若不把它和包装层 json-editor-vue 一起移出，
    // vendor 会静态 import codemirror 组，让刚拆出去的 codemirror 重新进入首屏闭包。
    name: 'vendor-jsoneditor',
    test: /node_modules[\\/](?:vanilla-jsoneditor|json-editor-vue|jmespath|jsonpath-plus|immutable-json-patch|jsonrepair|@jsonquerylang[\\/]jsonquery|vanilla-picker|json-source-map|memoize-one|natural-compare-lite|@fortawesome[\\/][^\\/]+)[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // highlight.js 的**语言包**（193 个 lib/languages/* + 完整入口 es/index.js）：首屏只需要
    // naive-ui 代码块高亮用的 core + json + nix（`App/src/naive/src/hljs.ts` 静态 import 的
    // 正是这三个），其余语言只被 AI 面板的 `es/index.js` 动态 import 触达。
    name: 'vendor-hljs-languages',
    test: /node_modules[\\/]highlight\.js[\\/](?:lib[\\/](?:index\.js|languages[\\/])|es[\\/]index\.js)/,
    includeDependenciesRecursively: false,
  },
  {
    // 电话号码输入组件的完整号码库（110 个模块），只在 PhoneNumberInput 的懒组件里用。
    name: 'vendor-phone',
    test: /node_modules[\\/]libphonenumber-js[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // 密码强度评估（zxcvbn）+ 它的编辑距离依赖，只在密码输入组件的懒组件里用。
    name: 'vendor-zxcvbn',
    test: /node_modules[\\/](?:@zxcvbn-ts[\\/][^\\/]+|fastest-levenshtein)[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // markdown 渲染链（AI 面板的格式化输出）：markdown-it + 解析期依赖。
    // entities 不在这里 —— 它被 HTML 解析链共用，单独成组（见下）。
    name: 'vendor-markdown',
    test: /node_modules[\\/](?:markdown-it|linkify-it|mdurl|uc\.micro|punycode\.js)[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // HTML 实体解码表的纯数据包：拆成自己的 chunk，避免被 vendor 首屏静态收走。
    // 登录页已改用自研打字动画，不再依赖 parse5 / entities。
    name: 'vendor-entities',
    test: /node_modules[\\/]entities[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // 思维导图组件（单个大模块），只在 @walnut/ui-plugin 的 Mindmap 懒组件里用。
    name: 'vendor-mindmap',
    test: /node_modules[\\/]mind-elixir[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // 拖拽排序：sortablejs 与 @vueuse/integrations 的 useSortable（表格列拖拽 / 标签页拖拽）。
    // @vueuse/integrations 会 import 共享的 vue 与 @vueuse/core，所以关掉依赖递归。
    name: 'vendor-sortable',
    test: /node_modules[\\/](?:sortablejs|@vueuse[\\/]integrations)[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // 全局搜索（AppSearch）的模糊匹配库。
    name: 'vendor-fuse',
    test: /node_modules[\\/]fuse\.js[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // 虚拟列表（AI 会话列表）：@tanstack/vue-virtual 会 import 共享的 vue，关掉依赖递归。
    name: 'vendor-virtual',
    test: /node_modules[\\/]@tanstack[\\/](?:virtual-core|vue-virtual)[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // 截图 / 签名板：html-to-image（标签页右键截图）+ signature_pad（SignPad）。
    name: 'vendor-capture',
    test: /node_modules[\\/](?:html-to-image|signature_pad)[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // 新手引导（driver.js）。
    name: 'vendor-driver',
    test: /node_modules[\\/]driver\.js[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // WebAuthn 浏览器端（MFA 绑定 / 验证页）。
    name: 'vendor-webauthn',
    test: /node_modules[\\/]@simplewebauthn[\\/]browser[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // OPAQUE 客户端（单模块、含内联 WASM）：登录 / 改密 / 锁屏口令兜底。
    // 协议原语统一在 @walnut/client/auth/opaque 内动态 import；必须单独成组：否则
    // @serenity-kit/opaque 会被 vendor 组收走，而 vendor 是入口 chunk 的静态依赖。
    name: 'vendor-opaque',
    test: /node_modules[\\/]@serenity-kit[\\/]opaque[\\/]/,
  },
  {
    // 头像 / 图片裁剪：cropperjs 2.x 的 web component 家族（@cropper/*）。
    name: 'vendor-cropper',
    test: /node_modules[\\/](?:cropperjs|@cropper[\\/][^\\/]+)[\\/]/,
    includeDependenciesRecursively: false,
  },
  {
    // 富文本编辑器包装层 @tinymce/tinymce-vue 会 import 共享的 vue，关掉依赖递归
    // （tinymce 本体是从 public/ 直接加载的静态资源，不走 chunk）。
    name: 'vendor-tinymce',
    test: /node_modules[\\/]@tinymce[\\/]tinymce-vue[\\/]/,
    includeDependenciesRecursively: false,
  },
]

// https://vitejs.dev/config/
export default ({ mode }: ConfigEnv): UserConfig => {
  const root = cwd()

  const env = loadEnv(mode, envDir)

  const processedEnv = useBuildEnv(env)

  return {
    root,
    appType: 'spa',

    base: processedEnv.publicPath,
    envDir,
    publicDir,

    define: {
      // https://vue-i18n.intlify.dev/guide/advanced/optimization#feature-build-flags
      __VUE_I18N_FULL_INSTALL__: false,
      __VUE_I18N_LEGACY_API__: false,
      // https://github.com/fi3ework/vite-plugin-checker/issues/569
      // https://github.com/vuejs/core/issues/13202#issuecomment-2804421417
      'process.env.NODE_ENV': JSON.stringify('production'),
    },

    plugins: [...createVitePlugins(mode, processedEnv, pluginOptions)],

    resolve: {
      // `resolve.conditions` 是**替换**而不是追加（V13 的根因）：
      // 只写 `['source']` 会把 Vite 默认的 `module` / `browser` / `development|production` 一起抹掉，
      // 于是**每个 `exports` 映射里没有 `source` 分支的依赖都会落到 `default`**。tslib 正是如此：
      conditions: ['source', 'module', 'browser', 'development|production'],
      alias: {
        '@': pathResolve('src'),
        // https://github.com/axios/axios/issues/5000#issuecomment-1362395864
        'axios/lib': resolve(import.meta.dirname, './node_modules/axios/lib'),
      },
    },

    server: {
      host: processedEnv.host,

      port: processedEnv.port,

      proxy: createViteProxy(processedEnv),

      open: '/',

      hmr: {
        overlay: false,
      },
    },

    preview: {
      port: 8080,
      strictPort: true,
      host: true,
      open: true,
    },

    optimizeDeps: {
      // workspace 包有 source 条件直接消费源码，不应预构建
      include: Object.keys(pkg.dependencies).filter((i) => !i.startsWith('@walnut/')),
    },

    build: {
      // 不写 minify：Vite 8 的默认值就是 'oxc'（仓内没有 esbuild 依赖，显式写 'esbuild'
      // 只会制造第二个真源）。dropConsole / dropDebugger 只在下面 rolldownOptions.output.minify
      // 这一处表达。
      outDir: processedEnv.build.outDir,
      // 显式声明而不是依赖 Vite 的启发式（outDir 在 root 内才默认清空）：产物目录必须每次
      // 构建都是「本次输出」，不能混入上一版残留的 hash chunk。注意它只罩**真跑构建**这一半；
      // turbo 缓存命中不走 Vite，由 turbo.json 的 clean:build（prod 的 dist）/ clean:stage
      emptyOutDir: true,
      reportCompressedSize: false,
      // 路由级 CSS 拆分：仅入口/首屏 chunk 的样式阻塞渲染，懒路由样式随其 JS chunk 按需加载。
      // 历史上 `false` 的「code split would caused build css not work」来自旧构建链；Vite 8 下
      // 已在本仓生产构建 + 真实浏览器回归（/auth、公共协议页、/self-service、/system/policy-center）。
      cssCodeSplit: true,
      target: 'esnext',
      // 实验特性：共享 chunk 改动不再级联重哈希（实测 JS 重哈希 88→1、回访传输 1.59MB→80KB）。
      // 需原生 import map 与 import.meta.resolve（Chrome/Edge 105+、Firefox 108+、Safari 16.4+）。
      // VITE_BUILD_CSP/VITE_BUILD_LEGACY 可选，legacy 下本项关闭、renderBuiltUrl 互斥（详见 tooling/vite-config/README.md「已知限制」）。LINK https://vite.dev/guide/features#chunk-import-map-optimization
      chunkImportMap: resolveChunkImportMap(processedEnv.build.legacy),
      // 公开产物不生成 sourcemap：`.map` 会把源码随静态文件一起发布。错误监控如需
      // 还原堆栈，走单独的私有 sourcemap 产物（不进入公开 dist），由服务端 / 离线映射。
      sourcemap: false,

      // Vite 8: rollupOptions 已更名为 rolldownOptions
      // 兼容层会自动转换，但建议显式迁移
      rolldownOptions: {
        output: {
          format: 'es',
          // https://github.com/vitejs/vite-plugin-vue/issues/19#issuecomment-3087602546
          chunkFileNames: (assetInfo: { name: string }) => {
            const name =
              assetInfo.name.endsWith('.vue_vue_type_style_index_0_lang') ||
              assetInfo.name.endsWith('.vue_vue_type_script_setup_true_lang')
                ? assetInfo.name.split('.')[0]
                : assetInfo.name
            return `static/js/${name}-[hash].js`
          },
          entryFileNames: 'static/js/[name]-[hash].js',
          assetFileNames: 'static/[ext]/[name]-[hash].[ext]',

          // Vite 8: Rolldown 默认使用 onlyExplicitManualChunks 行为
          // manualChunks 在 Rolldown 中通过 codeSplitting 配置
          codeSplitting: {
            // 小公共 chunk 内联进入口/路由，减少首屏小请求；maxDuplicatedSize 默认 50KiB 限制复制。
            // 含样式模块的公共 chunk 不内联：cssCodeSplit 下内联会复制 CSS 且跨路由顺序不稳定；
            // 仅例外放行 @walnut/hoc 的 hoc.css（原先就随入口内联，拆出会新增阻塞 CSS 拖慢 LCP）。

            // LINK https://rolldown.rs/in-depth/inline-chunks
            inlineChunks: {
              maxSize: Number.POSITIVE_INFINITY,
              exclude:
                /^(?!.*[\\/]packages[\\/]platform-web[\\/]hoc[\\/]src[\\/]hoc\.css(?:\?|$)).*\.(css|scss|sass|less|styl|stylus|pcss|postcss|sss)(\?|$)/,
            },
            groups: [
              // 高优先级先匹配：这些组从 vendor 组手里接管自己的包与专属传递闭包
              ...LAZY_VENDOR_GROUPS.map((group) => ({ ...group, priority: 10 })),
              {
                name: 'vendor',
                test: /[\\/]node_modules[\\/]/,
              },
            ],
          },

          minify: processedEnv.build.dropConsole
            ? {
                compress: {
                  dropConsole: true,
                  dropDebugger: true,
                },
              }
            : undefined,
        },
      },
    },
  }
}
