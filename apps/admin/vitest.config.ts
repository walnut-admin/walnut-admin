import type { Plugin } from 'vite'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { playwright } from '@vitest/browser-playwright'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import UnoCSS from 'unocss/vite'
import { transformWithOxc } from 'vite'
import { configDefaults } from 'vitest/config'
import { compileScript, compileStyleAsync, parse } from 'vue/compiler-sfc'

/**
 * 只走真实 Chromium 的组件测试：这些用例依赖真实布局 / 样式计算（jsdom 无布局）。
 * - `PolicyCatalogGroups`：折叠后的可视布局 / 横向滚动 / 折叠交互；
 * - `CodeBlock`：UnoCSS 生成的 sticky 表头在真实滚动容器里的吸顶行为。
 * 其余测试继续留在 jsdom / node project。
 */
const BROWSER_TEST_FILES = [
  'src/views/system/policy-center/__tests__/policy-catalog-groups.test.ts',
  'src/components/Global/AI/components/message/__tests__/code-block-sticky-header.test.ts',
  'src/components/Global/AI/components/ui/__tests__/status-dot.test.ts',
]

/** 浏览器样式环境：真实的 UnoCSS 产物 + 全局 reset / main.css（见 test/browser-setup.ts）。 */
const BROWSER_SETUP_FILE = resolve(import.meta.dirname, 'test/browser-setup.ts')

/**
 * 不依赖浏览器运行时的单测（独立 node project）。
 *
 * 准入证据：逐个在 node environment 实测通过，且不引用 window / document / Web Storage /
 * IndexedDB / WebCrypto / DOM 挂载；依赖其中任一项的测试（含只调用 WebCrypto 的）仍留在
 * jsdom 的 unit project。清单显式列出而非按目录猜：同一 `__tests__` 目录常同时有纯逻辑与
 * 挂载组件的测试。新增测试默认归 unit（jsdom）；要迁入 node 清单，先证明并实测不依赖 DOM。
 */
const NODE_TEST_FILES = [
  'src/api/system/__tests__/policy-center.test.ts',
  'src/App/src/__tests__/bootstrap-failure-copy.test.ts',
  'src/components/Advanced/CRUD/__tests__/utils.test.ts',
  'src/components/UI/Table/src/utils/__tests__/action-auth.test.ts',
  'src/hooks/__tests__/useVisitorReadonly.test.ts',
  'src/layout/default/TheHeader/src/__tests__/user-center-route.test.ts',
  'src/router/guard/modules/__tests__/before-each.test.ts',
  'src/router/guard/modules/__tests__/device-block.test.ts',
  'src/router/guard/modules/__tests__/restore-auth.test.ts',
  'src/router/routes/__tests__/device-routes.test.ts',
  'src/router/utils/__tests__/dynamic-routes.test.ts',
  'src/socket/__tests__/connection.test.ts',
  'src/socket/__tests__/force-quit.test.ts',
  'src/socket/__tests__/force-quit-notice.test.ts',
  'src/socket/__tests__/instance.test.ts',
  'src/store/modules/app/__tests__/session-key-storage.test.ts',
  'src/store/modules/app/__tests__/sign-recovery.test.ts',
  'src/store/modules/user/__tests__/login-export-key.test.ts',
  'src/store/modules/user/__tests__/role-switch.test.ts',
  'src/store/modules/user/__tests__/session-key-sync.test.ts',
  'src/store/modules/user/__tests__/signout-single-flight.test.ts',
  'src/store/modules/user/__tests__/user-permission.test.ts',
  'src/utils/auth/__tests__/access-token-payload.test.ts',
  'src/utils/auth/__tests__/visitor.test.ts',
  'src/utils/desktop/__tests__/device-login-flow.test.ts',
  'src/utils/desktop/__tests__/loopback-probe.test.ts',
  'src/utils/desktop/__tests__/qr-deep-link.test.ts',
  'src/utils/http/business/__tests__/aes-key-40012-self-heal.test.ts',
  'src/utils/http/business/__tests__/error-effects.test.ts',
  'src/utils/http/business/__tests__/error-flow.integration.test.ts',
  'src/utils/http/business/__tests__/error-flow-state.test.ts',
  'src/utils/http/business/__tests__/error-presentation.test.ts',
  'src/utils/http/business/__tests__/legacy-compat.test.ts',
  'src/utils/http/business/__tests__/mfa-route-guard.test.ts',
  'src/utils/http/business/__tests__/overrides.test.ts',
  'src/utils/http/business/__tests__/refresh-share.test.ts',
  'src/utils/http/business/__tests__/refresh-token.integration.test.ts',
  'src/utils/http/business/__tests__/session-auth-sdk.test.ts',
  'src/utils/http/business/__tests__/session-end-race.integration.test.ts',
  'src/utils/http/business/__tests__/session-end-revoke.test.ts',
  'src/utils/http/business/__tests__/session-end-stale-40102.integration.test.ts',
  'src/utils/http/business/__tests__/session-key.test.ts',
  'src/utils/http/business/__tests__/signfree-bootstrap.test.ts',
  'src/utils/http/interceptors/response/__tests__/duplicateAuth.test.ts',
  'src/utils/http/interceptors/response/__tests__/sensitiveVerify.test.ts',
  'src/utils/privacy/__tests__/contact-mask.test.ts',
  'src/views/app/self-service/__tests__/self-service.test.ts',
  'src/views/app/self-service/__tests__/self-service-actions.test.ts',
  'src/views/auth/src/__tests__/capability-tabs.test.ts',
  'src/views/auth/src/__tests__/title-typing.test.ts',
  'src/views/auth/src/common/__tests__/qr-login.test.ts',
  'src/views/desktop/diagnostics/__tests__/status-rows.test.ts',
  'src/views/error/__tests__/error-locale-keys.test.ts',
  'src/views/error/MfaVerified/__tests__/trusted.test.ts',
  'src/views/me/tabs/security/tab2/__tests__/mfa-actions.test.ts',
  'src/views/me/tabs/security/tab3/__tests__/session-model.test.ts',
  'src/views/system/auth-policy/__tests__/locale-keys.test.ts',
  'src/views/system/auth-policy/__tests__/policy.test.ts',
  'src/views/system/policy-center/__tests__/messages.test.ts',
  'src/views/system/policy-center/__tests__/policy-center.test.ts',
  'src/views/system/role/__tests__/menu-tree.test.ts',
  'src/views/system/user/__tests__/locale-keys.test.ts',
  'src/views/system/user/__tests__/user-detail.test.ts',
  'src/views/system/user/__tests__/user-view-wiring.test.ts',
]

const VUE_STYLE_QUERY = '?vue&type=style'
const ADMIN_ROOT = resolve(import.meta.dirname)

/**
 * 把 Vite 的模块 id 统一成可 `readFile` 的绝对路径（query 由调用方剥离）。
 * unit/jsdom 下相对 `.vue` import 的 id 会是根相对 `/src/...`（不是盘符绝对路径）；
 * 兼容盘符 / UNC / `/@fs/` / `file://` / Windows 反斜杠。
 */
function toAbsoluteSfcPath(filename: string) {
  let filePath = filename.replace(/\\/g, '/')
  if (/^file:\/\//i.test(filePath)) {
    try {
      filePath = fileURLToPath(filePath).replace(/\\/g, '/')
    } catch {
      // Vite 偶尔给的是没有盘符的 `file:///src/...`（Windows 上不是合法 file URL）；
      // 去掉 scheme 后按根相对路径处理，避免 fileURLToPath 抛 TypeError。
      filePath = filePath.replace(/^file:\/\/(?:localhost)?/i, '')
      if (/^\/[a-z]:\//i.test(filePath)) filePath = filePath.slice(1)
    }
  }
  if (filePath.startsWith('/@fs/')) filePath = filePath.slice('/@fs/'.length)
  if (/^\/[a-z]:\//i.test(filePath)) filePath = filePath.slice(1)
  if (/^[a-z]:\//i.test(filePath) || filePath.startsWith('//')) return filePath
  if (filePath.startsWith('/')) {
    const rooted = resolve(ADMIN_ROOT, filePath.slice(1)).replace(/\\/g, '/')
    // 根相对 id 优先解析到 admin root；POSIX 上真实绝对路径（存在）才原样保留。
    return existsSync(rooted) || !existsSync(filePath) ? rooted : filePath
  }
  return resolve(ADMIN_ROOT, filePath).replace(/\\/g, '/')
}

/** 与 `@vitejs/plugin-vue` 相同的 scoped id 口径：同一文件的脚本与样式用同一个 `data-v-xxxx`。 */
function sfcStyleHash(filename: string) {
  return createHash('sha256').update(filename.replace(/\\/g, '/')).digest('hex').slice(0, 8)
}

function styleModuleId(
  filename: string,
  style: { scoped?: boolean; lang?: string },
  index: number,
  hash: string,
) {
  const scopedQuery = style.scoped ? `&scoped=${hash}` : ''
  // Vite 的 CSS 管线按 `*.css` 请求识别样式模块；预处理器语言同理（如 `&lang.less`）。
  return `${toAbsoluteSfcPath(filename)}${VUE_STYLE_QUERY}&index=${index}${scopedQuery}&lang.${style.lang ?? 'css'}`
}

/**
 * 测试专用最小 `.vue` 转换：编译脚本/模板并编译 `<style>`（scoped / `:deep()` → Vite CSS 管线）。
 * 不挂 admin 完整插件表：校验/图标/checker/压缩混淆依赖构建上下文，会把单测拖进应用全图。
 * UnoCSS 与全局 reset/main.css 仅由 browser project 注入（adminBrowserTestPlugins / browser-setup.ts）。
 * 自动组件注册不启用：测试显式 import/注册组件，它只是构建期便利，不影响样式能力。
 */
function testVueSfcPlugin(): Plugin {
  return {
    name: 'walnut-admin-test-vue-sfc',
    enforce: 'pre',
    resolveId(id) {
      if (!id.includes(VUE_STYLE_QUERY)) return null
      const [rawPath, query = ''] = id.split('?')
      // 必须返回绝对文件路径：Vitest 会用模块 id 生成 `import.meta.url` 与 CJS `require`；
      // 根相对 `/src/...` 在 Windows 上会被拼成 `file:///src/...`（非法 file URL）而抛错。
      return `${toAbsoluteSfcPath(rawPath ?? id)}?${query}`
    },
    async load(id) {
      if (!id.includes(VUE_STYLE_QUERY)) return null
      const [rawFilename, query = ''] = id.split('?')
      if (!rawFilename) return null
      const filename = toAbsoluteSfcPath(rawFilename)
      const index = Number(new URLSearchParams(query).get('index') ?? 0)
      const source = await readFile(filename, 'utf-8')
      const { descriptor, errors } = parse(source, { filename })
      if (errors.length > 0) throw new Error(String(errors[0]))
      const style = descriptor.styles[index]
      if (!style) return null

      const compiled = await compileStyleAsync({
        source: style.content,
        filename,
        id: `data-v-${sfcStyleHash(filename)}`,
        scoped: style.scoped,
        ...(style.lang && style.lang !== 'css'
          ? { preprocessLang: style.lang as 'less' | 'sass' | 'scss' | 'styl' | 'stylus' }
          : {}),
      })
      if (compiled.errors.length > 0) throw new Error(String(compiled.errors[0]))
      return compiled.code
    },
    async transform(code, id) {
      if (!id.endsWith('.vue')) return null

      const filename = toAbsoluteSfcPath(id.split('?')[0] ?? id)
      const { descriptor, errors } = parse(code, { filename })
      if (errors.length > 0) throw new Error(String(errors[0]))

      const hash = sfcStyleHash(filename)
      const hasScoped = descriptor.styles.some((style) => style.scoped)
      const compiled = compileScript(descriptor, {
        id: filename,
        inlineTemplate: true,
        genDefaultAs: '_sfc_main',
      })
      const transformed = await transformWithOxc(compiled.content, `${filename}.ts`, {
        lang: 'ts',
        sourcemap: true,
      })

      const styleImports = descriptor.styles
        .map(
          (style, index) => `import ${JSON.stringify(styleModuleId(filename, style, index, hash))}`,
        )
        .join('\n')
      const scopeId = hasScoped ? `_sfc_main.__scopeId = ${JSON.stringify(`data-v-${hash}`)}` : ''

      return {
        code: [styleImports, transformed.code, scopeId, 'export default _sfc_main']
          .filter(Boolean)
          .join('\n'),
        map: transformed.map,
      }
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
/** 仅 browser project：真实的 UnoCSS 产物（与 uno.config.ts / 生产同一份配置）。 */
const adminBrowserTestPlugins = [
  ...adminTestPlugins,
  UnoCSS({ configFile: resolve(import.meta.dirname, 'uno.config.ts') }),
]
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
    // 一个测试文件只被一个 project 收集：node 只收显式清单，unit 排除 node 清单与 browser 候选，
    // browser 只收候选。
    projects: [
      {
        // 不用默认继承：内联 project 继承根配置走 Vite mergeConfig，include 数组会拼接，
        // 根 include 会把全部单测塞进 node project。这里显式重述 node 需要的最小配置。
        extends: false,
        plugins: adminTestPlugins,
        test: {
          ...adminTestBase,
          name: 'node',
          environment: 'node',
          alias: adminTestAlias,
          include: NODE_TEST_FILES,
          // 共享预设的自动复位钩子；extends:false 后必须显式带上，保持与 unit 相同的隔离语义。
          restoreMocks: true,
          unstubEnvs: true,
          unstubGlobals: true,
        },
      },
      {
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts', 'src/**/*.spec.ts'],
          exclude: [...configDefaults.exclude, ...BROWSER_TEST_FILES, ...NODE_TEST_FILES],
        },
      },
      {
        // 不用默认继承：内联 project 继承根配置走 Vite mergeConfig，数组是**拼接**而不是覆盖，
        // 根 include 会把全部单测文件一起塞进 browser project。这里显式重述最小的 Vite 配置。
        extends: false,
        plugins: adminBrowserTestPlugins,
        define: {
          __VUE_OPTIONS_API__: 'true',
          __VUE_PROD_DEVTOOLS__: 'false',
          __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
        },
        test: {
          ...adminTestBase,
          name: 'browser',
          alias: adminTestAlias,
          include: BROWSER_TEST_FILES,
          setupFiles: [BROWSER_SETUP_FILE],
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
