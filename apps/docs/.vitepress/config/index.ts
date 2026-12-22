import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'
import { pagefindPlugin } from 'vitepress-plugin-pagefind'
import { tabsMarkdownPlugin } from 'vitepress-plugin-tabs'

import { docInteractionsMarkdownPlugin } from '../plugins/doc-interactions'
import { shared } from './shared'
import { zh, search as zhSearch } from './zh'

// 插件硬编码 `npx pagefind --site "<outDir>"`：npm 11 + pnpm 的符号链接布局会把它解析到
// `apps/pagefind/lib/runner/bin.cjs` → MODULE_NOT_FOUND。改用 workspace 内已安装的 CLI 绝对路径；
// 插件在有 indexingCommand 时不再追加 --site / --exclude-selectors，故下面自带全。
const pagefindBin = fileURLToPath(
  new URL('../../node_modules/pagefind/lib/runner/bin.cjs', import.meta.url),
)
const pagefindSite = fileURLToPath(new URL('../dist', import.meta.url))

export default defineConfig({
  ...shared,
  // 内置死链校验（默认其实是 true，等于关掉）。开着它 = `vitepress build` 在链接失效时直接失败，
  // 不需要额外依赖或 CI 步骤 —— 这就是本仓的「文档链接门禁」。
  //
  ignoreDeadLinks: [
    // 冻结的历史语料：archive/ 与 industry-research/ 有意引用当时存在的路径，不参与校验
    /^\/content\/(archive|industry-research)\//,
  ],
  locales: {
    root: { label: '简体中文', ...zh },
    // 英文站已下线：`src/en-US/**` 与 `config/en.ts` 均已删除，旧 `/en-US/**`、`/en-us/**`
    // 由 `apps/docs/netlify.toml` 的 301 规则回根站。不要再加回英文 locale 配置。
  },
  markdown: {
    image: {
      lazyLoading: true,
    },
    config: (md) => {
      md.use(tabsMarkdownPlugin)
      md.use(docInteractionsMarkdownPlugin)
    },
  },
  vite: {
    server: {
      port: 8886,
      open: true,
    },

    plugins: [
      pagefindPlugin({
        indexingCommand: `node "${pagefindBin}" --site "${pagefindSite}" --exclude-selectors "div.aside, a.header-anchor"`,
        locales: {
          ...zhSearch,
        },
      }),
    ],
  },
})
