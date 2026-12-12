import type { INestApplication } from '@nestjs/common'
import type { Server } from 'node:http'
import { Controller, HttpCode, HttpStatus, Module, Post } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { APP_GUARD } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import { AuthClientPolicyService } from '@walnut-server/auth/modules/client/client-policy.service'
import {
  createAuthContext,
  setAuthContextDeclaration,
} from '@walnut-server/auth/modules/context/auth-context.writer'
import { ClientType, getRealmByClientType, isWalnutAdminClientType, Realm } from '@walnut/contract'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AuthFlow, Public, RequireClientType, RequireRealm } from '../../decorators/auth.decorator'
import { WalnutAdminGuardRealm } from '../realm.guard'

/**
 * K2 · entry enforce 的真实 HTTP（in-process）回归：最小 Nest 应用 + supertest。
 * observe 仍 200；entry 只对 `@AuthFlow('login')` 的匿名入口 400/401；
 * refresh / OAuth callback / device-initial 不误拒；未声明按 admin-web 兼容。
 * 不连 PG/Redis：策略解析器是内存 stub。
 */

@Controller('k2-entry')
class K2EntryController {
  @Post('admin-login')
  @HttpCode(HttpStatus.OK)
  @Public({ reason: 'spec: admin login entry' })
  @AuthFlow('login')
  @RequireRealm(Realm.ADMIN)
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  adminLogin() {
    return { ok: true }
  }

  @Post('app-login')
  @HttpCode(HttpStatus.OK)
  @Public({ reason: 'spec: app login entry' })
  @AuthFlow('login')
  @RequireRealm(Realm.APP)
  @RequireClientType(ClientType.MINIAPP)
  appLogin() {
    return { ok: true }
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Public({ reason: 'spec: refresh entry' })
  @AuthFlow('refresh')
  @RequireRealm(Realm.ADMIN, Realm.APP)
  @RequireClientType(
    ClientType.ADMIN_WEB,
    ClientType.ADMIN_DESKTOP,
    ClientType.MINIAPP,
    ClientType.MOBILE_APP,
  )
  refresh() {
    return { ok: true }
  }

  @Post('oauth-callback')
  @HttpCode(HttpStatus.OK)
  @Public({ reason: 'spec: oauth callback (state-bound client type, no header)' })
  oauthCallback() {
    return { ok: true }
  }

  @Post('device-initial')
  @HttpCode(HttpStatus.OK)
  @Public({ reason: 'spec: device bootstrap (non-entry public)' })
  @RequireClientType(ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP)
  deviceInitial() {
    return { ok: true }
  }
}

interface IEntryAppOptions {
  mode: 'observe' | 'entry'
  policyStatus?: boolean
}

async function createEntryApp(options: IEntryAppOptions): Promise<INestApplication> {
  @Module({
    controllers: [K2EntryController],
    providers: [
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) => (key === 'auth.admission.mode' ? options.mode : undefined),
        },
      },
      {
        provide: AuthClientPolicyService,
        useValue: {
          resolveByClientType: async () => ({ status: options.policyStatus ?? true }),
        },
      },
      AuthPolicyService,
      {
        provide: APP_GUARD,
        useClass: WalnutAdminGuardRealm,
      },
    ],
  })
  class K2EntrySpecModule {}

  const moduleRef = await Test.createTestingModule({ imports: [K2EntrySpecModule] }).compile()
  const app = moduleRef.createNestApplication()

  app.use((req: IWalnutAdminExpressRequest, _res: unknown, next: () => void) => {
    const header = req.headers['x-client-type']
    const raw = Array.isArray(header) ? header[0] : header
    const valid = raw === undefined || isWalnutAdminClientType(raw)
    const clientType = raw !== undefined && isWalnutAdminClientType(raw) ? raw : null

    const context = createAuthContext({
      requestId: 'k2-entry-http-spec',
      method: req.method,
      path: req.path,
    })

    setAuthContextDeclaration(context, {
      clientType,
      raw: raw ?? null,
      source: raw === undefined ? 'none' : 'header',
      valid,
      derivedRealm: getRealmByClientType(clientType ?? ClientType.ADMIN_WEB),
    })

    req.auth = context
    next()
  })

  await app.init()
  return app
}

function call(app: INestApplication, path: string, clientType?: string) {
  const server = app.getHttpServer() as Server
  const req = request(server).post(`/k2-entry/${path}`)
  return clientType === undefined ? req : req.set('x-client-type', clientType)
}

describe('k2 entry HTTP · observe 模式零行为变化', () => {
  let app: INestApplication

  beforeAll(async () => {
    app = await createEntryApp({ mode: 'observe' })
  })

  afterAll(async () => {
    await app.close()
  })

  it('admin 登录：miniapp / 非法声明仍 200（只 observe）', async () => {
    await expect(call(app, 'admin-login', ClientType.MINIAPP).expect(200)).resolves.toBeDefined()
    await expect(call(app, 'admin-login', 'bogus-client').expect(200)).resolves.toBeDefined()
  })
})

describe('k2 entry HTTP · entry 模式只 enforce @AuthFlow(login)', () => {
  let app: INestApplication

  beforeAll(async () => {
    app = await createEntryApp({ mode: 'entry' })
  })

  afterAll(async () => {
    await app.close()
  })

  it('admin 登录：未声明按 admin-web、admin-desktop 在允许集 → 200', async () => {
    await call(app, 'admin-login').expect(200)
    await call(app, 'admin-login', ClientType.ADMIN_WEB).expect(200)
    await call(app, 'admin-login', ClientType.ADMIN_DESKTOP).expect(200)
  })

  it('admin 登录：miniapp / mobile-app → 40122（HTTP 401）', async () => {
    await call(app, 'admin-login', ClientType.MINIAPP).expect(401)
    await call(app, 'admin-login', ClientType.MOBILE_APP).expect(401)
  })

  it('admin 登录：非法声明 → 40099（HTTP 400）', async () => {
    await call(app, 'admin-login', 'bogus-client').expect(400)
  })

  it('app 登录：miniapp → 200；admin-web → 40122', async () => {
    await call(app, 'app-login', ClientType.MINIAPP).expect(200)
    await call(app, 'app-login', ClientType.ADMIN_WEB).expect(401)
  })

  it('refresh 不被 RealmGuard entry 误拒（含非法声明）', async () => {
    await call(app, 'refresh').expect(200)
    await call(app, 'refresh', ClientType.MINIAPP).expect(200)
    await call(app, 'refresh', 'bogus-client').expect(200)
  })

  it('oAuth callback 无 header / 显式声明都不被误拒（端由 state 绑定）', async () => {
    await call(app, 'oauth-callback').expect(200)
    await call(app, 'oauth-callback', ClientType.ADMIN_WEB).expect(200)
  })

  it('非 @AuthFlow 的 Public（device-initial）保持 observe', async () => {
    await call(app, 'device-initial', ClientType.MINIAPP).expect(200)
    await call(app, 'device-initial', 'bogus-client').expect(200)
  })
})

describe('k2 entry HTTP · 端策略停用', () => {
  let app: INestApplication

  beforeAll(async () => {
    app = await createEntryApp({ mode: 'entry', policyStatus: false })
  })

  afterAll(async () => {
    await app.close()
  })

  it('登录入口 policy.status=false → 40122', async () => {
    await call(app, 'admin-login').expect(401)
  })
})
