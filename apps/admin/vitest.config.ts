import type { Plugin } from 'vite'
import { resolve } from 'node:path'
import { playwright } from '@vitest/browser-playwright'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import { transformWithOxc } from 'vite'
import { configDefaults } from 'vitest/config'
import { compileScript, parse } from 'vue/compiler-sfc'

/**
 * 唯一走真实 Chromium 的组件测试：`PolicyCatalogGroups` 的可视布局 / 横向滚动 / 折叠交互
 * 无法在 jsdom 里验证（无布局、ResizeObserver 需 stub）。其余测试继续留在 jsdom project。
 */
const BROWSER_TEST_FILE = 'src/views/system/policy-center/__tests__/policy-catalog-groups.test.ts'

/**
 * 只为测试挂载「纯展示型本地组件」的最小 `.vue` 转换（不引入完整 Vite 插件表 / CSS / auto-import）。
 * 编译 `<script setup>` + 内联模板后再交给 Vite 的 TS 转换；样式块忽略（测试只断言行为与文本）。
 */
function testVueSfcPlugin(): Plugin {
  return {
    name: 'walnut-admin-test-vue-sfc',
    enforce: 'pre',
    async transform(code, id) {
      if (!id.endsWith('.vue')) return null

      const filename = id.split('?')[0] ?? id
      const { descriptor, errors } = parse(code, { filename })
      if (errors.length > 0) throw new Error(String(errors[0]))

      const compiled = compileScript(descriptor, { id: filename, inlineTemplate: true })
      const transformed = await transformWithOxc(compiled.content, `${filename}.ts`, {
        lang: 'ts',
        sourcemap: true,
      })

      return { code: transformed.code, map: transformed.map }
    },
  }
}

/**
 * admin 的单元测试以「不依赖浏览器运行时」的纯逻辑为主（3A 的 AT 内存化 / sessionKey
 * 存储与跨标签同步 / restore 守卫决策）。完整应用启动、OPAQUE 与路由装配仍由 e2e 覆盖。
 *
 * 不给 admin 复制一份完整 Vite 配置：测试若 import 到 store / 组件全图，会把 AES / IndexedDB /
 * WASM 一起拖进来；这些模块按「纯函数 + 注入依赖」写作，测试只碰它们本身。
 * 例外：策略中心目录分组的 Naive UI 渲染回归测试需要挂载单个展示组件（`PolicyCatalogGroups`），
 * 用上面的最小 SFC 转换即可，不引入应用级依赖图。
 */
const adminTestPlugins = [testVueSfcPlugin()]
const adminTestAlias = {
  '@': resolve(import.meta.dirname, 'src'),
}
const adminTestBase = {
  // 本包存在多个文件对同一模块（如 app-geo-ip）给出不同 vi.mock；共享的 isolate:false
  // 会让先加载的 mock 泄漏到后续文件，CI 文件顺序变化时出现「本地绿、CI 红」。
  // 此包显式开启 per-file 隔离，保证顺序无关；其余包仍走共享预设。
  isolate: true,
  // 隔离后每个文件新建 jsdom 环境，个别真实 WebCrypto + IndexedDB + manager 流程
  // 在冷环境下会超过默认 5s；给足预算，避免把环境启动成本误判成功能回归。
  testTimeout: 15_000,
}

export default defineWalnutVitestConfig({
  environment: 'jsdom',
  plugins: adminTestPlugins,
  test: {
    ...adminTestBase,
    alias: adminTestAlias,
    // 一个测试文件只被一个 project 收集：unit 排除 browser 候选，browser 只收候选。
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts', 'src/**/*.spec.ts'],
          exclude: [...configDefaults.exclude, BROWSER_TEST_FILE],
        },
      },
      {
        // 不用默认继承：内联 project 继承根配置走 Vite mergeConfig，数组是**拼接**而不是覆盖，
        // 根 include 会把全部单测文件一起塞进 browser project。这里显式重述最小的 Vite 配置。
        extends: false,
        plugins: adminTestPlugins,
        define: {
          __VUE_OPTIONS_API__: 'true',
          __VUE_PROD_DEVTOOLS__: 'false',
          __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
        },
        test: {
          ...adminTestBase,
          name: 'browser',
          alias: adminTestAlias,
          include: [BROWSER_TEST_FILE],
          // Browser Mode 自带浏览器环境，不加载 jsdom。
          environment: 'node',
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            viewport: { width: 1280, height: 800 },
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
})
