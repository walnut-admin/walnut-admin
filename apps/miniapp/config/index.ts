import type { UserConfigExport } from '@tarojs/cli'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { defineConfig } from '@tarojs/cli'
import TsconfigPathsPlugin from 'tsconfig-paths-webpack-plugin'
import devConfig from './dev'
import prodConfig from './prod'

/**
 * 共享层的源码目录（P0 实验一，2026-12-04 M2）。
 *
 * 为什么是**真实路径**而不是包名 / 符号链接路径：
 *   - pnpm workspace 把 `@walnut/contract` 链接成 `apps/miniapp/node_modules/@walnut/contract`
 *     → `packages/platform-any/contract`；
 *   - webpack 默认 `resolve.symlinks: true`，模块的 resource 会还原成真实路径；
 *   - Taro 的 `compile.include` 是**按 resource 路径**匹配的（`rule.include.unshift(...)`），
 *     写包名或 node_modules 符号链接路径都匹配不上。
 * 所以这里先 `realpathSync` 再尾斜杠归一，同时给下面 webpackChain 的 alias 用同一份。
 *
 * 只纳入 platform-any 的纯 TS 包：
 *   - `@walnut/contract`（src 是 TS）、`@walnut/utils`（包目录名是 utils-core）；
 *   - `@walnut/types` 是纯 `.d.ts` + 零运行时，`import type` 由 Babel 直接擦除，
 *     不需要也不应该进编译白名单。
 */
const CONTRACT_SRC = fs
  .realpathSync(path.resolve(process.cwd(), '../../packages/platform-any/contract/src'))
  .replace(/\\/g, '/')
const UTILS_SRC = fs
  .realpathSync(path.resolve(process.cwd(), '../../packages/platform-any/utils-core/src'))
  .replace(/\\/g, '/')

const SHARED_SOURCE_ROOTS = [CONTRACT_SRC, UTILS_SRC]

/** webpack rule.include 的函数形态：跨平台（Windows 反斜杠 / POSIX 正斜杠）都能匹配。 */
function isSharedSource(filename: string): boolean {
  const normalized = filename.replace(/\\/g, '/')
  return SHARED_SOURCE_ROOTS.some((root) => normalized.startsWith(`${root}/`))
}

/** webpack-chain 的最小结构形状（只声明本配置用到的三个方法）。 */
interface MiniWebpackChain {
  resolve: {
    plugin: (name: string) => { use: (plugin: unknown) => void }
    alias: { set: (name: string, value: string) => void }
  }
}

/** Taro 的 merge 签名（`@tarojs/cli` 只导出 UserConfigExport，不导出 WebpackMerge）。 */
type WebpackMerge = (...configs: Array<object | null | undefined>) => object

export default defineConfig<'webpack5'>(async (merge: WebpackMerge) => {
  const baseConfig: UserConfigExport<'webpack5'> = {
    projectName: '@walnut/miniapp',
    // 模板要求一个构建日期（Taro 用它写进产物元信息）；不代表业务版本。
    date: '2026-12-04',
    designWidth: 750,
    deviceRatio: {
      640: 2.34 / 2,
      750: 1,
      375: 2,
      828: 1.81 / 2,
    },
    sourceRoot: 'src',
    outputRoot: 'dist',
    plugins: [],
    defineConstants: {},
    copy: {
      patterns: [],
      options: {},
    },
    framework: 'vue3',
    // D4：Taro 自带 Webpack5。**prebundle 关闭**：它只在 dev 默认开启，会再套一层
    // esbuild 子编译（在 pnpm `hoist: false` 下多一层 loader / 依赖解析面）；本仓本来
    // 就有 turbo 缓存，预打包收益很小。关掉后 dev / prod 走同一条主编译路径。
    compiler: {
      type: 'webpack5',
      prebundle: {
        enable: false,
      },
    },
    // Taro 的 Webpack 持久化缓存默认关（模板同值）：本仓构建由 turbo 缓存，双层缓存
    // 只会让「改了共享包源码却没重编」的排查变复杂。
    cache: {
      enable: false,
    },
    mini: {
      // P0 实验一的核心开关：把 pnpm 符号链接过来的共享包源码从 `node_modules` 豁免里
      // 拉回 Babel 编译链。Taro 默认只编译 `src/**` 与自己名下的 taro 包。
      compile: {
        include: [isSharedSource],
      },
      postcss: {
        pxtransform: {
          // 750 设计稿 + rpx：Taro 默认行为，骨架先保持模板值。
          enable: true,
          config: {},
        },
        cssModules: {
          // 本批零业务组件，不开 CSS Modules；开的时候按模板的命名模式接。
          enable: false,
          config: {
            namingPattern: 'module',
            generateScopedName: '[name]__[local]___[hash:base64:5]',
          },
        },
      },
      webpackChain(chain: MiniWebpackChain) {
        // `@/*` → `src/*`，与 tsconfig 的 paths 同源（配置由 tsconfig-paths-webpack-plugin
        // 运行时读取，避免再手抄一份 alias 表）。
        chain.resolve.plugin('tsconfig-paths').use(TsconfigPathsPlugin)

        // 注意：`@tarojs/taro-loader` 的解析**不在这里修**。Taro 往 entry 注入裸包名
        // loader 后由 Node `require` 加载，走不到 webpack 的 resolveLoader；pnpm
        // `hoist: false` 下必须把它公开提升到仓库根（见 pnpm-workspace.yaml 的
        // publicHoistPattern 条目，2026-12-04 实测）。本文件只负责共享包 alias 与编译白名单。

        // Taro 的 mini 端 resolver 只配 `mainFields`，不认 package.json `exports` 里的
        // `source` 条件（见 @tarojs/webpack5-runner 的 MiniBaseConfig）。不 alias 的话
        // `@walnut/contract` 会解析到 `dist/index.js` —— 那既绕过了 P0 要验证的「编译
        // 共享包源码」，也要求先跑一次 tsdown 构建。alias 到**包内 src 目录**（不是单个
        // index.ts）：`@walnut/contract` 走目录 index、`@walnut/contract/id` 这类子路径
        // 按前缀拼上后再补 `.ts` 扩展名，两种写法都落到源码。
        // 编译层由上面的 `compile.include` 放行，Babel 才会把 TS 擦掉 —— 两层缺一不可
        // （只 alias 不 include → 产物里留着 TS 语法）。
        chain.resolve.alias.set('@walnut/contract', CONTRACT_SRC)
        chain.resolve.alias.set('@walnut/utils', UTILS_SRC)
      },
    },
  }

  if (process.env.NODE_ENV === 'development') {
    return merge({}, baseConfig, devConfig)
  }
  return merge({}, baseConfig, prodConfig)
})
