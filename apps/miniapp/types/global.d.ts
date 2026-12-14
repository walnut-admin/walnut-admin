// 静态资源的模块形状声明。构建期由 weapp-vite 的静态资源管线处理；类型面只需模块存在。
// （`vite/client` 已声明同一批通配模块，这里保留一份与小程序资产路径一致的显式清单。）
declare module '*.png'
declare module '*.gif'
declare module '*.jpg'
declare module '*.jpeg'
declare module '*.svg'
declare module '*.css'
