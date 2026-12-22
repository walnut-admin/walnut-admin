import type { Theme } from 'vitepress'
import { useData } from 'vitepress'
import { enhanceAppWithTabs } from 'vitepress-plugin-tabs/client'
import DefaultTheme from 'vitepress/theme'
import { h, nextTick, watch } from 'vue'
import BaseLink from '../components/BaseLink.vue'
import DocImageLightbox from '../components/DocImageLightbox.vue'
import FrontLink from '../components/FrontLink.vue'
import { registerDocInteractions } from '../components/index'
import PageTitle from '../components/PageTitle.vue'
import { initDocMermaid } from './mermaid'
import './layout.css'
import './media.css'
import './popovers.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    // tabs plugin
    enhanceAppWithTabs(app)
    // register your custom global components
    app.component('WPageTitle', PageTitle)
    app.component('WFrontLink', FrontLink)
    app.component('WBaseLink', BaseLink)
    registerDocInteractions(app)
  },
  Layout: () => {
    const { isDark } = useData()

    const initMermaid = () => initDocMermaid(isDark.value)

    // initial mermaid setup
    nextTick(() => initMermaid())

    // on theme change, re-render mermaid charts
    watch(
      () => isDark.value,
      () => {
        initMermaid()
      },
    )

    return h(DefaultTheme.Layout, null, {
      'layout-bottom': () => h(DocImageLightbox),
    })
  },
} satisfies Theme
