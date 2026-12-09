<script setup lang="ts">
import { defineAppJson } from 'weapp-vite/json'
// D17 / S4：全局样式必须显式进构建图（Tailwind 的 `cssEntries` 在 Batch 3 接入后
// 依赖这条 import；同时承担全局基线样式）。
import './app.css'
// Wot UI 2.3.2 的主题入口（包内实际路径为 styles/theme/index.scss，输出 light/dark
// 两套 --wot-* 变量，按 page / .wot-theme-* 选择器生效）。
import '@wot-ui/ui/styles/theme/index.scss'

defineAppJson({
  pages: ['pages/home/index', 'pages/components/index', 'pages/profile/index'],
  window: {
    backgroundTextStyle: 'light',
    navigationBarBackgroundColor: '#ffffff',
    navigationBarTitleText: 'Walnut Mini',
    navigationBarTextStyle: 'black',
  },
  // 三页均为纯文字 tab：Batch 3 决定保持纯文字（不引入二进制资源与 copy 配置）。
  tabBar: {
    color: '#64748b',
    selectedColor: '#0f172a',
    backgroundColor: '#ffffff',
    list: [
      { pagePath: 'pages/home/index', text: '首页' },
      { pagePath: 'pages/components/index', text: '组件' },
      { pagePath: 'pages/profile/index', text: '我的' },
    ],
  },
})
</script>
