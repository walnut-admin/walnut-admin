# `apps/docs` — 文档站 · Agent 指引

> 本目录的 agent 指引。仓库级规则见 [`AGENTS.md`](../../AGENTS.md)（唯一真源）。
> 本文原为 `apps/docs/CLAUDE.md`，2026-09-23 迁到本文件名（跨工具可读），
> `CLAUDE.md` 现在只剩一行 `@AGENTS.md` 导入。

## Project Overview

Walnut Admin 的文档站，VitePress 构建，中文单语（英文站已下线）。
上游仓库：https://github.com/walnut-admin/walnut-admin ｜ 线上：https://walnut-admin-doc.netlify.app

## 开发命令

```bash
pnpm dev        # dev server，端口 8886，自动开浏览器
pnpm build      # 生产构建（**同时是死链门禁**，见下）
pnpm preview    # 预览构建产物
pnpm lint       # ESLint（fix: pnpm lint:fix）
pnpm types:check  # vue-tsc --noEmit（必须用 vue-tsc：tsc/tsrs 不认 .vue 导入）
pnpm taze       # 更新依赖（-i 是 --install；交互式选择用 taze -I）
```

## 架构

### VitePress 配置

配置拆在 `.vitepress/config/`：

- `index.ts` — 主入口，合并 shared + 各 locale 配置
- `shared.ts` — 通用设置（title / base / sitemap / logo / social）
- `zh.ts` — 中文 locale（nav / sidebar / search / footer）

关键点：dev 端口 **8886**；源码在 `src/`；**URL rewrites `zh-CN/:rest*` → `:rest*`**
（中文是根 locale）；插件：pagefind（搜索）、tabs（选项卡）、mermaid（图表）。

### 内容结构

```
src/
├── zh-CN/              # 中文内容（主）
│   ├── content/        # 主文档（monorepo / frontend / backend / shared / adr / plans / archive / industry-research）
│   ├── record/         # 开发记录
│   ├── announcement/   # 版本公告
│   ├── index.md        # 首页
│   └── support.md      # 支持页
└── public/             # 静态资源
```

### 主题与组件

`.vitepress/theme/index.ts`：注册 `<WFrontLink>` / `<WBaseLink>` 与
`<WErrorCode>` / `<WHeader>` / `<WTerm>` / `<WAdrRef>`；集成截图 lightbox、
Mermaid 交互（缩放 / 全屏、亮暗主题）与 tabs。数据在 `.vitepress/data/`。

### Markdown 扩展

1. **Tabs**（`vitepress-plugin-tabs`）：
   ````md
   :::tabs
   == Tab 1
   内容 1
   == Tab 2
   内容 2
   :::
   ````
2. **Mermaid**（`vitepress-mermaid-renderer`）：自动带缩放 / 全屏工具栏；安全类文档大量使用。
3. 图片默认懒加载 + 点击放大 / 全屏；`DocImageLightbox` 自动接管，`data-no-zoom` 退出。
4. 现行文档自动增强错误码 / 请求头 / 术语 popover 与 ADR 引用链接；规则见 [文档怎么更新](/content/start/contributing)「文档站交互增强」。

### 版本管理

导航栏版本号直接读 `apps/docs/package.json` 的 `version`（随 fixed 组发版自动 bump），「更新日志」链到本仓 `changelog-latest.md`；不要再加 `version.json`。

## Code Style

- 用共享的 `@walnut/eslint-config` vue 预设（配置在 `eslint.config.ts`）
- pre-commit 跑 lint-staged 自动修暂存文件
- 包管理器由 `packageManager` 字段 + corepack 锁定（旧的 `preinstall: npx only-allow pnpm` 已于 2026-09-21 移除）

## 重要约定

1. **语言**：以中文（`zh-CN`）为主，编辑时保持既有中文风格一致。
2. **Mermaid**：改动图表（尤其 `shared/sign.md`）要确认亮/暗两种主题下都能正确渲染。
3. **导航 / 侧边栏与索引页**：新增页面必须在 `.vitepress/config/zh.ts` 的 sidebar 数组里登记，并在所在章节的 `index.md` 补一行入口，否则页面不可达或难以发现（占位页按 `frontend/features/index.md` 的约定只登记在索引表）。
4. **自定义组件**：`W*` 组件全局注册（清单见上），任意 markdown 可直接用。
5. **死链校验就是构建本身**：`ignoreDeadLinks` 已从 `true` 收窄成**白名单**，2026-09-23 起白名单
   **只剩「冻结语料」一条**（`archive/` + `industry-research/`），全站其余链接一律受查；
   `vitepress build` 遇到真死链直接失败；CI 里有 `Docs build (dead-link check)` 一步。
   **VitePress 只查 `.md` 链接** —— 非 `.md` 的相对链接、以及 `apps/docs/src/` 之外的 markdown，
   由 `pnpm walnut lint:docs-refs`（`@walnut/scripts` 的 `check-doc-refs`）负责。
6. **正文里绝不写原始 `${{ … }}`**：VitePress 把 markdown 当 Vue 模板编译，段落或表格里的
   `${{ x }}` 会被当**插值**求值，构建直接以 `Cannot read properties of undefined` 失败
   （2026-09-23 实测踩到）。**围栏代码块里是安全的**（VitePress 用 `v-pre` 渲染）。要行内展示，
   要么去掉外层花括号只写表达式，要么用 `<span v-pre>` 包起来。
7. **Locale**：根 locale 是中文（靠 rewrites），所以中文在 `/`。英文站已删除；旧 `/en-US/**`、
   `/en-us/**` 由 `netlify.toml` 的 301 规则回根站，不要再加回英文 locale 或英文内容树。
8. **别在正文里写会变的计数**（包数 / 包清单 / bin 数 / catalog 条目数 / 「N 份配置」）。
   2026-09-23 一天之内就在这批文档里抓到 **三处已经烂掉的计数**：`14 个 workspace 包`（实为 15）、
   `@walnut/scripts 的 4 个 bin`、`248 个依赖`（实为 242）—— 它们**没有任何门禁**能拦，因为没有
   工具知道你想说的是哪个数。**其中最讽刺的一条**：写这条纪律时那个 bin 数是「实为 5」，
   同一天稍后又加了 `walnut-check-doc-ts` 变成 **6** —— 这条规则本身就是它自己的最佳证据。
   **要写就写判据而不是数字**：能机械核对的东西（如「组成员数必须等于有 version 的包数，由
   `versioning-config.test.ts` 机械拦」）比一个会腐烂的常数有用得多；确实要写数字时，
   写明它是**哪个 commit / 哪一天**的口径。**加新包 / 新 bin 时**主动 grep 一遍
   `` 个包 ``、`` 个 bin ``、`条目` 这类词。
9. **围栏语言要标对**：标成 `ts` / `tsx` 的块**必须能按 TypeScript 解析** —— `pnpm walnut lint:doc-ts`
   会逐个用 TypeScript 的解析器验。**最容易犯的是把 JSON 标成 `ts`**（2026-09-23 实测抓到 4 处，
   都在 `monorepo/knip.md`：内容其实是「键带引号、子键裸写」的 JSON5 片段，语法高亮全错）——
   请改成 ```` ```jsonc ````。真的有意写**不合法**的伪代码时，块的第一行写 `// @pseudo` 显式豁免，
   不要让门禁去猜。
   > 这道门禁**刻意只做语法解析，不要求文档块能编译**：实测 131 个 ts 块里零个存在真正的语法
   > 错误、而「必须编译」会 100% 误报（文档块绝大多数是片段）。一个开始误报的门禁等于没有门禁。
10. **常驻文档有字数预算**：`pnpm walnut lint:doc-budget` 盯着根 `AGENTS.md` / `CLAUDE.md` / 各 app 的
    `AGENTS.md` / 本页。**超上限红，用不到一半也红**（那种预算已经约束不到任何东西了）。
    所以往这几份里加内容前先问一句：这是**每次会话都要进上下文**的常驻规则，还是应该放文档站的
    参考资料？后者不该写在这里。
11. **脚本不许调 `npx` / `npm`**：脚本、CI、发版电池里出现 `npx` 或 `npm run` / `exec` / `install` / `ci`
    会被 `pnpm walnut lint:no-npx` 拦；改用 `pnpm exec` / `pnpm dlx` / `node`。
