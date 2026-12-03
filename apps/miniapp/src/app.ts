import { createApp } from 'vue'
import './app.css'

// Taro 会接管入口组件的 render；这里只需要给 Vue 一个应用实例。
// 骨架不注册任何全局组件 / 插件，后续业务批次再按需 use()。
const App = createApp({})

export default App
