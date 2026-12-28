---
docType: reference
owner: frontend
---

# 介绍

:::warning
项目的整体方向是高度封装，暂时还没有低代码或者代码生成相关内容。
:::

## 涵盖内容

:::info
- 暂时都是想到什么写什么，写文档也是门学问（
:::

- 基础技术栈：<WBaseLink preset="ts">typescript</WBaseLink> + <WBaseLink preset="vue">vue3</WBaseLink> + <WBaseLink preset="vite">vite8</WBaseLink> + <WBaseLink preset="unocss">unocss</WBaseLink> + <WBaseLink preset="naive-ui">naive-ui</WBaseLink> + <WBaseLink preset="pinia">pinia</WBaseLink> + <WBaseLink preset="vue-router">vue-router4</WBaseLink> + <WBaseLink preset="vueuse">vueuse</WBaseLink> + <WBaseLink preset="axios">axios</WBaseLink> + <WBaseLink preset="iconify">iconify</WBaseLink>

- 基础功能：RBAC、暗色模式、国际化、多维度登录、第三方oauth
- 现代化的常见工具：<WBaseLink preset="lodash-es">lodash-es</WBaseLink>、<WBaseLink preset="nanoid">nanoid</WBaseLink>、<WBaseLink preset="lru-cache">lru-cache</WBaseLink>、<WBaseLink preset="ua-parser-js">ua-parser-js</WBaseLink>等

## 有趣的功能

- ❤️ web-vitals 接入，可随时在 <WBaseLink preset="google-analytics">google-analytics</WBaseLink> 后台看到统计情况，维度很丰富，[查看这里](./features/ga.md)
- 🙌 driverjs 轻量化的引导，[查看这里](./features/driver.md)
- 😒 html-to-image 页面快照？实则不然，就是个截图，[查看这里](./features/html-to-image.md)
- 🤩 libphonenumber-js 实现的国际化手机号表单项（`PhoneNumberInput`，文档页尚未编写）
- 😊 自研标题打字动画：登录页标题逐字显示，可配置速度与起始延迟，无外部依赖并尊重「减少动画」偏好，[查看这里](./features/title-typing.md)
- 😇 21st 太酷了！这才是真正的前端，[查看这里](./features/21st.md)
- 🛠️ 错误监控采用自建轻量方案（规划中），[查看路线图](../roadmap/error-monitoring.md)
- 😘 animate.css + vue的 transition 封装的组件，见[组件文档](/component/)（`@walnut/ui-motion` 的 Transition 等）
