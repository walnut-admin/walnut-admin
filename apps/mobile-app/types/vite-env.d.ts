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
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
