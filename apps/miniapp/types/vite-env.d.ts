/// <reference types="vite/client" />
/// <reference types="weapp-vite/client" />

// 构建期 env 的类型面。取值来源：仓库内的 `.env`（开发）/ `.env.production`（生产占位），
// 或构建命令上的同名环境变量（优先级最高）。声明在这里避免页面侧出现隐式 any。
interface ImportMetaEnv {
  readonly VITE_MINIAPP_API_BASE_URL: string
  /** OPAQUE 服务端静态公钥（非私钥，进仓库 .env；见 .env 注释）。 */
  readonly VITE_SERVER_STATIC_PUBLIC_KEY: string
  /** 可选：用户协议 / 隐私政策 URL（仅 https；留空时登录页只展示文字） */
  readonly VITE_MINIAPP_USER_AGREEMENT_URL?: string
  readonly VITE_MINIAPP_PRIVACY_POLICY_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
