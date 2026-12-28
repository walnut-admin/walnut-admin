---
docType: reference
owner: frontend
---

# 标题打字动画（title-typing）

> 登录页左侧两行标题的逐字显示由 auth 本地 composable `title-typing` 实现，不引入第三方打字机库，也不依赖 HTML/DOM 解析。

## 实现与接入

- 实现文件：`apps/admin/src/views/auth/src/title-typing.ts`，导出 `createTitleTyping`、`TitleTypingOptions`、`TitleTypingController`。
- 调用位置：`apps/admin/src/views/auth/index.vue`。两行标题各自创建一个控制器，文案从 i18n 读取；locale 变化（含初始化）时调用 `play()`，卸载时调用 `cancel()`。
- 渲染：控制器只更新响应式文本，不解释 HTML；页面把完整文案放在 `.sr-only` 中供读屏，可见的动画文本标记 `aria-hidden="true"`。

## 选项与默认值

| 选项                   | 默认值                                                | 作用                                             |
| ---------------------- | ----------------------------------------------------- | ------------------------------------------------ |
| `speed`                | 40                                                    | 每个字符的间隔（毫秒）                           |
| `startDelay`           | 0                                                     | 第一次出字前等待（毫秒）                         |
| `prefersReducedMotion` | 读取 `prefers-reduced-motion: reduce` 的 `matchMedia` | 可注入减少动画判定；返回 true 时直接显示完整文案 |

> 旧 `untyper` 的 `.type(text, { delay })` 把 `delay` 追加在字符队列**之后**（打完后的尾延迟），
> 不会推迟首字；两行标题各自实例化时实际都在 `startDelay`（100ms）后开始。本实现按原体验只保留
> 起始等待，不再提供前置 `delay` 选项。

## 控制器行为

- `text`：响应式文本；播放时按 `speed` 逐字写入，最终停在完整文案。
- `play()`：先取消旧的一轮，再从空文本开始；被作废的一轮即使定时器触发，也不会再改动文本。文案为空或命中减少动画偏好时，直接展示完整文本，不排定时器。
- `cancel()`：停止后续输出；在组件卸载时调用，避免定时器在卸载后写文本。
- **可访问性**：完整文案通过 `.sr-only` 提供，可见的逐字文本对辅助技术隐藏；减少动画偏好下直接显示完整文案，页面样式同时关闭光标闪烁动画（`@media (prefers-reduced-motion: reduce)`），并保持光标可见。

## 接入示例

```ts
import { createTitleTyping } from './src/title-typing'

const title = createTitleTyping(() => t('app.auth.h1'), {
  speed: 40,
  startDelay: 100,
})

title.play()
// 组件卸载时：
title.cancel()
```

对应单测：`apps/admin/src/views/auth/src/__tests__/title-typing.test.ts`（速度与起始延迟、两行同起、减少动画、取消、locale 切换重播）。
