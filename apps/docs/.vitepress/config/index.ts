import { defineConfig } from 'vitepress'
import { pagefindPlugin } from 'vitepress-plugin-pagefind'
import { tabsMarkdownPlugin } from 'vitepress-plugin-tabs'

import { shared } from './shared'
import { zh, search as zhSearch } from './zh'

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
    },
  },
  vite: {
    server: {
      port: 8886,
      open: true,
    },

    plugins: [
      pagefindPlugin({
        locales: {
          ...zhSearch,
        },
      }),
    ],
  },
})
