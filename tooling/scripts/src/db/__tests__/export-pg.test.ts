import type { Client } from 'pg'
import { describe, expect, it } from 'vitest'
import { parseCollectionFile } from '../ejson.ts'
import { exportPgCollection } from '../export-pg.ts'
import { reshapeCollection } from '../seed-reshape.ts'

/**
 * `db:export:pg` ↔ `db:seed:reshape` 的往返：**dept_id / 角色 flags 不能静默丢**。
 *
 * 这条映射的失效方式是静默的：导出器不写 `deptId` 或角色属性，reshape 的 ROW_SPECS 也不会察觉，
 * 灌回空库后部门归属变 NULL / 角色失去 MFA 与保护属性，没有任何报错。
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
    is_super: false,
    is_read_only: false,
    require_mfa: true,
    is_protected: true,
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

describe('export → reshape 保留 dept_id 与角色属性', () => {
  it('sys_user：dept_id 原样往返', async () => {
    const row = await roundTrip('sys_user', [userRow()], [{ user_id: USER_ID, role_id: ROLE_ID }])

    expect(row.dept_id).toBe(DEPT_ID)
  })

  it('sys_role：is_super / is_read_only / require_mfa / is_protected 原样往返', async () => {
    const row = await roundTrip('sys_role', [roleRow()])
    expect(row).toMatchObject({
      is_super: false,
      is_read_only: false,
      require_mfa: true,
      is_protected: true,
    })
  })

  it('sys_menu：name / title / permission 原样往返', async () => {
    const row = await roundTrip('sys_menu', [menuRow()])
    expect(row).toMatchObject({ name: 'AppHome', title: 'app.home', permission: null })
  })

  it('reshape 直接吃带 deptId 的导出文档也消费得掉（未消费键会抛）', () => {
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
        createdAt: new Date(TS),
        updatedAt: new Date(TS),
      },
    ])

    expect(rows[0]?.dept_id).toBe(DEPT_ID)
  })

  it('未消费的旧字段键会抛（导出器与 ROW_SPECS 必须同步）', () => {
    expect(() =>
      reshapeCollection('sys_user', [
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
          unknownField: 'x',
          createdAt: new Date(TS),
          updatedAt: new Date(TS),
        },
      ]),
    ).toThrowError(/未消费的键：unknownField/)
  })
})
