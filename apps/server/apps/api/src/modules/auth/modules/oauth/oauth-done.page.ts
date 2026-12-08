/**
 * OAuth callback 的浏览器结果页（GitHub / Gitee 共用）。
 *
 * D7（依赖安全长期治理）：此前由 Express 视图引擎 `hbs` + `@Render('template/oauth/done')`
 * 渲染；模板本身是**纯静态 HTML**（无 Handlebars 变量、无 locals），而 hbs@4.4.0 命中
 * GHSA-7f5c-rpf4-86p8 且上游无补丁。改成常量后视图引擎整体移除，响应仍是 200 + text/html。
 *
 * 页面只负责关闭 OAuth 弹窗：脚本由 `useStaticAssets` 从 `public/js/oauth-close.js` 提供
 * （路径含 `/w/v1/static/`，与 main.ts 的静态资源前缀一致）。
 */
export const OAUTH_DONE_HTML = `<!DOCTYPE html>
<html lang="en">

<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>OAuth Done</title>
  <script src="/w/v1/static/js/oauth-close.js"></script>
</head>

<body>
  Closing Window...
</body>

</html>
`
