import * as process from 'node:process'
import { registerAs } from '@nestjs/config'

export default registerAs('jwt', () => ({
  access: {
    secret: process.env.JWT_ACCESS_TOKEN_SECRET,
    expire: Number.parseInt(process.env.JWT_ACCESS_TOKEN_EXPIRE, 10),
    /**
     * key ring（2A）：当前 kid + previous 列表原串。
     * 解析 / 校验在 `utils/jwt-key-ring.ts`（启动期 fail-closed）；这里只透传 env，
     * 让 ConfigService 的消费方（token 的 JwtKeyRingService）拿到与启动校验同一份值。
     */
    kid: process.env.JWT_ACCESS_TOKEN_KID,
    previousKeys: process.env.JWT_ACCESS_TOKEN_PREVIOUS_KEYS,
  },
  refresh: {
    secret: process.env.JWT_REFRESH_TOKEN_SECRET,
    expire: Number.parseInt(process.env.JWT_REFRESH_TOKEN_EXPIRE, 10),
    kid: process.env.JWT_REFRESH_TOKEN_KID,
    previousKeys: process.env.JWT_REFRESH_TOKEN_PREVIOUS_KEYS,
  },
  opaque: {
    secret: process.env.AUTH_OPAQUE_SECRET,
  },
}))
