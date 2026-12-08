import { WalnutAdminConstDecoratorFreeResponseMetadataKey } from '@walnut-server/const/decorator/response'
import { describe, expect, it } from 'vitest'
import { OAuthGiteeController } from '../gitee/gitee.controller'
import { OAuthGithubController } from '../github/github.controller'
import { OAUTH_DONE_HTML } from '../oauth-done.page'

/**
 * D7 回归：OAuth callback 的结果页从 Express 视图引擎（hbs + @Render）改成静态 HTML 常量。
 *
 * 两个不变量：
 * 1. 页面本身必须仍是「关闭弹窗」的纯静态页（脚本走 public/js/oauth-close.js，无模板占位）；
 * 2. callback 必须带 `WalnutAdminDecoratorFreeResponse` —— 旧 @Render 天然旁路全局成功
 *    拦截器；去掉 @Render 后若忘了这个标记，响应会被套进 JSON 业务壳，浏览器拿到的是
 *    `{ code, data, ... }` 而不是 text/html。
 */
describe('回调结果页（D7 静态化）', () => {
  it('静态页包含关闭脚本且没有 Handlebars 占位符', () => {
    expect(OAUTH_DONE_HTML).toContain('<title>OAuth Done</title>')
    expect(OAUTH_DONE_HTML).toContain('/w/v1/static/js/oauth-close.js')
    expect(OAUTH_DONE_HTML).not.toContain('{{')
  })

  it.each([
    ['github', OAuthGithubController],
    ['gitee', OAuthGiteeController],
  ])('%s callback 标记 FreeResponse（跳过 JSON 响应壳）', (_name, controller) => {
    const metadata = Reflect.getMetadata(
      WalnutAdminConstDecoratorFreeResponseMetadataKey.FREE_RESPONSE,
      callbackHandlerOf(controller),
    ) as unknown

    expect(metadata).toBe(true)
  })
})

/** 从原型上取 callback 函数（避免直接引用方法触发 unbound-method 规则） */
function callbackHandlerOf(controller: { prototype: object }): object {
  const descriptor = Object.getOwnPropertyDescriptor(controller.prototype, 'callback')
  if (typeof descriptor?.value !== 'function') throw new TypeError('callback method not found')

  return descriptor.value as object
}
