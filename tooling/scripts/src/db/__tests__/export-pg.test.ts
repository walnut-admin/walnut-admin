import type { Client } from 'pg'
import { describe, expect, it } from 'vitest'
import { parseCollectionFile } from '../ejson.ts'
import { exportPgCollection } from '../export-pg.ts'
import { reshapeCollection } from '../seed-reshape.ts'

/**
 * `db:export:pg` ↔ `db:seed:reshape` 的往返：**realm / dept_id 不能静默丢**。
 *
 * 这条映射的失效方式是静默的：导出器不写 `realm`，reshape 的 ROW_SPECS 也不会察觉，
 * 灌回空库后 app realm 的行塌回 admin（或 dept 归属变 NULL），没有任何报错。
 * 用例用假 pg 客户端（只回一次 query）跑真实 `exportPgCollection`，再走真实
 * `reshapeCollection`，覆盖两端映射。
 */

const TS = '2026-12-11T00:00:00.000Z'
const USER_ID = '404d0cbd-1328-58e5-a5a7-e9f5de7c0895'
const ROLE_ID = 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6'
const MENU_ID = '001b1262-ac50-5fbf-8bf0-cca2a87c8353'
const DEPT_ID = '0e5a2b4c-9d8e-4f3a-b2c1-6d5e4f3a2b1c'

function fakePg(rows: Record<string, unknown>[]): Client {
  return {
    query: async () => ({ rows }),
  } as unknown as Client
}

async function roundTrip(
  collection: string,
  rows: Record<string, unknown>[],
  junctionRows: Record<string, unknown>[] = [],
): Promise<Record<string, unknown>> {
  const { text } = await exportPgCollection(fakePg(rows), collection, { junctionRows }, false)
  const docs = parseCollectionFile(text)
  const reshaped = reshapeCollection(collection, docs)
  const [row] = reshaped.rows
  if (row === undefined) throw new Error(`${collection} 往返后没有行`)
  return row
}

function userRow(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: USER_ID,
    user_name: 'visitor', // seed policy 只保留演示账号
    nick_name: 'Shinji',
    age: 22,
    gender: 1,
    avatar: null,
    description: null,
    status: true,
    role_mode: 'switchable',
    current_role_id: ROLE_ID,
    mfa_setup: false,
    realm: 'app',
    dept_id: DEPT_ID,
    created_at: new Date(TS),
    updated_at: new Date(TS),
    ...extra,
  }
}

function roleRow(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ROLE_ID,
    role_name: 'app-role',
    description: null,
    sort_order: 1,
    status: true,
    data_scope: 1,
    realm: 'app',
    created_at: new Date(TS),
    updated_at: new Date(TS),
    ...extra,
  }
}

function menuRow(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: MENU_ID,
    pid: null,
    type: 'menu',
    path: '/app-home',
    name: 'AppHome',
    component: 'app/home/index',
    title: 'app.home',
    icon: null,
    sort_order: 1,
    ternal: 'none',
    url: null,
    is_show: true,
    cache: true,
    status: true,
    realm: 'app',
    affix: false,
    permission: null,
    menu_active_name: null,
    menu_active_same_tab: false,
    badge: null,
    active_icon: null,
    position: false,
    leave_tip: false,
    mask_url: false,
    hijack_refresh: false,
    watermark: null,
    transition: 'fade',
    cache_key_strategy: null,
    created_at: new Date(TS),
    updated_at: new Date(TS),
    ...extra,
  }
}

describe('export → reshape 保留 realm / dept_id', () => {
  it('sys_user：realm=app 与 dept_id 原样往返', async () => {
    const row = await roundTrip('sys_user', [userRow()], [{ user_id: USER_ID, role_id: ROLE_ID }])

    expect(row.realm).toBe('app')
    expect(row.dept_id).toBe(DEPT_ID)
  })

  it('sys_role：realm=app 原样往返', async () => {
    const row = await roundTrip('sys_role', [roleRow()])
    expect(row.realm).toBe('app')
  })

  it('sys_menu：realm=app 原样往返（admin 同名行的区分靠它）', async () => {
    const row = await roundTrip('sys_menu', [menuRow()])
    expect(row.realm).toBe('app')
  })

  it('reshape 直接吃带 realm/deptId 的导出文档也消费得掉（未消费键会抛）', () => {
    const { rows } = reshapeCollection('sys_user', [
      {
        _id: USER_ID,
        userName: 'visitor',
        nickName: null,
        age: null,
        gender: 9,
        avatar: null,
        description: null,
        status: true,
        roles: [],
        roleMode: 'switchable',
        currentRole: null,
        mfaSetup: false,
        deptId: DEPT_ID,
        realm: 'app',
        createdAt: new Date(TS),
        updatedAt: new Date(TS),
      },
    ])

    expect(rows[0]?.realm).toBe('app')
    expect(rows[0]?.dept_id).toBe(DEPT_ID)
  })
})
