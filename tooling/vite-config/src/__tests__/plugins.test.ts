import type { ViteConfigPluginsOptions } from '../types.ts'
import { describe, expect, it, vi } from 'vitest'
import { useBuildEnv } from '../env/use-build-env.ts'
import { createVitePlugins } from '../plugins/index.ts'
import { createLegacyPlugin } from '../plugins/legacy.ts'

/**
 * vite-plugin-csp-guard@4.0.1 的发布包损坏：dist 缺失其代码引用的
 * `dist/internal/bin-trie-flags.js`，纯 Node ESM / Vitest 加载即
 * SyntaxError（rolldown 构建不受影响）。本文件只断言「我们的开关逻辑
 * 是否挂上插件名」，上游行为不在测试面内 —— stub 掉加载即可。
 * 上游修复发布后可移除本 mock。
 */
vi.mock('vite-plugin-csp-guard', () => {
  const csp = (options?: Record<string, unknown>) => ({ name: 'vite-plugin-csp-guard', options })
  return { default: csp, csp }
})
vi.mock('@iconify/tools', () => {
  const IconSet = class {
    data: unknown
    constructor(data: unknown) {
      this.data = data
    }
  }
  return { IconSet }
})
vi.mock('@iconify/utils', () => ({ getIcons: () => ({}) }))

const CSP_PLUGIN = 'vite-plugin-csp-guard'
const SENTRY_PLUGIN = 'sentry-vite-plugin'
// @vitejs/plugin-legacy 一个工厂返回三支插件
const LEGACY_PLUGINS = [
  'vite:legacy-config',
  'vite:legacy-generate-polyfill-chunk',
  'vite:legacy-post-process',
]

/** `useBuildEnv` 的输入：一份全部关闭的基线，用例只覆盖关心的键 */
const BASE_ENV: Record<string, string> = {
  VITE_PORT: '3100',
  VITE_HOST: '127.0.0.1',
  VITE_APP_TITLE: 'Walnut Test',
  VITE_PUBLIC_PATH: '/',
  VITE_PROXY: JSON.stringify([
    [1, '/api', 'http://127.0.0.1:3000/w/v1'],
    [0, '/ws', 'ws://127.0.0.1:3000/w/v1', ''],
  ]),
  VITE_GA_ID: '',
  VITE_DEV_CSP: 'false',
  VITE_BUILD_OUT_DIR: 'dist',
  VITE_BUILD_OBFUSCATOR: 'false',
  VITE_BUILD_DROP_CONSOLE: 'false',
  VITE_BUILD_CDN: 'false',
  VITE_BUILD_COMPRESSION: 'false',
  VITE_BUILD_ANALYZER: 'false',
  VITE_BUILD_BANNER: 'false',
  VITE_BUILD_DISABLE_BROWSER_DEVTOOL: 'false',
  VITE_BUILD_CSP: 'false',
  VITE_BUILD_LEGACY: 'false',
  VITE_BUILD_SENTRY: 'false',
  VITE_BUILD_SENTRY_DSN: '',
  VITE_BUILD_SENTRY_ORG: '',
  VITE_BUILD_SENTRY_PROJECT: '',
  VITE_BUILD_SENTRY_AUTH_TOKEN: '',
}

/** 与 `apps/admin/vite.config.ts` 同形，只把包名换成测试用的假名 */
function makeOptions(): ViteConfigPluginsOptions {
  return {
    pkg: {
      name: '@walnut/fake-admin',
      version: '0.0.0',
      description: 'plugin table test',
      author: { name: 'test' },
      homepage: 'https://example.com',
      dependencies: {},
    },
    isCustomElement: () => false,
    componentsDirs: ['src/components'],
    componentsDtsPath: 'types/generated/components.d.ts',
    componentsResolvers: [],
    iconify: {
      online: true,
      treeshake: false,
      customPrefix: 'w-svg',
      sets: ['ant-design'],
      scanPaths: ['src/**/*.{vue,ts,tsx}'],
      svgDir: '.svg',
    },
    checkerWatchPath: 'src',
  }
}

/** 插件表里可能嵌数组（legacy / sentry 的工厂返回数组），展平成 name 列表 */
function pluginNames(option: unknown): string[] {
  if (!option) {
    return []
  }
  if (Array.isArray(option)) {
    return (option as unknown[]).flatMap(pluginNames)
  }
  const name = (option as { name?: unknown }).name
  return typeof name === 'string' ? [name] : []
}

function namesFor(mode: string, overrides: Record<string, string> = {}): string[] {
  return pluginNames(
    createVitePlugins(mode, useBuildEnv({ ...BASE_ENV, ...overrides }), makeOptions()),
  )
}

function legacyNames(names: string[]): string[] {
  return names.filter((name) => name.startsWith('vite:legacy'))
}

describe('createVitePlugins 的开关型插件', () => {
  it('生产构建、开关全关时没有 CSP / legacy / Sentry', () => {
    const names = namesFor('production')

    expect(names).not.toContain(CSP_PLUGIN)
    expect(names).not.toContain(SENTRY_PLUGIN)
    expect(legacyNames(names)).toEqual([])
  })

  it('开关 VITE_BUILD_SENTRY=true 才挂 Sentry（回归锚：以前对对象求真、恒为真）', () => {
    const names = namesFor('production', {
      VITE_BUILD_SENTRY: 'true',
      VITE_BUILD_SENTRY_DSN: 'https://key@sentry.example/1',
      VITE_BUILD_SENTRY_ORG: 'walnut',
      VITE_BUILD_SENTRY_PROJECT: 'admin',
      VITE_BUILD_SENTRY_AUTH_TOKEN: 'token',
    })

    expect(names).toContain(SENTRY_PLUGIN)
  })

  it('开关 VITE_BUILD_CSP=true 才在生产构建里挂 CSP', () => {
    const names = namesFor('production', { VITE_BUILD_CSP: 'true' })

    expect(names).toContain(CSP_PLUGIN)
  })

  it('只开 VITE_DEV_CSP 时生产构建不挂 CSP', () => {
    const names = namesFor('production', { VITE_DEV_CSP: 'true' })

    expect(names).not.toContain(CSP_PLUGIN)
  })

  it('开发模式 VITE_DEV_CSP=true 才挂 CSP', () => {
    const names = namesFor('development', { VITE_DEV_CSP: 'true' })

    expect(names).toContain(CSP_PLUGIN)
  })

  it('只开 VITE_BUILD_CSP 时开发模式不挂 CSP', () => {
    const names = namesFor('development', { VITE_BUILD_CSP: 'true' })

    expect(names).not.toContain(CSP_PLUGIN)
  })

  it('开关 VITE_BUILD_LEGACY=true 才挂 legacy 的三支插件', () => {
    const names = namesFor('production', { VITE_BUILD_LEGACY: 'true' })

    expect(legacyNames(names)).toEqual(LEGACY_PLUGINS)
  })
})

describe('legacy 的现代目标（顶层 await 的回归锚）', () => {
  it('build.target 不含 es2020：它低于 ES2022，会让顶层 await 直接构建失败', async () => {
    const configPlugin = createLegacyPlugin().find((plugin) => plugin.name === 'vite:legacy-config')
    expect(configPlugin, 'legacy 的 config 插件不见了').toBeTruthy()

    // 插件的 config 钩子会**原地改写**传进去的 config.build.target（返回值里只有 define）
    interface LegacyConfig {
      build: { target?: unknown }
    }
    const config: LegacyConfig = { build: {} }
    const hook = configPlugin?.config as
      | ((config: LegacyConfig, env: unknown) => unknown)
      | undefined
    await hook?.(config, { command: 'build', mode: 'production' })

    expect(Array.isArray(config.build.target)).toBe(true)
    expect(config.build.target).toContain('chrome105')
    expect(config.build.target).not.toContain('es2020')
  })
})
