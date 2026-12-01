import type { INestApplication } from '@nestjs/common'
import type { DataSource } from 'typeorm'
import { randomUUID } from 'node:crypto'

import {
  SysLangEntity,
  SysLangRepoService,
  SysLangService,
  SysLocaleEntity,
  SysLocaleService,
  SysLocaleSharedService,
} from '@walnut-server/system'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createIntegrationApp, getWalnutPgDataSource } from '../helpers/create-integration-app'
import { INTEGRATION_DATABASE_NAME } from '../helpers/integration.const'

/**
 * B2 i18n 聚合 SQL 重写的对账基准（phase2 5.2 / phase3-plan §1 B2）。
 *
 * lang.repo.service 的两条 Mongo 聚合管道迁 PG 后，输出形态必须与 Mongo 版逐字段一致
 * （消费方是 admin 启动时的 locale message 拉取，接口形态不能变）：
 *
 * - findByIdWithLocaleCounts：双 $lookup + $size 计数 → 相关子查询计数（含 value IS NOT
 *   NULL 的 finished 口径）；查无此 lang 返回 undefined 与 Mongo 版 res[0] 一致。
 * - findMessagesByLang：$arrayToObject 动态消息 map → jsonb_object_agg —— value 为 null
 *   的条目产出 `"key": null`（双方一致）；无匹配语言时 Mongo 版 res[0] 为 undefined
 *   （上层 `.data` 即炸），PG 版 COALESCE 兜底为 `{ data: {} }` —— 本套用例按 PG 版
 *   兜底口径断言（phase2 5.2 定案）。
 * - 顺带覆盖 lang list（process = finished/total*100）、locale list 分组聚合
 *（value 模糊 / langId 缺翻译过滤 / 公共 key 过滤）与 locale message 全链路。
 *
 * C10-2 / D9（2026-12-01）后的 fixture 口径：`sys_lang.lang` 是 contract Locale 的封闭
 * 值集（zh_CN / en_US）且 seed 层已灌入这两行（各 947 条语言包），因此本 spec 不再
 * 直插 `b2int_<uuid>` 语言行 —— 那样会撞 DTO/DB 两层校验（DB 侧 23514）。
 * 所有用例改为在 seed 的两个语言上写**唯一种子 key** 的 locale 行，计数断言用
 * 「基线 + 增量」而不是绝对值；afterEach 按 key 前缀清掉本轮行，语言行保持不动
 * （删 seed 语言会按 FK CASCADE 带走 947 条语言包）。
 * 「零 locale 的 lang 计数 0/0」在封闭值集 + seed 恒有两语言的前提下不可达，已移除。
 */
describe('B2 lang/locale i18n aggregation rewrite (on real PG)', () => {
  let app: INestApplication
  let pgDataSource: DataSource
  let langRepoService: SysLangRepoService
  let langService: SysLangService
  let localeService: SysLocaleService
  let localeSharedService: SysLocaleSharedService

  const LANG_ZH = 'zh_CN'
  const LANG_EN = 'en_US'
  /** 本轮 locale 行的 key 前缀（afterEach 只清自己的行） */
  const KEY_PREFIX = 'b2int.'
  let zhId = ''
  let enId = ''

  function uniqueLocaleKey() {
    return `${KEY_PREFIX}${randomUUID().replaceAll('-', '').slice(0, 12)}`
  }

  async function localeCounts(langId: string): Promise<{ total: number; finished: number }> {
    const rows: Array<{ total: number; finished: number }> = await pgDataSource.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE value IS NOT NULL)::int AS finished
         FROM sys_locale
        WHERE lang_id = $1`,
      [langId],
    )
    return rows[0] ?? { total: 0, finished: 0 }
  }

  /** 直插 locale 行（lang 行来自 seed；FK：locale.lang_id → sys_lang） */
  async function addLocales(langId: string, locales: Array<{ key: string; value: string | null }>) {
    const localeRepo = pgDataSource.getRepository(SysLocaleEntity)
    await localeRepo.save(
      locales.map((locale) =>
        localeRepo.create({
          langId,
          key: locale.key,
          value: locale.value,
        }),
      ),
    )
  }

  beforeAll(async () => {
    app = await createIntegrationApp()
    pgDataSource = getWalnutPgDataSource(app)
    langRepoService = app.get(SysLangRepoService)
    langService = app.get(SysLangService)
    localeService = app.get(SysLocaleService)
    localeSharedService = app.get(SysLocaleSharedService)

    expect(pgDataSource.options.database).toBe(INTEGRATION_DATABASE_NAME)

    const langs = await pgDataSource.getRepository(SysLangEntity).find()
    zhId = langs.find((lang) => lang.lang === LANG_ZH)?.id ?? ''
    enId = langs.find((lang) => lang.lang === LANG_EN)?.id ?? ''
    expect(zhId, 'seed 层缺少 zh_CN').not.toBe('')
    expect(enId, 'seed 层缺少 en_US').not.toBe('')
  })

  afterEach(async () => {
    // 只删本轮写入的 locale 行；seed 语言行与它们的 947 条语言包保持不动
    await pgDataSource.query('DELETE FROM sys_locale WHERE key LIKE $1', [`${KEY_PREFIX}%`])
  })

  afterAll(async () => {
    await pgDataSource.query('DELETE FROM sys_locale WHERE key LIKE $1', [`${KEY_PREFIX}%`])
    await app.close()
  })

  it('findByIdWithLocaleCounts：total / finished 计数口径与 Mongo 版一致（finished 排除 value=null）', async () => {
    const before = await localeCounts(zhId)
    const key1 = uniqueLocaleKey()
    const key2 = uniqueLocaleKey()
    await addLocales(zhId, [
      { key: key1, value: 'v1' },
      { key: key2, value: null },
    ])

    const result = await langRepoService.findByIdWithLocaleCounts(zhId)

    expect(result).toBeDefined()
    expect(result!.id).toBe(zhId)
    expect(result!.lang).toBe(LANG_ZH)
    // 计数是整行聚合（含 seed 语言包）—— 断言增量而不是绝对值
    expect(result!.localesTotalCount).toBe(before.total + 2)
    expect(result!.localesFinishedCount).toBe(before.finished + 1)
  })

  it('findByIdWithLocaleCounts：查无此 lang 返回 undefined（Mongo 版 res[0] 口径）', async () => {
    const missing = await langRepoService.findByIdWithLocaleCounts(randomUUID())
    expect(missing).toBeUndefined()
  })

  it('DB 层 CHECK（C10-2 / D9）：直插非法 lang → 23514 ck_sys_lang_lang', async () => {
    // 绕开 DTO / service 直打 SQL —— 这一层是「脚本 / 临时 SQL 也写不进去」的最后防线
    await expect(
      pgDataSource.query(
        `INSERT INTO sys_lang (lang, description, sort_order, status)
         VALUES ('ja_JP', 'int-spec illegal', 1, true)`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'ck_sys_lang_lang' })
  })

  it('findMessagesByLang：消息 map 输出形态与 Mongo 版逐字段一致（缺失翻译产出 "key": null）', async () => {
    const key1 = uniqueLocaleKey()
    const key2 = uniqueLocaleKey()
    const key3 = uniqueLocaleKey()
    await addLocales(zhId, [
      { key: key1, value: 'value one' },
      { key: key2, value: null },
      { key: key3, value: 'value three' },
    ])

    const result = await langRepoService.findMessagesByLang(LANG_ZH)

    // $arrayToObject / jsonb_object_agg 的逐字段对账：null 保留、值原样
    expect(result.data[key1]).toBe('value one')
    expect(result.data[key2]).toBeNull()
    expect(result.data[key3]).toBe('value three')
  })

  it('findMessagesByLang：无匹配语言兜底为空 map（{ data: {} }，phase2 5.2 定案）', async () => {
    const result = await langRepoService.findMessagesByLang('ja_JP' as never)

    expect(result).toEqual({ data: {} })
  })

  it('findPublic：只出启用语言，投影键恰为 order / lang / description（无 id、无时间戳）', async () => {
    const baseline = await langRepoService.findPublic()
    expect(baseline.map((row) => row.lang)).toEqual(expect.arrayContaining([LANG_ZH, LANG_EN]))
    for (const row of baseline) {
      expect(Object.keys(row).sort()).toEqual(['description', 'lang', 'order'])
    }

    // 停用 en_US 后不在 public 读面 —— 直接改列 + finally 还原（不能删行：seed 语言包会级联消失）
    await pgDataSource.query('UPDATE sys_lang SET status = false WHERE id = $1', [enId])
    try {
      const result = await langRepoService.findPublic()
      expect(result.some((row) => row.lang === LANG_EN)).toBe(false)
      expect(result.some((row) => row.lang === LANG_ZH)).toBe(true)
    } finally {
      await pgDataSource.query('UPDATE sys_lang SET status = true WHERE id = $1', [enId])
    }
  })

  it('lang list：行附 locale 计数与 process（finished/total*100），total 只含过滤后行', async () => {
    const before = await localeCounts(zhId)
    const finishedKey = uniqueLocaleKey()
    const pendingKey = uniqueLocaleKey()
    await addLocales(zhId, [
      { key: finishedKey, value: 'done' },
      { key: pendingKey, value: null },
    ])

    const result = await langService.list({
      filters: [{ field: 'lang', op: 'eq', value: LANG_ZH }],
      page: { page: 1, pageSize: 10 },
    } as never)

    expect(result.total).toBe(1)
    expect(result.data).toHaveLength(1)

    const row = result.data[0] as never as Record<string, unknown>
    expect(row.id).toBe(zhId)
    expect(row.localesTotalCount).toBe(before.total + 2)
    expect(row.localesFinishedCount).toBe(before.finished + 1)
    expect(row.process).toBeCloseTo(((before.finished + 1) / (before.total + 2)) * 100)
  })

  it('locale list：按 key 分组出 process（finished/langs.length）、createdAt/updatedAt 取组内首条', async () => {
    const translatedKey = uniqueLocaleKey()
    const partialKey = uniqueLocaleKey()

    // translatedKey 两语言全翻译 → finished=2；partialKey 仅 zh 翻译 → finished=1
    await addLocales(zhId, [
      { key: translatedKey, value: 't-zh' },
      { key: partialKey, value: 'partial-zh' },
    ])
    await addLocales(enId, [
      { key: translatedKey, value: 't-en' },
      { key: partialKey, value: null },
    ])

    // process 分母 = 全库语言总数（封闭值集下 = 2）
    const langsCount = (await langRepoService.findAll()).length

    const result = await localeService.list({
      filters: [{ field: 'key', op: 'like', value: partialKey }],
      page: { page: 1, pageSize: 10 },
    } as never)

    expect(result.total).toBe(1)
    const row = result.data[0] as never as Record<string, unknown>
    expect(row.key).toBe(partialKey)
    // Mongo 版 _id = 分组键；D16② 定名 groupKey（不再是 id —— 列表行的 id 是「uuid 主键」的语义，
    // 分组键叫 id 会让前端把它当主键）
    expect(row.groupKey).toBe(partialKey)
    expect(row).not.toHaveProperty('id')
    expect(row.process).toBeCloseTo(1 / langsCount)
    expect(row.createdAt).toBeInstanceOf(Date)
    expect(row.updatedAt).toBeInstanceOf(Date)
  })

  it('locale list：value 模糊是文档级过滤（未命中的 key 整组消失，process 分子不受影响）', async () => {
    const needle = `needle-${randomUUID().slice(0, 8)}`
    const hitKey = uniqueLocaleKey()
    const missKey = uniqueLocaleKey()
    await addLocales(zhId, [
      { key: hitKey, value: `the ${needle} here` },
      { key: missKey, value: 'nothing to see' },
    ])

    const result = await localeService.list({
      filters: [{ field: 'value', op: 'like', value: needle }],
      page: { page: 1, pageSize: 10 },
    } as never)

    expect(result.total).toBe(1)
    const row = result.data[0] as never as Record<string, unknown>
    expect(row.key).toBe(hitKey)
    // finished 在文档级过滤之前计好（Mongo $group 在前）：该 key 单语言 finished=1，
    // process = finished / 全库语言总数
    const langsCount = (await langRepoService.findAll()).length
    expect(row.process).toBeCloseTo(1 / langsCount)
  })

  it('locale list：langId 过滤 = 找该语言的缺翻译 key（docs.langId 等值 + docs.value IS NULL）', async () => {
    const missingKey = uniqueLocaleKey()
    const translatedKey = uniqueLocaleKey()
    await addLocales(zhId, [
      { key: missingKey, value: 'translated' },
      { key: translatedKey, value: 'translated' },
    ])
    await addLocales(enId, [
      { key: translatedKey, value: 'translated' },
      { key: missingKey, value: null },
    ])

    const result = await localeService.list({
      filters: [
        { field: 'langId', op: 'eq', value: enId },
        // 同时按本轮 key 前缀收敛，避免 seed / 其它 spec 的历史缺翻译行混进来
        { field: 'key', op: 'like', value: missingKey },
      ],
      page: { page: 1, pageSize: 10 },
    } as never)

    expect(result.total).toBe(1)
    const row = result.data[0] as never as Record<string, unknown>
    expect(row.key).toBe(missingKey)
  })

  it('locale read：出参 { [langId]: value, key }，langId 即 uuid（原 ObjectId.toString() 语义）', async () => {
    const key = uniqueLocaleKey()
    await addLocales(zhId, [{ key, value: 'read-value' }])

    const result = await localeService.read(key)

    expect(result).toEqual({
      [zhId]: 'read-value',
      key,
    })
  })

  it('locale message 全链路：getLocaleMessage 返回扁平消息 map（admin 启动拉取的消费形态）', async () => {
    const key1 = uniqueLocaleKey()
    const key2 = uniqueLocaleKey()
    await addLocales(zhId, [
      { key: key1, value: 'msg one' },
      { key: key2, value: null },
    ])

    const result = await localeSharedService.getLocaleMessage(LANG_ZH, false)

    expect(result[key1]).toBe('msg one')
    expect(result[key2]).toBeNull()
  })
})
