import { describe, expect, it } from 'vitest'
import { AuthRefreshRepositoryService } from '../refresh.repo.service'

/**
 * `findActiveByDeviceIdAndUserId` 是登录链 duplicate-signin 的读腿，必须与
 * `findActiveByUserId` 同口径：「现役」= 未撤销且未过期。只筛 revoked=false 会把
 * 过期未 purge 行当成现役，用户重登被误判 40109。这里只断言语句装配（不连库）。
 */
function createHarness() {
  const calls: Array<{ where: Record<string, unknown> }> = []

  const repository = {
    findOne: async (options: { where: Record<string, unknown> }) => {
      calls.push(options)
      return null
    },
    find: async (options: { where: Record<string, unknown> }) => {
      calls.push(options)
      return []
    },
  }

  const dataSource = { manager: { getRepository: () => repository } }
  const service = new AuthRefreshRepositoryService(dataSource as never)

  return { service, calls }
}

function expiredAtFilter(options: { where: Record<string, unknown> }) {
  const filter = options.where.expiredAt as { type?: string; value?: unknown } | undefined

  return filter
}

describe('refresh repo：同设备现役行判定必须排除过期行', () => {
  it('findActiveByDeviceIdAndUserId 带 expiredAt > now 条件（与 findActiveByUserId 同口径）', async () => {
    const { service, calls } = createHarness()

    await service.findActiveByDeviceIdAndUserId('device-1', 'user-1')

    expect(calls).toHaveLength(1)
    expect(calls[0]?.where).toMatchObject({
      deviceId: 'device-1',
      userId: 'user-1',
      revoked: false,
    })

    const filter = expiredAtFilter(calls[0]!)
    expect(filter?.type).toBe('moreThan')
    expect(filter?.value).toBeInstanceOf(Date)
  })

  it('未过期现役行仍按 device/user/clientType 精确查找', async () => {
    const { service, calls } = createHarness()

    await service.findActiveByDeviceIdAndUserId(
      'device-1',
      'user-1',
      undefined,
      undefined,
      'miniapp',
    )

    expect(calls[0]?.where).toMatchObject({
      deviceId: 'device-1',
      userId: 'user-1',
      clientType: 'miniapp',
      revoked: false,
    })
    expect(expiredAtFilter(calls[0]!)?.type).toBe('moreThan')
  })

  it('findActiveByUserIdAndClientType 也排除过期行（max_sessions 不把过期行算现役）', async () => {
    const { service, calls } = createHarness()

    await service.findActiveByUserIdAndClientType('user-1', 'admin-web')

    expect(calls[0]?.where).toMatchObject({
      userId: 'user-1',
      clientType: 'admin-web',
      revoked: false,
    })
    expect(expiredAtFilter(calls[0]!)?.type).toBe('moreThan')
  })
})
