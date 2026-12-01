import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../../helpers/auth-login'
import { createApiApp } from '../../helpers/create-api-app'

/**
 * A 段试点：`system/lang` —— CRUD 四件（无 delete 端点）+ `GET /system/lang/list/public`
 * 全 Free 公开端点（@WalnutAdminDecoratorCache 响应缓存路径，键
 * `WALNUT_CACHE_SYSTEM:LANGUAGE:PUBLIC_LIST`）。
 *
 * 缓存语义（P2-5 修复后，2026-10-28）：public 端点首次回源后 1h TTL，lang
 * create/update 挂 after-commit 失效（runAfterCommit 通道，对齐 locale 的全量刷新
 * 形态）—— CRUD 返回后下一次 public 请求立见新值。
 *
 * P2-17（2026-10-29）：lang create/update 除 public 缓存外还重算 `SYS_LANG_ID_LIST`
 * （locale 入参白名单）与全部 `SYS_LOCALE_MESSAGES` —— 新建语言后可立即写翻译，
 * 改代号时旧代号的 messages 键被清除。
 *
 * C10-2 / D9（2026-12-01）：`lang` 是 contract `Locale` 的**封闭值集**
 * （zh_CN / en_US），DTO `onlyIn` + DB `ck_sys_lang_lang` 双层拒绝。
 * 这直接改变了本 spec 的 fixture 口径：seed 层已含这两个语言行（各挂 947 条
 * seed 语言包，uq_lang + FK CASCADE），**不能**再像旧版那样 create 任意代号
 * （`z<seed8>` / `y<seed8>`）—— 一是 DTO 会 40099，二是只可能有两个语言行。
 * 因此本 spec 改为：在 seed 的 zh_CN / en_US 上做 update / list / public / 缓存
 * 断言，非法值走 40099；create 成功路径改由「重复 create 合法值 → DB 23505 →
 * 40000」证明合法值确实穿过 DTO 到达 repository（创建全新语言的能力按 D9
 * 有意消失）。afterEach 把两行的 description / status / order 还原。
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface LangRow {
  id: string
  lang?: string
  description?: string
  status?: boolean
  order?: number
  localesTotalCount?: number
  localesFinishedCount?: number
}

interface LangPublicRow {
  lang?: string
  description?: string
  order?: number
}

interface LangListData {
  data: LangRow[]
  total: number
}

interface LangSeedRow {
  id: string
  lang: string
  description: string | null
  status: boolean
  sort_order: number | null
}

const LANG_ZH = 'zh_CN'
const LANG_EN = 'en_US'

describe('A 段试点：system/lang CRUD + public 响应缓存（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  let fixture: WalnutRootUserFixture | null = null
  let userId = ''
  let langZhId = ''
  let langEnId = ''
  /** seed 行的原值（afterEach 还原，避免污染同轮其它 spec 的 en_US 读面） */
  const originals = new Map<
    string,
    { description: string | null; status: boolean; order: number | null }
  >()

  const publicCacheKey = WalnutAdminConstAppCacheKeys.SYS_LANG_LIST_PUBLIC
  const localeMessagesKey = (code: string) =>
    `${WalnutAdminConstAppCacheKeys.SYS_LOCALE_MESSAGES}:${code.replace('-', '_').toUpperCase()}`

  async function readLang(id: string): Promise<LangRow> {
    const res = await api.root('GET', api.apiPath(`/system/lang/${id}`))
    expectOk(res, 'lang read')
    return bodyOf<LangRow>(res).data
  }

  async function findLang(lang: string): Promise<LangSeedRow | undefined> {
    const rows: LangSeedRow[] = await api.pgDataSource.query(
      'SELECT id, lang, description, status, sort_order FROM sys_lang WHERE lang = $1',
      [lang],
    )
    return rows[0]
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)

    // 缓存键跨轮共享（Redis 不随集成库 drop）——先清掉上一轮残留，保证缓存路径断言从冷态开始
    await api.cleanupFixedCacheKeys(publicCacheKey, WalnutAdminConstAppCacheKeys.SYS_LANG_ID_LIST)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `lang-${seed8}`)
    userId = fixture.userId

    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)

    for (const code of [LANG_ZH, LANG_EN]) {
      const row = await findLang(code)
      expect(
        row,
        `seed 层缺少 ${code}（C10-2 后语言表是封闭值集，spec 依赖 seed 行）`,
      ).toBeDefined()
      originals.set(row!.id, {
        description: row!.description,
        status: row!.status,
        order: row!.sort_order,
      })
      if (code === LANG_ZH) langZhId = row!.id
      else langEnId = row!.id
    }
  })

  afterEach(async () => {
    // 还原 seed 行的可变列；不改 lang 代号（uq_lang + 封闭值集下没有改名场景）
    for (const [id, original] of originals) {
      await api.pgDataSource.query(
        'UPDATE sys_lang SET description = $2, status = $3, sort_order = $4 WHERE id = $1',
        [id, original.description, original.status, original.order],
      )
    }
    // update 会重算 SYS_LANG_ID_LIST 与两种语言的 SYS_LOCALE_MESSAGES（消息缓存键名是大写代号）
    await api.cleanupFixedCacheKeys(
      publicCacheKey,
      WalnutAdminConstAppCacheKeys.SYS_LANG_ID_LIST,
      localeMessagesKey(LANG_ZH),
      localeMessagesKey(LANG_EN),
    )
  })

  afterAll(async () => {
    if (api !== undefined && fixture !== null) {
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await api.pgDataSource.query('DELETE FROM sys_role WHERE id = $1', [fixture.roleId])
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupFixedCacheKeys(publicCacheKey, WalnutAdminConstAppCacheKeys.SYS_LANG_ID_LIST)
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, userId)
    }
    await app.close()
  })

  it('public 端点（匿名 + 全 Free）→ 20000 数组，且写入响应缓存键', async () => {
    const res = await api.unsigned('GET', api.apiPath('/system/lang/list/public'))
    expectOk(res, 'lang list public')
    const first = bodyOf<LangPublicRow[]>(res).data
    expect(Array.isArray(first)).toBe(true)
    expect(first.map((row) => row.lang)).toEqual(expect.arrayContaining([LANG_ZH, LANG_EN]))

    // 缓存装饰器路径：首次回源后写 WALNUT_CACHE_<key>
    expect(await api.hasWalnutCacheKey(publicCacheKey)).toBe(true)

    // 第二次命中缓存（不回源）——响应仍 20000；内容与首次一致（缓存复用）
    const cached = await api.unsigned('GET', api.apiPath('/system/lang/list/public'))
    expectOk(cached, 'lang list public (cached)')
    expect(bodyOf<LangPublicRow[]>(cached).data).toEqual(first)
  })

  it('read → 20000，seed 行回读一致（把响应 DTO 的 lang enum 真打一次）', async () => {
    const row = await readLang(langZhId)

    expect(row.id).toMatch(UUID_RE)
    expect(row.id).toBe(langZhId)
    expect(row.lang).toBe(LANG_ZH)
    expect(row.status).toBe(true)
  })

  it('update → 20000，修改持久化（合法值 en_US 不变，description/order/status 生效）', async () => {
    const updateRes = await api.root('PUT', api.apiPath(`/system/lang/${langEnId}`), {
      lang: LANG_EN,
      description: `api-spec lang updated ${seed8}`,
      order: 9,
      status: false,
    })
    expectOk(updateRes, 'lang update')

    const row = await readLang(langEnId)
    expect(row.description).toBe(`api-spec lang updated ${seed8}`)
    expect(row.order).toBe(9)
    expect(row.status).toBe(false)
  })

  it('list → 按 lang 精确过滤命中 seed 行，行附 locale 计数', async () => {
    const listRes = await api.root('POST', api.apiPath('/system/lang/list'), {
      filters: [{ field: 'lang', op: 'eq', value: LANG_ZH }],
      sort: [{ field: 'createdAt', order: 'ascend', priority: 1 }],
      page: { page: 1, pageSize: 10 },
    })
    expectOk(listRes, 'lang list')
    const list = bodyOf<LangListData>(listRes).data
    expect(list.total).toBe(1)
    expect(list.data[0]?.lang).toBe(LANG_ZH)
    expect(list.data[0]?.id).toBe(langZhId)
    // 行附 locale 计数（P3-10 的 PG list 覆写）：seed 语言包保证 total > 0，finished ⊆ total
    expect(list.data[0]?.localesTotalCount).toBeGreaterThan(0)
    expect(list.data[0]?.localesFinishedCount).toBeGreaterThanOrEqual(0)
    expect(list.data[0]?.localesFinishedCount).toBeLessThanOrEqual(
      list.data[0]?.localesTotalCount ?? 0,
    )
  })

  it('update 后 public 立见新值（P2-5：after-commit 缓存失效）', async () => {
    // 先拉一次 public 写缓存（冷态由 afterEach 的 cleanupFixedCacheKeys 保证）
    const beforeRes = await api.unsigned('GET', api.apiPath('/system/lang/list/public'))
    expectOk(beforeRes, 'lang list public before update')
    expect(bodyOf<LangPublicRow[]>(beforeRes).data.some((row) => row.lang === LANG_EN)).toBe(true)
    expect(await api.hasWalnutCacheKey(publicCacheKey)).toBe(true)

    const updateRes = await api.root('PUT', api.apiPath(`/system/lang/${langEnId}`), {
      lang: LANG_EN,
      description: `api-spec lang cache updated ${seed8}`,
      order: 1,
      status: false,
    })
    expectOk(updateRes, 'lang update for cache refresh')

    // update 提交后缓存已失效 → 下一次 public 回源，停用的 en_US 不再包含
    const afterUpdateRes = await api.unsigned('GET', api.apiPath('/system/lang/list/public'))
    expectOk(afterUpdateRes, 'lang list public after update')
    expect(bodyOf<LangPublicRow[]>(afterUpdateRes).data.some((row) => row.lang === LANG_EN)).toBe(
      false,
    )
  })

  it('update 触发 SYS_LANG_ID_LIST / SYS_LOCALE_MESSAGES 重算（P2-17 通道仍在）', async () => {
    const updateRes = await api.root('PUT', api.apiPath(`/system/lang/${langZhId}`), {
      lang: LANG_ZH,
      description: `api-spec lang refresh ${seed8}`,
      order: 2,
      status: true,
    })
    expectOk(updateRes, 'lang update for id-list refresh')

    // update 的 after-commit 全量刷新：白名单与两种语言的 messages 缓存都被重写
    expect(await api.hasWalnutCacheKey(WalnutAdminConstAppCacheKeys.SYS_LANG_ID_LIST)).toBe(true)
    expect(await api.hasWalnutCacheKey(localeMessagesKey(LANG_ZH))).toBe(true)
    expect(await api.hasWalnutCacheKey(localeMessagesKey(LANG_EN))).toBe(true)
  })

  it('create 非法 lang（ja_JP / zh-CN）→ 40099，不落行（D9 的核心行为变更）', async () => {
    for (const lang of ['ja_JP', 'zh-CN']) {
      const res = await api.root('POST', api.apiPath('/system/lang'), {
        lang,
        description: `api-spec illegal ${lang}`,
        order: 1,
        status: true,
      })
      expect(bodyOf(res).code, lang).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)

      const rows: Array<{ c: number }> = await api.pgDataSource.query(
        'SELECT count(*)::int AS c FROM sys_lang WHERE lang = $1',
        [lang],
      )
      expect(rows[0]?.c, lang).toBe(0)
    }
  })

  it('update 非法 lang（ja_JP）→ 40099，原行保持不变', async () => {
    const before = await readLang(langZhId)

    const res = await api.root('PUT', api.apiPath(`/system/lang/${langZhId}`), {
      lang: 'ja_JP',
      description: 'should not persist',
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)

    const after = await readLang(langZhId)
    expect(after.lang).toBe(LANG_ZH)
    expect(after.description).toBe(before.description)
  })

  it('create 合法值（契约内）穿过 DTO 到达 DB：重复 create zh_CN 撞 uq_lang → 40000', async () => {
    const res = await api.root('POST', api.apiPath('/system/lang'), {
      lang: LANG_ZH,
      description: `duplicate ${seed8}`,
      order: 1,
      status: true,
    })
    // 40099 是 DTO 拒绝；40000 是 DB 23505（uq_lang）映射 —— 证明合法值确实过了 DTO 层
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })

  it('校验失败 → 40099（未知字段 forbidNonWhitelisted）', async () => {
    const res = await api.root('POST', api.apiPath('/system/lang'), {
      lang: LANG_ZH,
      description: 'x',
      order: 1,
      status: true,
      notAField: 'boom',
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
  })

  it('未登录 CRUD → 40101（public 端点不受影响）', async () => {
    const res = await api.anon('POST', api.apiPath('/system/lang'), {
      lang: LANG_ZH,
      description: 'x',
      order: 1,
      status: true,
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)

    const pub = await api.unsigned('GET', api.apiPath('/system/lang/list/public'))
    expectOk(pub, 'lang list public stays anonymous')
  })
})
