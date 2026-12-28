import type { Plugin, ResolvedConfig } from 'vite'
import type { IconifyPluginOptions } from './types.ts'
import path from 'node:path'
import process from 'node:process'
import { handleProductionMode } from './build.ts'
import {
  DEFAULT_ICONIFY_OPTIONS,
  iconBundleCodeMap,
  iconListCodeMap,
  RESOLVED_VIRTUAL_MODULE_ICON_BUNDLE,
  RESOLVED_VIRTUAL_MODULE_ICON_LIST,
  RESOLVED_VIRTUAL_MODULE_ICON_SET,
  VIRTUAL_MODULE_ICON_BUNDLE,
  VIRTUAL_MODULE_ICON_LIST,
  VIRTUAL_MODULE_ICON_SET,
} from './const.ts'
import { handleDevelopmentMode, handleHotUpdate } from './dev.ts'

/** 用 handler 认的同一组 ID 生成精确匹配的 filter，避免 filter 与守卫两处漂移。 */
function exactIdFilter(ids: readonly string[]) {
  const escaped = ids.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^(?:${escaped.join('|')})$`)
}

/**
 * Rolldown/Vite hook filter：本插件只认三个 virtual:icon 模块
 * （resolveId 收裸 ID，load 收带 `\0` 前缀的 resolved ID）。
 * filter 在 Rust 侧先判，不匹配就不跨 FFI 进 JS；handler 内原有守卫保留，
 * 让不支持 hook filter 的宿主仍走原逻辑。
 */
const VIRTUAL_MODULE_ID_FILTER = exactIdFilter([
  VIRTUAL_MODULE_ICON_BUNDLE,
  VIRTUAL_MODULE_ICON_LIST,
  VIRTUAL_MODULE_ICON_SET,
])
const RESOLVED_VIRTUAL_MODULE_ID_FILTER = exactIdFilter([
  RESOLVED_VIRTUAL_MODULE_ICON_BUNDLE,
  RESOLVED_VIRTUAL_MODULE_ICON_LIST,
  RESOLVED_VIRTUAL_MODULE_ICON_SET,
])

/**
 * Create icon processing plugin
 * @param {IconifyPluginOptions} [options] - Plugin configuration options
 * @returns {Plugin} Vite plugin instance
 */
export function IconifyPlugin(options?: IconifyPluginOptions): Plugin {
  const mergedOptions = { ...DEFAULT_ICONIFY_OPTIONS, ...(options || {}) }
  const getCurrentOpts = () => JSON.parse(JSON.stringify(mergedOptions))
  const currentOpts = getCurrentOpts()
  const { sets, customPrefix } = currentOpts

  const setsCopy = [...sets]
  if (!setsCopy.includes(customPrefix)) {
    setsCopy.unshift(customPrefix)
  }
  mergedOptions.sets = setsCopy

  let pluginConfig: ResolvedConfig

  return {
    name: 'vite-plugin-icon-bundle',

    // Execute after Vite configuration resolution is complete
    async configResolved(resolvedConfig) {
      pluginConfig = resolvedConfig
    },

    // Resolve virtual module ID（filter 让非虚拟说明符不进入 JS；守卫保留）
    resolveId: {
      filter: { id: VIRTUAL_MODULE_ID_FILTER },
      handler(id) {
        if (id === VIRTUAL_MODULE_ICON_LIST) {
          return RESOLVED_VIRTUAL_MODULE_ICON_LIST
        }
        if (id === VIRTUAL_MODULE_ICON_SET) {
          return RESOLVED_VIRTUAL_MODULE_ICON_SET
        }
        if (id === VIRTUAL_MODULE_ICON_BUNDLE) {
          return RESOLVED_VIRTUAL_MODULE_ICON_BUNDLE
        }
      },
    },

    // Load virtual module content（filter 只放行三个 resolved 虚拟 ID；守卫保留）
    load: {
      filter: { id: RESOLVED_VIRTUAL_MODULE_ID_FILTER },
      async handler(id) {
        if (id === RESOLVED_VIRTUAL_MODULE_ICON_BUNDLE) {
          return iconBundleCodeMap.get('default')
        }
        if (id === RESOLVED_VIRTUAL_MODULE_ICON_LIST) {
          return iconListCodeMap.get('default')
        }
        if (id === RESOLVED_VIRTUAL_MODULE_ICON_SET) {
          return `export default ${JSON.stringify(setsCopy)};`
        }
      },
    },

    // Handle HMR
    async handleHotUpdate(ctx) {
      await handleHotUpdate(ctx, getCurrentOpts)
    },

    // Also handle HMR
    configureServer(server) {
      const svgDir = path.resolve(process.cwd(), getCurrentOpts().svgDir)

      // Let chokidar monitor this directory
      server.watcher.add(svgDir)

      server.watcher.on('add', (file) => {
        if (file.endsWith('.svg') && file.startsWith(svgDir)) {
          // Simulate triggering Vite hot update
          server.watcher.emit('change', file)
        }
      })

      server.watcher.on('unlink', (file) => {
        if (file.endsWith('.svg') && file.startsWith(svgDir)) {
          server.watcher.emit('change', file)
        }
      })
    },

    // Execute icon processing logic at the start of build
    async buildStart() {
      try {
        const isDev = pluginConfig.mode === 'development'

        if (isDev) {
          await handleDevelopmentMode(getCurrentOpts())
        } else {
          await handleProductionMode(getCurrentOpts(), this)
        }
      } catch (err) {
        this.error(`Icon processing failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
  }
}
