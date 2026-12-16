import * as opaqueServer from '@serenity-kit/opaque'
import { OpaqueClientError, OpaqueIdentifierType } from '@walnut/contract'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  detectOpaqueIdentifierType,
  finishOpaqueLogin,
  finishOpaqueReauth,
  finishOpaqueRegistration,
  OpaqueServerStaticKeyMismatchError,
  startOpaqueLogin,
  startOpaqueReauth,
  startOpaqueRegistration,
} from '../opaque'

const SERVER_IDENTIFIER = 'spec-app'
const PASSWORD = 'correct-horse-battery'
const IDENTIFIER = 'alice'

let serverSetup = ''
let serverPublicKey = ''

beforeAll(async () => {
  await opaqueServer.ready
  serverSetup = opaqueServer.server.createSetup()
  serverPublicKey = opaqueServer.server.getPublicKey(serverSetup)
})

async function createRegistrationRecord(password = PASSWORD, identifier = IDENTIFIER) {
  const start = await startOpaqueRegistration(password)
  const { registrationResponse } = opaqueServer.server.createRegistrationResponse({
    serverSetup,
    userIdentifier: identifier,
    registrationRequest: start.registrationRequest,
  })

  const result = await finishOpaqueRegistration({
    state: start.state,
    response: registrationResponse,
    password,
    identifier,
    serverIdentifier: SERVER_IDENTIFIER,
    expectedServerStaticPublicKey: serverPublicKey,
  })

  return result.registrationRecord
}

async function serverStartLogin(
  registrationRecord: string,
  password = PASSWORD,
  identifier = IDENTIFIER,
) {
  const start = await startOpaqueLogin(password)
  const { loginResponse, serverLoginState } = opaqueServer.server.startLogin({
    serverSetup,
    registrationRecord,
    startLoginRequest: start.start,
    userIdentifier: identifier,
    identifiers: {
      client: identifier,
      server: SERVER_IDENTIFIER,
    },
  })
  return { start, loginResponse, serverLoginState }
}

describe('detectOpaqueIdentifierType', () => {
  it('按输入形态识别 userName / email / sms（与服务端同口径）', () => {
    expect(detectOpaqueIdentifierType('admin')).toBe(OpaqueIdentifierType.USER_NAME)
    expect(detectOpaqueIdentifierType('  Admin@Example.COM ')).toBe(OpaqueIdentifierType.EMAIL)
    expect(detectOpaqueIdentifierType('13800138000')).toBe(OpaqueIdentifierType.SMS)
    expect(detectOpaqueIdentifierType('+86 138-0013-8000')).toBe(OpaqueIdentifierType.SMS)
  })
})

describe('统一 OPAQUE 注册 / 登录原语（真实 @serenity-kit/opaque 协议）', () => {
  it('注册后可完成登录并得到 sessionKey', async () => {
    const record = await createRegistrationRecord()
    const { start, loginResponse, serverLoginState } = await serverStartLogin(record)

    const finished = await finishOpaqueLogin({
      state: start.state,
      response: loginResponse,
      password: PASSWORD,
      identifier: IDENTIFIER,
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: serverPublicKey,
    })

    expect(finished.ok).toBe(true)
    if (!finished.ok) throw new Error('unreachable')

    expect(finished.serverStaticPublicKey).toBe(serverPublicKey)
    const { sessionKey } = opaqueServer.server.finishLogin({
      finishLoginRequest: finished.finish,
      serverLoginState,
      identifiers: {
        client: IDENTIFIER,
        server: SERVER_IDENTIFIER,
      },
    })
    expect(sessionKey.length).toBeGreaterThan(0)
  })

  it('口令经 NFKC 归一化：全角注册可用半角登录', async () => {
    const record = await createRegistrationRecord('ｐａｓｓｗｏｒｄ１２３')
    const { start, loginResponse } = await serverStartLogin(record, 'password123')

    await expect(
      finishOpaqueLogin({
        state: start.state,
        response: loginResponse,
        password: 'password123',
        identifier: IDENTIFIER,
        serverIdentifier: SERVER_IDENTIFIER,
        expectedServerStaticPublicKey: serverPublicKey,
      }),
    ).resolves.toMatchObject({ ok: true })
  })

  it('口令错误返回 passwordError', async () => {
    const record = await createRegistrationRecord()
    const { start, loginResponse } = await serverStartLogin(record, 'wrong-password')

    await expect(
      finishOpaqueLogin({
        state: start.state,
        response: loginResponse,
        password: 'wrong-password',
        identifier: IDENTIFIER,
        serverIdentifier: SERVER_IDENTIFIER,
        expectedServerStaticPublicKey: serverPublicKey,
      }),
    ).resolves.toEqual({ ok: false, error: OpaqueClientError.PASSWORD_ERROR })
  })

  it('server static public key 不匹配：登录返回错误码，注册抛错（可用自定义错误）', async () => {
    const record = await createRegistrationRecord()
    const { start, loginResponse } = await serverStartLogin(record)

    await expect(
      finishOpaqueLogin({
        state: start.state,
        response: loginResponse,
        password: PASSWORD,
        identifier: IDENTIFIER,
        serverIdentifier: SERVER_IDENTIFIER,
        expectedServerStaticPublicKey: 'wrong-public-key',
      }),
    ).resolves.toEqual({ ok: false, error: OpaqueClientError.SERVER_STATIC_KEY_MISMATCH })

    const loginMismatchError = new Error('login mismatch')
    await expect(
      finishOpaqueLogin({
        state: start.state,
        response: loginResponse,
        password: PASSWORD,
        identifier: IDENTIFIER,
        serverIdentifier: SERVER_IDENTIFIER,
        expectedServerStaticPublicKey: 'wrong-public-key',
        serverStaticKeyMismatchError: loginMismatchError,
      }),
    ).rejects.toBe(loginMismatchError)

    const regStart = await startOpaqueRegistration(PASSWORD)
    const { registrationResponse } = opaqueServer.server.createRegistrationResponse({
      serverSetup,
      userIdentifier: IDENTIFIER,
      registrationRequest: regStart.registrationRequest,
    })

    await expect(
      finishOpaqueRegistration({
        state: regStart.state,
        response: registrationResponse,
        password: PASSWORD,
        identifier: IDENTIFIER,
        serverIdentifier: SERVER_IDENTIFIER,
        expectedServerStaticPublicKey: 'wrong-public-key',
      }),
    ).rejects.toBeInstanceOf(OpaqueServerStaticKeyMismatchError)

    const suppliedError = new Error('custom mismatch')
    await expect(
      finishOpaqueRegistration({
        state: regStart.state,
        response: registrationResponse,
        password: PASSWORD,
        identifier: IDENTIFIER,
        serverIdentifier: SERVER_IDENTIFIER,
        expectedServerStaticPublicKey: 'wrong-public-key',
        serverStaticKeyMismatchError: suppliedError,
      }),
    ).rejects.toBe(suppliedError)
  }, 20_000)

  it('reauth 原语与登录原语同形', async () => {
    const record = await createRegistrationRecord()
    const reauthStart = await startOpaqueReauth(PASSWORD)
    const { loginResponse } = opaqueServer.server.startLogin({
      serverSetup,
      registrationRecord: record,
      startLoginRequest: reauthStart.start,
      userIdentifier: IDENTIFIER,
      identifiers: {
        client: IDENTIFIER,
        server: SERVER_IDENTIFIER,
      },
    })

    await expect(
      finishOpaqueReauth({
        state: reauthStart.state,
        response: loginResponse,
        password: PASSWORD,
        identifier: IDENTIFIER,
        serverIdentifier: SERVER_IDENTIFIER,
        expectedServerStaticPublicKey: serverPublicKey,
      }),
    ).resolves.toMatchObject({ ok: true })
  })
})
