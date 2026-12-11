import { defineConfig } from '@julr/vite-plugin-validate-env'
import { z } from 'zod/v4'
import { VITE_PROXY_VALIDATE, VITE_SHARED_CONFIG } from './shared.ts'

export default defineConfig({
  ...VITE_SHARED_CONFIG(),

  // dev 下这两个**允许不配**（覆盖 shared 里那条必填）：`@julr/vite-plugin-validate-env` 对
  // **键不存在**是硬报错 —— standardValidation 只做 `validator['~standard'].validate(env[key])`，
  // undefined 即 `Invalid input: expected string, received undefined` ⇒ dev server 起不来。
  VITE_GA_ID: z.string().optional(),
  VITE_GOOGLE_CLIENT_ID: z.string().optional(),

  VITE_PORT: z.coerce.number(),
  VITE_HOST: z.string(),
  VITE_PUBLIC_PATH: z.string(),
  VITE_PROXY: VITE_PROXY_VALIDATE(),

  VITE_DEV_CSP: z.coerce.boolean(),
})
