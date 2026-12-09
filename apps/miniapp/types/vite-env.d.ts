/// <reference types="vite/client" />
/// <reference types="weapp-vite/client" />

// 构建期 env 的类型面。`.env*` 文件在 Batch 2 建；本批先把类型声明好，避免页面侧
// 出现 `import.meta.env.VITE_MINIAPP_API_BASE_URL` 的隐式 any。
interface ImportMetaEnv {
  readonly VITE_MINIAPP_API_BASE_URL: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
