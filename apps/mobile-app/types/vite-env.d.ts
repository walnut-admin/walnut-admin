/// <reference types="vite/client" />

interface ViteTypeOptions {
  strictImportMetaEnv: unknown
}

interface ImportMetaEnv {
  readonly VITE_APP_TITLE: string
  readonly VITE_API_BASE_URL: string
  readonly VITE_HOST: string
  readonly VITE_PORT: string
  readonly VITE_PROXY: string
  /** 构建形态：admin-mobile | app（缺省 app；非法值构建失败） */
  readonly VITE_MOBILE_APP_TARGET?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
