/**
 * 仅 `--detectAsyncLeaks` 时由 vitest.config.ts 挂载的预加载 setup。
 *
 * 在 per-file async_hooks 钩子开启前求值三个「模块加载期就创建常驻异步资源」的第三方入口，
 * 避免被记到恰好第一个 import 它们的测试文件头上（`isolate: false` 下归因随 worker 分配漂移）：
 * - `@nestjs/config`：模块级 `_envVariablesLoaded = new Promise(...)`（单测不调 forRoot，不 settle）；
 * - `redis` → `@redis/client`：`command-deadlines` 顶层 `AsyncResource.bind(...)`；
 * - mailer HandlebarsAdapter → `@css-inline/css-inline`：原生绑定 `FinalizationRegistry`（CustomGC）。
 * 这三者是「每进程一次」的框架/依赖初始化，不是用例泄漏；用例自己创建的资源一律留在用例侧修。
 */
import '@nestjs/config'
// `redis` 入口会连带加载 `@redis/client`（command-deadlines 的模块级 AsyncResource.bind 在那里）
import 'redis'
// HandlebarsAdapter 是 mailer.config.service 的同款入口，它会加载 @css-inline/css-inline
import '@nestjs-modules/mailer/adapters/handlebars.adapter'
