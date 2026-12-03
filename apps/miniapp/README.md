# @walnut/miniapp

微信小程序骨架（Taro 4.3 + Webpack5 + Vue 3）。本批**零业务内容**：只有一个首页，
用来验证三件事——

1. Taro 的 Webpack5 编译链能产出 weapp 包；
2. pnpm 符号链接的 platform-any 共享包（`@walnut/contract` / `@walnut/utils`）能被
   `compile.include` 拉进 Babel 编译链，产物里没有 `process` / `Buffer` 残留；
3. 主包 ≤ 2MB（`scripts/check-main-package-size.ts` 在 `build` 后置跑）。

## 命令

```bash
pnpm --filter @walnut/miniapp build:weapp     # 只编译（dist/）
pnpm --filter @walnut/miniapp build           # 编译 + 主包体积核对
pnpm --filter @walnut/miniapp bootstrap:weapp # 编译 + 产物存在性 + 主包体积核对
pnpm --filter @walnut/miniapp dev             # watch
pnpm --filter @walnut/miniapp test            # 纯逻辑单测（URL / 信封解包）
pnpm --filter @walnut/miniapp test:weapp      # 编译 + 微信开发者工具 automator 冒烟
```

### Bootstrap 冒烟（`bootstrap:weapp`）

运行态需要微信开发者工具（打开 `dist`），所以这里的 bootstrap 是**编译级**的：

```bash
pnpm --filter @walnut/miniapp bootstrap:weapp
```

它收口三件事——`taro build --type weapp` 编译通过、`dist/app.json` 存在（产物完整，
避免「主包 0 KB 也算过」）、主包 ≤ 2MB（`scripts/check-main-package-size.ts`）。
任何一步失败都非零退出。它**不进 turbo 的 `test` / CI**：Taro 的 Webpack5 全量编译是
秒级到分钟级的长任务，而真实运行期还依赖本机微信开发者工具；automator 用例是另一条
更重的链路（`test:weapp`）。

## 用微信开发者工具打开

- 打开**仓库内 `apps/miniapp` 目录**（不是 dist）：根 `project.config.json` 的
  `miniprogramRoot` 指向 `./dist`。
- automator 用例打开的是 `dist`（Taro 会在产物里生成一份 `miniprogramRoot: './'` 的
  project.config.json；taro issue #4439）。

## 占位槽与开发期开关

- `project.config.json` 的 `appid` = `touristappid`（游客模式）。接真实小程序时替换成
  微信公众平台的 AppID。
- `setting.urlCheck: false` **仅限开发期**：首页直连本机 NestJS
  `http://127.0.0.1:3300/w/v1`。真机 / 体验版 / 线上必须改回 `true`，并在微信后台
  「开发管理 → 服务器域名」登记 https 合法域名。
- 本批不接 `miniprogram-ci`，不产出任何发版资产。
