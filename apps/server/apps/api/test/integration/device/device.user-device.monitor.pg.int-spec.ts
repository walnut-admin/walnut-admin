import type { INestApplication } from '@nestjs/common'
import type { DataSource } from 'typeorm'
import { createHash, randomUUID } from 'node:crypto'

import { ALSRequestService } from '@walnut-server/als'
import {
  AppMonitorUserBasicRepository,
  AppMonitorUserRepositoryService,
  AppMonitorUserService,
} from '@walnut-server/app-domain'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { DBTransactionHooksStore } from '@walnut-server/db'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { SysUserDeviceRepositoryService, SysUserDeviceService } from '@walnut-server/identity'
import {
  generateDeviceId,
  isValidDeviceId,
  SysDeviceBasicRepository,
  SysDeviceRepositoryService,
  SysDeviceService,
} from '@walnut-server/system'
import { Role } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'
import { integrationDatabaseName } from '../helpers/integration.const'

/**
 * B6 设备三角用例（phase2 4.8/4.9/4.21 / phase3-plan §1 B6，on real PG）：
 * device：按业务键 device_id 注册（initial upsert 覆盖写 + uq_device_id）、ipHistory/locationHistory 追加与 5 条截断语义、列表 location 过滤（jsonb ILIKE）、按业务键删除；IP 一律用私网段（ip.service 对本机 IP 确定性返回 LOCAL，不发外网请求）；
 * user_device ↔ device：device_id 是**业务键** FK（Q5 定案）—— 未知业务键拒绝、(user_id, device_id) UNIQUE、设备删除 CASCADE、锁状态批量翻转、updateUserDeviceLastActiveAt 的基线（含 isNil 反转分支的原始行为）；
 * monitor_user：visitorId upsert、left 过滤、populated user（sys_user 同源表）、forceQuit 链路（PG 读行 + doSignout；B7b 起 refresh revoke 写腿同为 PG，同库断言 revoked）、JOIN 版列表。
 */

const LOCAL_LOCATION = { country: 'LOCAL', region: 'LOCAL', city: 'LOCAL' }

/**
 * 设备业务键：必须是服务端签发的形态（d1_ + 32 位小写 hex）—— migration 的 ck_device_device_id_form 会拦旧形态（64 位 hex / 任意可读标签）。
 * 标签到 id 的映射是确定性的：插入与断言用同一标签即得同一个 id，无需在两个地方各写一遍字面量。
 */
function devId(label: string) {
  const digest = createHash('sha256').update(label).digest('hex').slice(0, 32)
  return `d1_${digest}`
}

describe('B6 device / user_device / monitor_user (on real PG)', () => {
  let app: INestApplication
  let pgDataSource: DataSource

  let deviceBasicRepo: SysDeviceBasicRepository
  let deviceRepoService: SysDeviceRepositoryService
  let deviceService: SysDeviceService
  let userDeviceRepo: SysUserDeviceRepositoryService
  let userDeviceService: SysUserDeviceService
  let monitorBasicRepo: AppMonitorUserBasicRepository
  let monitorRepoService: AppMonitorUserRepositoryService
  let monitorUserService: AppMonitorUserService
  let als: ALSRequestService

  /**
   * 数据权限一期：app_monitor_user 已注册（allowAnonymous），直接调
   * AppMonitorUserBasicRepository 的用例必须显式进入系统通道。
   */
  const itSystem = (name: string, fn: () => Promise<void>) =>
    it(name, async () => als.runAsSystem(fn))

  const seed = randomUUID()
  const unique = (prefix: string) => `${prefix}-${seed}`

  let pgUserId = ''

  async function countPg(table: string, where: string, params: unknown[]) {
    const rows: Array<{ c: number }> = await pgDataSource.query(
      `SELECT count(*)::int AS c FROM ${table} WHERE ${where}`,
      params,
    )
    return rows[0]?.c
  }

  /** 复刻 tx.interceptor 的 ALS 钩子通道：initial 内部走 registerAfterCommitHook（strict 版） */
  async function runInHookStore<T>(fn: () => Promise<T>): Promise<T> {
    const hooks: (() => Promise<void>)[] = []
    const result = await DBTransactionHooksStore.run(hooks, async () => fn())
    for (const hook of hooks) {
      await hook()
    }
    return result
  }

  /**
   * initial 只读这几个字段的**请求替身**（不是完整 Request）。
   * 走 `as unknown as` 是刻意的：TS 6 起这个对象字面量与 `IWalnutAdminExpressRequest`
   * 互不 comparable（HEAD 上就已报 TS2352，与本批改动无关）—— 测试替身不该为了骗过类型
   * 断言去补 30 个用不到的字段。
   */
  function makeFakeReq(fingerprint: string, deviceId?: string) {
    return {
      fingerprint,
      signedCookies:
        deviceId === undefined ? {} : { [WalnutAdminConstCookieKeys.DEVICE_ID]: deviceId },
      realIp: '10.9.9.9',
      os: 'windows',
      browser: 'chrome',
      userAgent: { ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0' },
    } as unknown as IWalnutAdminExpressRequest
  }

  beforeAll(async () => {
    app = await createIntegrationApp()
    pgDataSource = getWalnutPgAdminDataSource(app)
    expect(pgDataSource.options.database).toBe(integrationDatabaseName())

    deviceBasicRepo = app.get(SysDeviceBasicRepository)
    deviceRepoService = app.get(SysDeviceRepositoryService)
    deviceService = app.get(SysDeviceService)
    userDeviceRepo = app.get(SysUserDeviceRepositoryService)
    userDeviceService = app.get(SysUserDeviceService)
    monitorBasicRepo = app.get(AppMonitorUserBasicRepository)
    monitorRepoService = app.get(AppMonitorUserRepositoryService)
    monitorUserService = app.get(AppMonitorUserService)
    als = app.get(ALSRequestService)

    const userRows: Array<{ id: string }> = await pgDataSource.query(
      'INSERT INTO sys_user (user_name) VALUES ($1) RETURNING id',
      [unique('b6-user')],
    )
    pgUserId = userRows[0]?.id ?? ''
  })

  afterAll(async () => {
    await app.close()
  })

  describe('sys_device：注册（业务键 upsert）与唯一约束', () => {
    itSystem(
      'initial：按业务键 device_id upsert —— 首次插入全字段落位（sr/vp/geo 拍平、locationHistory 种子）',
      async () => {
        const fingerprint = unique('fp-initial')
        const payload = {
          deviceName: unique('b6-device-initial'),
          private: false,
          sr: { height: 2000, width: 1100 },
          vp: { height: 900, width: 800 },
          hardwareInfo: { cpuCores: 8 },
          deviceInfo: { platform: 'win32', netType: 'wifi', isp: 'telecom' },
        }

        const deviceId = generateDeviceId()
        const res = await runInHookStore(async () =>
          deviceService.initial(
            makeFakeReq(fingerprint, deviceId),
            payload as never,
            pgDataSource.manager,
          ),
        )

        expect(res.deviceId).toBe(deviceId)
        // 私网 IP → ip.service 确定性返回 LOCAL（无 countryCode/经纬度）
        expect(res.locationInfo).toMatchObject(LOCAL_LOCATION)

        const device = await deviceRepoService.findDeviceByDeviceId(deviceId)
        expect(device).not.toBeNull()
        expect(device!.deviceName).toMatch(/^desktop_[0-9a-f]{8}$/)
        expect(device!.srHeight).toBe(2000)
        expect(device!.srWidth).toBe(1100)
        expect(device!.vpHeight).toBe(900)
        expect(device!.vpWidth).toBe(800)
        expect(device!.geoLongitude).toBeNull()
        expect(device!.geoLatitude).toBeNull()
        expect(device!.deviceInfo).toMatchObject({
          os: 'windows',
          browser: 'chrome',
          type: 'desktop',
        })
        expect(device!.locationInfo).toMatchObject(LOCAL_LOCATION)
        expect(device!.locationHistory).toHaveLength(1)
        expect(device!.locationHistory[0]).toMatchObject({
          ip: '10.9.9.9',
          location: LOCAL_LOCATION,
        })
        expect(device!.ipHistory).toEqual(['10.9.9.9'])
        expect(device!.ip).toBe('10.9.9.9')
        expect(device!.active).toBe(true)
        expect(device!.riskScore).toBe(0)
      },
    )

    itSystem(
      'initial 幂等键 = cookie（B5）：同 cookie 重复 initial 覆盖同一行；无 cookie 两次 ⇒ 两个不同 id',
      async () => {
        const fingerprint = unique('fp-initial')

        // 同一个服务端签发的 id 连发两次 ⇒ 同一行整体覆盖（幂等键是 cookie，不是指纹）
        const sameId = generateDeviceId()
        await runInHookStore(async () =>
          deviceService.initial(
            makeFakeReq(fingerprint, sameId),
            {
              private: false,
              sr: { height: 2000, width: 1100 },
              vp: { height: 900, width: 800 },
              hardwareInfo: {},
              deviceInfo: {},
            } as never,
            pgDataSource.manager,
          ),
        )

        await runInHookStore(async () =>
          deviceService.initial(
            makeFakeReq(fingerprint, sameId),
            {
              private: false,
              sr: { height: 1000, width: 500 },
              vp: { height: 400, width: 300 },
              hardwareInfo: {},
              deviceInfo: {},
            } as never,
            pgDataSource.manager,
          ),
        )

        expect(await countPg('sys_device', 'device_id = $1', [sameId])).toBe(1)
        const device = await deviceRepoService.findDeviceByDeviceId(sameId)
        expect(device!.srHeight).toBe(1000)

        // 同一个指纹、但没有 cookie ⇒ 每次都是新身份（指纹不再派生 id）
        const a = await runInHookStore(async () =>
          deviceService.initial(
            makeFakeReq(fingerprint),
            {
              private: false,
              sr: { height: 800, width: 600 },
              vp: { height: 400, width: 300 },
              hardwareInfo: {},
              deviceInfo: {},
            } as never,
            pgDataSource.manager,
          ),
        )
        const b = await runInHookStore(async () =>
          deviceService.initial(
            makeFakeReq(fingerprint),
            {
              private: false,
              sr: { height: 800, width: 600 },
              vp: { height: 400, width: 300 },
              hardwareInfo: {},
              deviceInfo: {},
            } as never,
            pgDataSource.manager,
          ),
        )

        expect(a.deviceId).not.toBe(b.deviceId)
        expect(isValidDeviceId(a.deviceId)).toBe(true)
        expect(isValidDeviceId(b.deviceId)).toBe(true)
      },
    )

    itSystem('uq_device_id：业务键重复插入拒绝（对齐 Mongo unique）', async () => {
      const deviceId = devId('b6-dup-device')
      await deviceBasicRepo.create({
        deviceName: unique('b6-dup-device-name'),
        deviceId,
        deviceInfo: {},
        ipHistory: [],
      })

      await expect(
        deviceBasicRepo.create({
          deviceName: unique('b6-dup-device-name-2'),
          deviceId,
          deviceInfo: {},
          ipHistory: [],
        }),
      ).rejects.toThrow()
    })
  })

  describe('sys_device：ipHistory/locationHistory 追加语义', () => {
    itSystem('新 IP 追加（两列同索引同步）、旧 IP 原位替换、超过 5 条 shift 截断', async () => {
      const deviceId = devId('b6-ip-device')
      await deviceBasicRepo.create({
        deviceName: unique('b6-ip-device-name'),
        deviceId,
        deviceInfo: {},
        ipHistory: ['10.0.0.1'],
        locationHistory: [{ ip: '10.0.0.1', location: { country: 'China' }, timestamp: 1 }],
      })

      // 新 IP → 追加（私网 IP → LOCAL 定位）
      await deviceRepoService.updateIpAndLocation(deviceId, '10.0.0.2')
      let device = await deviceRepoService.findDeviceByDeviceId(deviceId)
      expect(device!.ipHistory).toEqual(['10.0.0.1', '10.0.0.2'])
      expect(device!.locationHistory).toHaveLength(2)
      expect(device!.locationHistory[1]).toMatchObject({ ip: '10.0.0.2', location: LOCAL_LOCATION })
      expect(device!.locationHistory[1]?.timestamp).toBeGreaterThan(1)
      expect(device!.ip).toBe('10.0.0.2')
      expect(device!.locationInfo).toMatchObject(LOCAL_LOCATION)

      // 已存在 IP → 原位替换（长度不变）
      const before = device!.locationHistory[0]?.timestamp
      await deviceRepoService.updateIpAndLocation(deviceId, '10.0.0.1')
      device = await deviceRepoService.findDeviceByDeviceId(deviceId)
      expect(device!.ipHistory).toEqual(['10.0.0.1', '10.0.0.2'])
      expect(device!.locationHistory).toHaveLength(2)
      expect(device!.locationHistory[0]?.timestamp).toBeGreaterThan(before ?? 0)

      // 追加到 5 条上限后继续追加 → shift 截断（保 5 条，最旧者出局）
      await deviceRepoService.updateIpAndLocation(deviceId, '10.0.0.3')
      await deviceRepoService.updateIpAndLocation(deviceId, '10.0.0.4')
      await deviceRepoService.updateIpAndLocation(deviceId, '10.0.0.5')
      await deviceRepoService.updateIpAndLocation(deviceId, '10.0.0.6')
      device = await deviceRepoService.findDeviceByDeviceId(deviceId)
      expect(device!.ipHistory).toEqual([
        '10.0.0.2',
        '10.0.0.3',
        '10.0.0.4',
        '10.0.0.5',
        '10.0.0.6',
      ])
      expect(device!.locationHistory.map((i) => i.ip)).toEqual(device!.ipHistory)

      // 未知业务键 → NotFound
      await expect(
        deviceRepoService.updateIpAndLocation(unique('b6-ghost'), '10.0.0.7'),
      ).rejects.toThrow()
    })

    itSystem('list：location 过滤打在 location_info 三个子字段（ILIKE 字面量）', async () => {
      const res = await deviceService.list({
        filters: [{ field: 'location', op: 'like', value: 'local' }],
        page: { page: 1, pageSize: 10 },
      } as never)

      expect(res.total).toBeGreaterThanOrEqual(1)
      expect(res.data.some((i) => isValidDeviceId(i.deviceId))).toBe(true)

      const miss = await deviceService.list({
        filters: [{ field: 'location', op: 'like', value: 'atlantis' }],
        page: { page: 1, pageSize: 10 },
      } as never)
      expect(miss.total).toBe(0)
    })

    // 拍板-5：残留设备行**只打 stale 标记、不再物理删除** —— 行还在（cookie 不会因
    // 行消失而永久 40605），banned / locked 原地保留（删行不再能洗掉封禁）。
    itSystem('markDeviceStale：标记 stale + active=false 且返回标记前快照（行仍在）', async () => {
      const deviceId = devId('b6-stale-device')
      await deviceBasicRepo.create({
        deviceName: unique('b6-stale-device-name'),
        deviceId,
        deviceInfo: {},
        ipHistory: [],
        active: true,
      })

      const snapshot = (await deviceRepoService.markDeviceStale(deviceId)) as {
        deviceId: string
        stale: boolean
      }
      expect(snapshot.deviceId).toBe(deviceId)
      // 快照是「标记前」的形态
      expect(snapshot.stale).toBe(false)

      const rows: Array<{ stale: boolean; active: boolean }> = await pgDataSource.query(
        'SELECT stale, active FROM sys_device WHERE device_id = $1',
        [deviceId],
      )
      expect(rows[0]?.stale).toBe(true)
      expect(rows[0]?.active).toBe(false)
      expect(await countPg('sys_device', 'device_id = $1', [deviceId])).toBe(1)

      // 行不存在时返回 null（调用方据此报「无事可做」）
      expect(await deviceRepoService.markDeviceStale(unique('b6-stale-missing'))).toBeNull()
    })
  })

  describe('sys_user_device ↔ sys_device：业务键 FK', () => {
    let deviceAKey = ''
    let deviceBKey = ''

    itSystem('未知业务键插入拒绝；已知业务键插入成功；(user_id, device_id) UNIQUE', async () => {
      deviceAKey = devId('b6-ua-device')
      deviceBKey = devId('b6-ub-device')
      await deviceBasicRepo.create({
        deviceName: unique('b6-ua-name'),
        deviceId: deviceAKey,
        deviceInfo: {},
        ipHistory: [],
      })
      await deviceBasicRepo.create({
        deviceName: unique('b6-ub-name'),
        deviceId: deviceBKey,
        deviceInfo: {},
        ipHistory: [],
      })

      // FK 挂在业务键 sys_device(device_id)（Q5 定案）：幽灵业务键拒绝，
      // 且必须是 PG 的 foreign_key_violation（23503）—— B7a review 挂单补错误码断言
      await expect(
        pgDataSource.query('INSERT INTO sys_user_device (user_id, device_id) VALUES ($1, $2)', [
          pgUserId,
          devId('b6-ghost-device'),
        ]),
      ).rejects.toMatchObject({ code: '23503' })

      const row = await userDeviceRepo.upsertDevice(pgUserId, deviceAKey, unique('b6-ua-name'))
      expect(row.deviceId).toBe(deviceAKey)
      expect(row.deviceName).toBe(unique('b6-ua-name'))
      // 幂等：同 (user, device) 再 upsert 返回既有行
      const again = await userDeviceRepo.upsertDevice(pgUserId, deviceAKey, 'renamed')
      expect(again.id).toBe(row.id)

      await userDeviceRepo.upsertDevice(pgUserId, deviceBKey, unique('b6-ub-name'))

      // uq_user_device (user_id, device_id)：重复绑定拒绝（Q2 定案补 UNIQUE）
      await expect(
        pgDataSource.query('INSERT INTO sys_user_device (user_id, device_id) VALUES ($1, $2)', [
          pgUserId,
          deviceAKey,
        ]),
      ).rejects.toThrow()
    })

    itSystem(
      'updateLockStatusForAllDevices：$ne 语义批量翻转 + isAnyDeviceLockedForUser',
      async () => {
        expect(await userDeviceRepo.isAnyDeviceLockedForUser(pgUserId)).toBe(false)

        await userDeviceRepo.updateLockStatusForAllDevices(pgUserId, true)
        expect(await userDeviceRepo.isAnyDeviceLockedForUser(pgUserId)).toBe(true)
        expect(await userDeviceRepo.isDeviceLockedForUser(pgUserId, deviceAKey)).toBe(true)
        expect(await userDeviceRepo.isDeviceLockedForUser(pgUserId, deviceBKey)).toBe(true)

        await userDeviceRepo.updateLockStatusForAllDevices(pgUserId, false)
        expect(await userDeviceRepo.isAnyDeviceLockedForUser(pgUserId)).toBe(false)
      },
    )

    itSystem('updateUserDeviceLastActiveAt：基线语义（含 isNil 反转分支的原始行为）', async () => {
      const target = await userDeviceRepo.findByUserAndDevice(pgUserId, deviceAKey)
      expect(target).not.toBeNull()
      // 行刚建，lastActiveAt 尚未置值
      expect(target!.lastActiveAt).toBeNull()

      // userId 为 nil → Mongo 版 `new Types.ObjectId(undefined)` 生成全新 id 恒匹配空集；
      // PG 侧等价（一次性随机 uuid）→ 返回 null，行不动
      expect(await userDeviceRepo.updateUserDeviceLastActiveAt(deviceAKey, undefined)).toBeNull()
      const untouched = await userDeviceRepo.findByUserAndDevice(pgUserId, deviceAKey)
      expect(untouched!.lastActiveAt).toBeNull()

      // userId 非 nil → 按 deviceId 更新命中行
      const updated = await userDeviceRepo.updateUserDeviceLastActiveAt(deviceAKey, pgUserId)
      expect(updated!.lastActiveAt).not.toBeNull()
      expect(updated!.lastActiveAt!.getTime()).toBeGreaterThan(0)
    })

    itSystem('删除设备 → user_device 行级联消失（ON DELETE CASCADE）', async () => {
      await pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [deviceAKey])

      expect(await countPg('sys_device', 'device_id = $1', [deviceAKey])).toBe(0)
      expect(await countPg('sys_user_device', 'device_id = $1', [deviceAKey])).toBe(0)
      // 另一台设备不受影响
      expect(await countPg('sys_user_device', 'device_id = $1', [deviceBKey])).toBe(1)
    })
  })

  describe('app_monitor_user：upsert、active 过滤、populated user', () => {
    // findOneAndUpdate 的**行键**从 visitorId 改成 device_id（服务端解析的
    // 设备身份）。visitorId 仍在写集里（首行登记用），但不再决定命中哪一行。
    itSystem('findOneAndUpdate：deviceId upsert（先插后改），DB 默认值落位', async () => {
      const visitorId = unique('b6-visitor-1')
      const deviceAKey = devId('b6-m-device')

      await deviceBasicRepo.create({
        deviceName: unique('b6-m-name'),
        deviceId: deviceAKey,
        deviceInfo: { os: 'windows', browser: 'chrome' },
        ip: '9.9.9.9',
        locationInfo: { country: 'China' },
        ipHistory: [],
      })

      const created = await monitorRepoService.findOneAndUpdate(
        { deviceId: deviceAKey },
        { visitorId, deviceId: deviceAKey, auth: true, currentRouter: '/home' },
        { upsert: true },
      )
      expect(created!.visitorId).toBe(visitorId)
      expect(created!.deviceId).toBe(deviceAKey)
      expect(created!.auth).toBe(true)
      expect(created!.focus).toBe(false)
      expect(created!.left).toBe(false)
      expect(created!.firstVisitAt).not.toBeNull()
      expect(created!.lastActiveAt).not.toBeNull()

      // 二次写：同 deviceId 命中同一行（行键是设备，不是指纹）
      const updated = await monitorRepoService.findOneAndUpdate(
        { deviceId: deviceAKey },
        { deviceId: deviceAKey, currentRouter: '/settings' },
        { upsert: true },
      )
      expect(updated!.id).toBe(created!.id)
      expect(updated!.currentRouter).toBe('/settings')
      // 指纹列没被二次写改写（那次 update 里没带 visitorId）
      expect(updated!.visitorId).toBe(visitorId)
      expect(await countPg('app_monitor_user', 'device_id = $1', [deviceAKey])).toBe(1)
    })

    itSystem(
      'visitor 去唯一后：同指纹两设备各记真实 visitorId；幽灵行收养 / 历史占位行保留 / NULL 指纹',
      async () => {
        const sharedVisitor = unique('b6-shared-visitor')
        const deviceKeys = [
          devId('b6-shared-device-a'),
          devId('b6-shared-device-b'),
          devId('b6-placeholder-device'),
          devId('b6-null-visitor-device'),
        ]

        for (const [index, deviceKey] of deviceKeys.entries()) {
          await deviceBasicRepo.create({
            deviceName: unique(`b6-shared-name-${index}`),
            deviceId: deviceKey,
            deviceInfo: {},
            ipHistory: [],
          })
        }

        // 历史幽灵行（device_id 空白 + 同 visitorId）：首台设备心跳收养它，不新增行
        const phantom = await monitorBasicRepo.create({
          visitorId: sharedVisitor,
          deviceId: null,
          auth: false,
        })
        await expect(
          monitorUserService.updateState(
            deviceKeys[0]!,
            { visitorId: sharedVisitor, auth: true, focus: true },
            pgDataSource.manager,
          ),
        ).resolves.toBe(true)
        const adopted: Array<{ id: string; device_id: string; visitor_id: string | null }> =
          await pgDataSource.query(
            'SELECT id, device_id, visitor_id FROM app_monitor_user WHERE device_id = $1',
            [deviceKeys[0]],
          )
        expect(adopted).toEqual([
          { id: phantom.id, device_id: deviceKeys[0], visitor_id: sharedVisitor },
        ])
        expect(await countPg('app_monitor_user', 'visitor_id = $1', [sharedVisitor])).toBe(1)

        // 第二台真实设备同指纹：正常新建一行真实 visitorId（不再走占位值、不撞唯一键）
        await expect(
          monitorUserService.updateState(
            deviceKeys[1]!,
            { visitorId: sharedVisitor, auth: true, focus: true },
            pgDataSource.manager,
          ),
        ).resolves.toBe(true)
        const sharedRows: Array<{ device_id: string; visitor_id: string | null }> =
          await pgDataSource.query(
            'SELECT device_id, visitor_id FROM app_monitor_user WHERE visitor_id = $1 ORDER BY device_id',
            [sharedVisitor],
          )
        expect(sharedRows).toHaveLength(2)
        expect(sharedRows.map((row) => row.device_id)).toEqual(
          expect.arrayContaining([deviceKeys[0], deviceKeys[1]]),
        )
        expect(sharedRows.every((row) => row.visitor_id === sharedVisitor)).toBe(true)

        // round3 历史 `unbound-device:` 行：同设备后续心跳保留占位值（不回填、不 40099）
        const placeholder = `unbound-device:${deviceKeys[2]}`
        await monitorBasicRepo.create({
          visitorId: placeholder,
          deviceId: deviceKeys[2],
          auth: false,
        })
        await expect(
          monitorUserService.updateState(
            deviceKeys[2]!,
            { visitorId: sharedVisitor, focus: true },
            pgDataSource.manager,
          ),
        ).resolves.toBe(true)
        const placeholderRows: Array<{ visitor_id: string | null; focus: boolean }> =
          await pgDataSource.query(
            'SELECT visitor_id, focus FROM app_monitor_user WHERE device_id = $1',
            [deviceKeys[2]],
          )
        expect(placeholderRows).toEqual([{ visitor_id: placeholder, focus: true }])

        // visitorId 缺失（仅服务层兜底；HTTP DTO 仍必填）：新行 visitor_id 落 NULL，不构造假指纹
        await expect(
          monitorUserService.updateState(
            deviceKeys[3]!,
            { auth: false, focus: true },
            pgDataSource.manager,
          ),
        ).resolves.toBe(true)
        const nullRows: Array<{
          visitor_id: string | null
          auth: boolean
          focus: boolean
        }> = await pgDataSource.query(
          'SELECT visitor_id, auth, focus FROM app_monitor_user WHERE device_id = $1',
          [deviceKeys[3]],
        )
        expect(nullRows).toEqual([{ visitor_id: null, auth: false, focus: true }])

        await pgDataSource.query('DELETE FROM app_monitor_user WHERE device_id = ANY($1)', [
          deviceKeys,
        ])
      },
    )

    itSystem('findActiveByDeviceId / findFirstByDeviceId：left 过滤差异', async () => {
      const deviceKey = devId('b6-left-device')
      await deviceBasicRepo.create({
        deviceName: unique('b6-left-name'),
        deviceId: deviceKey,
        deviceInfo: {},
        ipHistory: [],
      })

      await monitorBasicRepo.create({
        visitorId: unique('b6-visitor-left'),
        deviceId: deviceKey,
        left: true,
      })
      await monitorBasicRepo.create({
        visitorId: unique('b6-visitor-active'),
        deviceId: deviceKey,
        left: false,
      })

      const active = await monitorRepoService.findActiveByDeviceId(deviceKey)
      expect(active!.left).toBe(false)

      // justOne 语义：不筛 left，任取一行
      const first = await monitorRepoService.findFirstByDeviceId(deviceKey)
      expect(first).not.toBeNull()
    })

    itSystem(
      'findActiveUserByDeviceId：user 松引用查 sys_user 同源表（ETL 前空数据窗口）',
      async () => {
        const deviceKey = devId('b6-pop-device')
        await deviceBasicRepo.create({
          deviceName: unique('b6-pop-name'),
          deviceId: deviceKey,
          deviceInfo: {},
          ipHistory: [],
        })

        const withUser = await monitorBasicRepo.create({
          visitorId: unique('b6-visitor-user'),
          deviceId: deviceKey,
          userId: pgUserId,
          auth: true,
        })
        const withoutUser = await monitorBasicRepo.create({
          visitorId: unique('b6-visitor-anon'),
          deviceId: deviceKey,
          left: true,
        })

        expect(await monitorRepoService.findActiveUserByDeviceId(deviceKey)).toMatchObject({
          id: pgUserId,
          userName: unique('b6-user'),
        })

        // 未知设备 → 无 active monitor → null
        expect(await monitorRepoService.findActiveUserByDeviceId(unique('b6-nobody'))).toBeNull()

        await monitorBasicRepo.deleteRealById(withoutUser.id)
        await monitorBasicRepo.deleteRealById(withUser.id)
      },
    )
  })

  describe('forceQuit 链路', () => {
    itSystem('monitor 不存在 → false（PG 侧短路）', async () => {
      const result = await monitorUserService.forceQuitByMonitorId(
        randomUUID(),
        pgDataSource.manager,
        pgUserId,
      )
      expect(result).toBe(false)
    })

    itSystem(
      'forceQuitByMonitorId：PG 读行 + doSignout，refresh revoke 写腿同为 PG（B7b 归一）',
      async () => {
        const deviceKey = devId('b6-fq-device')
        await deviceBasicRepo.create({
          deviceName: unique('b6-fq-name'),
          deviceId: deviceKey,
          deviceInfo: {},
          ipHistory: [],
        })

        const jti = unique('b6-fq-jti')
        // refresh 行已迁 PG（B7b）：双 FK —— user_id → sys_user、device_id → sys_device(device_id)
        await pgDataSource.query(
          'INSERT INTO auth_refresh_token (jti, user_id, device_id, encrypted_token, expired_at) VALUES ($1, $2, $3, $4, $5)',
          [jti, pgUserId, deviceKey, 'enc', new Date(Date.now() + 3600_000).toISOString()],
        )

        const monitor = await monitorBasicRepo.create({
          visitorId: unique('b6-fq-visitor'),
          deviceId: deviceKey,
          userId: pgUserId,
          auth: true,
          // left=true → isOnline=false → forceQuit 只走 revoke 腿、不发 socket
          left: true,
        })

        // actor === target（自踢）保留，数据权限校验直接放行
        const result = await monitorUserService.forceQuitByMonitorId(
          monitor.id,
          pgDataSource.manager,
          pgUserId,
        )

        expect(result).toBe(true)

        // B7b 归一：revoke 落 PG 同一行（原 B6~B7 跨引擎窗口的「不落 Mongo」现状断言随之退役）
        const rows: Array<{ revoked: boolean }> = await pgDataSource.query(
          'SELECT revoked FROM auth_refresh_token WHERE jti = $1',
          [jti],
        )
        expect(rows[0]?.revoked).toBe(true)

        await monitorBasicRepo.deleteRealById(monitor.id)
      },
    )

    itSystem('user_device.forceQuitUserDevice：无 monitor 行 → DataNotFound', async () => {
      await expect(
        userDeviceService.forceQuitUserDevice(
          pgUserId,
          unique('b6-fq-nobody'),
          pgDataSource.manager,
        ),
      ).rejects.toThrow()
    })
  })

  describe('monitor 列表：JOIN 版 $lookup', () => {
    itSystem('device / user 形态 + populate 字段过滤（os/ip/userName）', async () => {
      const deviceKey = devId('b6-list-device')
      await deviceBasicRepo.create({
        deviceName: unique('b6-list-name'),
        deviceId: deviceKey,
        deviceInfo: { os: 'windows', browser: 'chrome', type: 'desktop' },
        ip: '9.9.9.9',
        locationInfo: { country: 'China' },
        ipHistory: [],
      })

      const authedVisitor = unique('b6-list-visitor-auth')
      await monitorBasicRepo.create({
        visitorId: authedVisitor,
        deviceId: deviceKey,
        userId: pgUserId,
        auth: true,
        currentRouter: '/about',
      })

      // os 命中：authedVisitor 行带上 device / user
      const res = await monitorUserService.list({
        filters: [{ field: 'os', op: 'like', value: 'win' }],
        page: { page: 1, pageSize: 10 },
      } as never)

      const row = res.data.find((i) => i.visitorId === authedVisitor)
      expect(row).toBeDefined()
      expect(row!.device).toMatchObject({
        deviceInfo: { os: 'windows', browser: 'chrome', type: 'desktop' },
        ip: '9.9.9.9',
        locationInfo: { country: 'China' },
      })
      expect(row!.user).toMatchObject({ id: pgUserId, userName: unique('b6-user') })

      // userName 过滤（$lookup user 上的 $regex → JOIN ILIKE）
      const byUser = await monitorUserService.list({
        filters: [{ field: 'userName', op: 'like', value: unique('b6-user') }],
        page: { page: 1, pageSize: 10 },
      } as never)
      expect(byUser.total).toBe(1)
      expect(byUser.data[0]?.visitorId).toBe(authedVisitor)

      // 未命中过滤
      const miss = await monitorUserService.list({
        filters: [{ field: 'userName', op: 'like', value: 'atlantis' }],
        page: { page: 1, pageSize: 10 },
      } as never)
      expect(miss.total).toBe(0)
    })
  })
})

/**
 * R2 批次 B3：设备反查 / history / by-id 写的数据权限边界（真实 PG + 真实 DataScopeService）。
 * 判据：当前在线用户越界 → 40105；history 只返回 scope 内用户；空闲设备的 by-id 写要求管理型（非只读）操作者。
 * 用独立 fixture（部门 + DEPT 角色）驱动，不依赖 HTTP 角色门（那是 device.api-spec 的面）。
 */
describe('device 数据权限边界（isUserInScope）', () => {
  let app2: INestApplication
  let pg2: DataSource
  let deviceService2: SysDeviceService
  let deviceBasicRepo2: SysDeviceBasicRepository
  let monitorBasicRepo2: AppMonitorUserBasicRepository
  let als2: ALSRequestService

  const prefix = `dev-scope-${randomUUID().slice(0, 8)}`
  const unique = (label: string) => `${prefix}-${label}`
  const itSystem = (name: string, fn: () => Promise<void>) =>
    it(name, async () => als2.runAsSystem(fn))

  let deptA = ''
  let deptB = ''
  let actorRecordA = ''
  let actorReadOnly = ''
  let actorRoot = ''
  let targetDeptA = ''
  let targetDeptB = ''
  const createdDeviceIds: string[] = []

  async function insertUser(label: string, deptId: string | null): Promise<string> {
    const rows: Array<{ id: string }> = await pg2.query(
      'INSERT INTO sys_user (user_name, dept_id) VALUES ($1, $2) RETURNING id',
      [label, deptId],
    )
    return rows[0]!.id
  }

  async function insertRole(
    roleName: string,
    dataScope: number,
    status = true,
    isReadOnly = false,
  ): Promise<string> {
    const rows: Array<{ id: string }> = await pg2.query(
      `INSERT INTO sys_role (role_name, description, data_scope, status, is_read_only)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [roleName, `it device scope ${roleName}`, dataScope, status, isReadOnly],
    )
    return rows[0]!.id
  }

  async function bindRole(userId: string, roleId: string) {
    await pg2.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      userId,
      roleId,
    ])
    await pg2.query('UPDATE sys_user SET role_mode = $2, current_role_id = $3 WHERE id = $1', [
      userId,
      'switchable',
      roleId,
    ])
  }

  async function createDeviceWithActiveUser(label: string, userId: string | null) {
    const deviceId = devId(`${prefix}-${label}`)
    createdDeviceIds.push(deviceId)
    const device = await deviceBasicRepo2.create({
      deviceName: unique(label),
      deviceId,
      deviceInfo: {},
      ipHistory: [],
    })
    if (userId !== null) {
      await monitorBasicRepo2.create({
        visitorId: unique(`${label}-visitor`),
        deviceId,
        userId,
        auth: true,
        left: false,
      })
    }
    return device
  }

  beforeAll(async () => {
    app2 = await createIntegrationApp()
    pg2 = getWalnutPgAdminDataSource(app2)
    deviceService2 = app2.get(SysDeviceService)
    deviceBasicRepo2 = app2.get(SysDeviceBasicRepository)
    monitorBasicRepo2 = app2.get(AppMonitorUserBasicRepository)
    als2 = app2.get(ALSRequestService)

    const deptRows: Array<{ id: string }> = await pg2.query(
      'INSERT INTO sys_dept (dept_code, dept_name) VALUES ($1, $2), ($3, $4) RETURNING id',
      [`${prefix}-a`, `dev-scope A ${prefix}`, `${prefix}-b`, `dev-scope B ${prefix}`],
    )
    // deptA/deptB 是 const，这里用返回行断言顺序后写回 fixtures
    const [deptRowA, deptRowB] = deptRows
    if (!deptRowA || !deptRowB) throw new Error('sys_dept 应插入两行')
    deptA = deptRowA.id
    deptB = deptRowB.id

    actorRecordA = await insertUser(`${prefix}-actor`, deptA)
    targetDeptA = await insertUser(`${prefix}-target-a`, deptA)
    targetDeptB = await insertUser(`${prefix}-target-b`, deptB)

    const roleDept = await insertRole(`${prefix}-dept-role`, 3)
    await bindRole(actorRecordA, roleDept)

    // 只读角色 actor：空闲设备 by-id 写的拒绝面（管理型操作者 = 有效角色非只读；按属性不按角色名）
    actorReadOnly = await insertUser(`${prefix}-readonly`, deptA)
    const roleReadOnly = await insertRole(`${prefix}-readonly-role`, 3, true, true)
    await bindRole(actorReadOnly, roleReadOnly)

    // 空闲设备的高角色腿：复用 seed root 角色（不新建，避免唯一约束）
    actorRoot = await insertUser(`${prefix}-root`, null)
    const rootRoleRows: Array<{ id: string }> = await pg2.query(
      'SELECT id FROM sys_role WHERE role_name = $1 LIMIT 1',
      [Role.ROOT],
    )
    const rootRoleId = rootRoleRows[0]?.id
    if (rootRoleId === undefined) throw new Error('seed root role missing')
    await bindRole(actorRoot, rootRoleId)
  })

  afterAll(async () => {
    if (pg2 !== undefined) {
      const userIds = [actorRecordA, actorReadOnly, actorRoot, targetDeptA, targetDeptB].filter(
        (id) => id !== '',
      )
      await pg2.query('DELETE FROM app_monitor_user WHERE visitor_id LIKE $1', [`${prefix}%`])
      await pg2.query('DELETE FROM sys_user_device WHERE user_id = ANY($1::uuid[])', [userIds])
      await pg2.query('DELETE FROM sys_user_role WHERE user_id = ANY($1::uuid[])', [userIds])
      await pg2.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
      await pg2.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        createdDeviceIds,
      ])
      await pg2.query('DELETE FROM sys_role WHERE role_name LIKE $1', [`${prefix}%`])
      await pg2.query('DELETE FROM sys_dept WHERE dept_code LIKE $1', [`${prefix}%`])
    }
    await app2?.close()
  })

  itSystem('反查：在线用户在部门天窗外 → 40105', async () => {
    const device = await createDeviceWithActiveUser('current-b', targetDeptB)

    await expect(deviceService2.getCurrentActiveUser(device.id, actorRecordA)).rejects.toThrow(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  itSystem('反查：在线用户在本部门 → 返回用户', async () => {
    const device = await createDeviceWithActiveUser('current-a', targetDeptA)

    await expect(
      deviceService2.getCurrentActiveUser(device.id, actorRecordA),
    ).resolves.toMatchObject({ id: targetDeptA })
  })

  itSystem('history：只返回 scope 内用户（天窗外被过滤）', async () => {
    const device = await createDeviceWithActiveUser('history', targetDeptA)
    // sys_user_device 是绑定历史（monitor 行不建绑定）：本部门 + 跨部门各一条
    await pg2.query('INSERT INTO sys_user_device (user_id, device_id) VALUES ($1, $2)', [
      targetDeptA,
      device.deviceId,
    ])
    await pg2.query('INSERT INTO sys_user_device (user_id, device_id) VALUES ($1, $2)', [
      targetDeptB,
      device.deviceId,
    ])

    const users = await deviceService2.getHistoryUsersByDeviceId(device.id, actorRecordA)

    expect(users.map((user) => user.id)).toEqual([targetDeptA])
  })

  itSystem('by-id 写：在线用户越界 → 40105；空闲设备仅管理型（非只读）操作者可操作', async () => {
    const busy = await createDeviceWithActiveUser('busy', targetDeptB)
    await expect(deviceService2.lock(busy.id, actorRecordA, pg2.manager)).rejects.toThrow(
      WalnutAdminExceptionNoAccessPermission,
    )

    // 空闲设备不再无条件放行 —— 只读角色 actor 40105；管理型（非只读）角色与 root 可操作
    const idle = await createDeviceWithActiveUser('idle', null)
    await expect(deviceService2.lock(idle.id, actorReadOnly, pg2.manager)).rejects.toThrow(
      WalnutAdminExceptionNoAccessPermission,
    )
    await expect(deviceService2.lock(idle.id, actorRecordA, pg2.manager)).resolves.toBe(true)
    await expect(deviceService2.lock(idle.id, actorRoot, pg2.manager)).resolves.toBe(true)

    const idleRow: Array<{ locked: boolean }> = await pg2.query(
      'SELECT locked FROM sys_device WHERE id = $1',
      [idle.id],
    )
    expect(idleRow[0]?.locked).toBe(true)
  })
})
