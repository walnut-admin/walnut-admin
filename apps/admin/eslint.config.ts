import type { Linter } from 'eslint'
import vueConfig from '@walnut/eslint-config/vue'

// `public/vendor/**` = **随前端分发的第三方运行时文件**（codeMirror 语言包、tinymce 全家桶），
// 原样搬运、不参与本仓的风格规则：
//   · tinymce 一批**未压缩**的产物（`plugins/emoticons/js/emojis.js`、`plugins/help/js/i18n/keynav/*.js`）
//     一进扫描面就是 ~7.4 万条 `style/*` 报错（2026-11 批次 4 · D20 把它们从
//     `apps/server/apps/api/src/public/js/` 搬来时的实测）；
//   · 它们**不是我们的代码**，改一行都会在下次升级 tinymce 时被覆盖 ⇒ 修 lint 没有意义，
//     唯一正确的处置是不扫。
// 注意：只忽略 vendor 目录，`public/` 下的自有资产（`assets/css/*.css` 等）照旧受检。
const config = vueConfig({ ignores: ['public/vendor/**'] })

const HTTP_CLIENT_SEAM_MESSAGE =
  '唯一客户端构造点是 src/utils/http/index.ts（实例）与 core/config.ts（adapter 链）；其它文件请走 @/utils/http/* 或叶子子路径。'

/**
 * 单向缝：`@walnut/http` 的**实例构造面**只许在 admin 的构造点 import。
 *
 * - 实例：`src/utils/http/index.ts`（`new Axios` + `bindAppAxios`）；
 * - adapter 链：`src/utils/http/core/config.ts`（`composeAdapters`）。
 *
 * 其它文件一律走 `@/utils/http/*`（应用层封装）或包内**叶子子路径**（`@walnut/http/types`、
 * `@walnut/http/adapters/cancel`）。这样请求机制只有一处装配，排查拦截器 / 适配器顺序时
 * 不用猜「哪个文件又 new 了一个 client」。
 */
const httpClientSeam: Linter.Config = {
  files: ['src/**/*.ts', 'src/**/*.vue'],
  rules: {
    // `ts/no-restricted-imports`（而不是 core 规则）是为了 `allowTypeImports`：
    // `utils/http/instance.ts` 只需要 `import type { Axios }` 做返回类型，没有运行时构造；
    // 值导入才必须收口到构造点。
    'ts/no-restricted-imports': [
      'error',
      {
        paths: ['@walnut/http', '@walnut/http/instance', '@walnut/http/adapters/index'].map(
          (name) => ({ name, message: HTTP_CLIENT_SEAM_MESSAGE, allowTypeImports: true }),
        ),
      },
    ],
  },
}

/** 构造点自身的豁免（只关这条规则，其余规则照常） */
const httpClientConstructionSites: Linter.Config = {
  files: ['src/utils/http/index.ts', 'src/utils/http/core/config.ts'],
  rules: {
    'ts/no-restricted-imports': 'off',
  },
}

export default config.append(httpClientSeam, httpClientConstructionSites)
