/**
 * 操作日志 `sys_log_operate`（约 100 行）。
 *
 * 对齐真实写入口径（apps/server/libs/crud/src/operate-log/operate-log.decorator.ts）：
 * - `title` 来自 `WalnutAdminConstDecoratorLogOperateTitle`；CRUD 的 `operation` 为 null；
 *   显式操作（device.lock / user.lock.reset / appSetting.refreshCache …）才有 operation；
 * - `url` 只记 request.path（`/w/v1/...`，不含 query）；`invoking_method = <Controller>.<handler>`；
 * - 全局 exception filter 把所有业务异常包成 HTTP 200 → `status_code` 恒 200，失败由 `success=false` +
 *   `response_data.code`（40000/40001/40002/40105/50000…）表达；
 * - `request_data`/`snapshot_before/after` 已脱敏：`finish`/`reauthToken` → `[MASKED]`，快照只留安全字段。
 *
 * 覆盖全部 11 个 operation 值、7 个真实 action_type（CREATE/UPDATE/DELETE/DELETE_MANY/CLEAR/REFRESH/AUTH）
 * 与 12 个 title；IMPORT/EXPORT/OTHER 当前无 controller 写入，不造假。
 */
import { DEMO_ROLE_MENU_GRANTS, PEOPLE, PRIMARY_DEVICE, resolveSeedMenuId } from '../catalog.ts'
import { createRng, sha256Hex, uuidV7At, type Rng } from '../prng.ts'
import { atLocal, iso } from '../time.ts'
import { runtimeFor, type DeviceRuntime } from './devices.ts'
import {
  deptIdFor,
  employeeIdFor,
  monitorIdFor,
  postIdFor,
  projectIdFor,
  roleIdFor,
  userIdFor,
} from './helpers.ts'
import { MONITOR_TARGETS } from './monitor.ts'

type Row = Record<string, unknown>

export type OperateAction =
  | 'OTHER'
  | 'CREATE'
  | 'UPDATE'
  | 'DELETE'
  | 'DELETE_MANY'
  | 'IMPORT'
  | 'EXPORT'
  | 'CLEAR'
  | 'REFRESH'
  | 'AUTH'

export type OperateOperation =
  | 'deleted.recover'
  | 'appMonitorUser.forceQuit'
  | 'user.updatePassword'
  | 'user.clearPassword'
  | 'device.lock'
  | 'device.unlock'
  | 'device.ban'
  | 'device.unban'
  | 'appSetting.refreshCache'
  | 'auth.opaque.changePassword'
  | 'user.lock.reset'

const COLUMNS = [
  'id',
  'title',
  'action_type',
  'operation',
  'method',
  'url',
  'http_version',
  'location',
  'os',
  'browser',
  'status_code',
  'request_data',
  'response_data',
  'raw_request_data',
  'raw_response_data',
  'corresponding_ms',
  'user_id',
  'user_name',
  'device_id',
  'ip',
  'invoking_method',
  'success',
  'snapshot_before',
  'snapshot_after',
  'operated_at',
] as const

interface OpInput {
  at: Date
  actorKey: string
  title: string
  actionType: OperateAction
  operation?: OperateOperation | null
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  url: string
  invokingMethod: string
  requestData?: Record<string, unknown>
  /** 自定义 response_data（默认按成功/失败自动拼）。 */
  responseData?: Record<string, unknown>
  responseCode?: string
  responseMsg?: string
  /** 成功响应的 data；缺省 true。 */
  responseValue?: unknown
  success?: boolean
  snapshotBefore?: Record<string, unknown> | null
  snapshotAfter?: Record<string, unknown> | null
  durationMs?: number
}

interface OpDraft {
  at: Date
  row: Omit<Row, 'id'>
}

export interface OperateBuildResult {
  tables: { sys_log_operate: Row[] }
  columns: Record<string, readonly string[]>
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 复用人的最新快照（安全字段；不含凭据） */
function userSnap(personKey: string, patch: Record<string, unknown> = {}): Record<string, unknown> {
  const person = PEOPLE.find((p) => p.key === personKey)
  if (person === undefined) throw new Error(`未知人员：${personKey}`)
  return {
    id: userIdFor(personKey),
    userName: person.userName,
    nickName: person.name,
    status: person.status,
    deptId: person.dept === null ? null : deptIdFor(person.dept),
    ...patch,
  }
}

export function buildOperateLogs(
  anchor: Date,
  seed: string,
  runtime: ReadonlyMap<string, DeviceRuntime>,
): OperateBuildResult {
  const drafts: OpDraft[] = []

  const op = (daysAgo: number, time: string, input: Omit<OpInput, 'at'>): void => {
    const at = atLocal(anchor, daysAgo, time)
    addOp(at, input)
  }

  const addOp = (at: Date, input: Omit<OpInput, 'at'>): void => {
    const actor = PEOPLE.find((p) => p.key === input.actorKey)
    if (actor === undefined) throw new Error(`operate: 未知操作者 ${input.actorKey}`)
    const deviceKey = PRIMARY_DEVICE[input.actorKey]
    if (deviceKey === undefined) throw new Error(`operate: 操作者 ${input.actorKey} 没有主设备`)
    const device = runtimeFor(runtime, deviceKey)
    const success = input.success ?? true
    const requestId = `req_${sha256Hex(`operate:${input.title}:${input.url}:${iso(at)}:${input.actorKey}`).slice(0, 16)}`
    const requestData = input.requestData ?? {}
    let responseData: Record<string, unknown>
    if (input.responseData !== undefined) {
      responseData = { ...input.responseData, requestId }
    } else if (success) {
      responseData = {
        code: 20000,
        msg: '成功',
        data: input.responseValue === undefined ? true : input.responseValue,
        requestId,
      }
    } else {
      if (input.responseCode === undefined || input.responseMsg === undefined) {
        throw new Error(
          `operate: 失败日志必须给 responseCode / responseMsg（${input.title} ${input.url}）`,
        )
      }
      responseData = {
        code: Number(input.responseCode),
        msg: input.responseMsg,
        data: null,
        requestId,
      }
    }
    if (success && responseData.code !== 20000) {
      throw new Error(`operate: success=true 但 response_data.code=${String(responseData.code)}`)
    }
    if (!success && responseData.code === 20000) {
      throw new Error('operate: success=false 但 response_data.code=20000')
    }
    if (JSON.stringify(input.requestData ?? {}).includes('password-should-not-leak')) {
      throw new Error('operate: 明文口令泄漏')
    }
    const durationMs =
      input.durationMs ??
      24 +
        (Number.parseInt(sha256Hex(`${input.title}:${input.url}:${iso(at)}`).slice(0, 4), 16) % 160)
    drafts.push({
      at,
      row: {
        title: input.title,
        action_type: input.actionType,
        operation: input.operation ?? null,
        method: input.method,
        url: input.url,
        http_version: '1.1',
        location: device.location,
        os: device.os,
        browser: device.browser,
        status_code: 200,
        request_data: requestData,
        response_data: responseData,
        raw_request_data: null,
        raw_response_data: null,
        corresponding_ms: durationMs,
        user_id: userIdFor(actor.key),
        user_name: actor.userName,
        device_id: device.deviceId,
        ip: device.ip,
        invoking_method: input.invokingMethod,
        success,
        snapshot_before: input.snapshotBefore ?? null,
        snapshot_after: input.snapshotAfter ?? null,
        operated_at: iso(at),
      },
    })
  }

  // =========================================================================
  // A. 组织/RBAC 搭建与近期生命周期事件（相对锚点，随 --as-of 平移）
  // =========================================================================
  const auditorMenus = (DEMO_ROLE_MENU_GRANTS.auditor ?? []).map((g) => resolveSeedMenuId(g))
  const auditorDepts = [deptIdFor('FUNC-AUDIT'), deptIdFor('HQ'), deptIdFor('FUNC-HR')]
  const deptLeaderUpdateBefore = {
    id: deptIdFor('OPS-CONTENT'),
    deptCode: 'DEMO-OPS-CONTENT',
    deptName: '内容运营部',
    leader: '谢云舟',
    sortOrder: 32,
    status: 'enabled',
  }
  const deptLeaderUpdateAfter = { ...deptLeaderUpdateBefore, leader: '方以安' }

  // A1. 建 3 个演示角色（11-17）
  for (const [index, roleKey] of ['ops-engineer', 'auditor', 'hr-specialist'].entries()) {
    const roleName = roleKey
    const descriptions: Record<string, string> = {
      'ops-engineer': '运营值守：查看登录/操作日志与在线会话，可强制下线（演示角色）',
      auditor: '合规审计：只读查看日志、在线会话与用户目录，数据范围=指定部门（演示角色）',
      'hr-specialist':
        '人事专员：维护部门/岗位/职工档案与用户目录（演示角色，数据范围=本部门及下级）',
    }
    const dataScope = roleKey === 'auditor' ? 5 : roleKey === 'hr-specialist' ? 4 : 1
    const order = 21 + index
    op(31, `10:${pad2(5 + index * 7)}:0${index + 2}`, {
      actorKey: 'gu.chengan',
      title: '角色',
      actionType: 'CREATE',
      method: 'POST',
      url: '/w/v1/system/role',
      invokingMethod: 'SysRoleController.create',
      requestData: {
        roleName,
        realm: 'admin',
        description: descriptions[roleKey],
        order,
        status: true,
        dataScope,
        menus: (DEMO_ROLE_MENU_GRANTS[roleKey] ?? []).map((g) => resolveSeedMenuId(g)),
        deptIds: [],
      },
      responseValue: { id: roleIdFor(roleKey), roleName },
      snapshotAfter: {
        id: roleIdFor(roleKey),
        roleName,
        description: descriptions[roleKey],
        dataScope,
        status: true,
      },
      durationMs: 48 + index * 11,
    })
  }

  // A2. 建岗位「设计师」（11-18）
  op(30, '09:40:12', {
    actorKey: 'jiang.ruoxi',
    title: '岗位',
    actionType: 'CREATE',
    method: 'POST',
    url: '/w/v1/system/post',
    invokingMethod: 'SysPostController.create',
    requestData: {
      postCode: 'DEMO-POST-DESIGNER',
      postName: '设计师',
      sortOrder: 80,
      status: 'enabled',
      remark: '演示岗位 · 体验设计',
    },
    responseValue: { id: postIdFor('designer') },
    snapshotAfter: {
      id: postIdFor('designer'),
      postCode: 'DEMO-POST-DESIGNER',
      postName: '设计师',
      sortOrder: 80,
      status: 'enabled',
    },
    durationMs: 39,
  })

  // A3. 新员工方以安：建用户 → 建职工（11-24）
  op(24, '09:31:08', {
    actorKey: 'gu.chengan',
    title: '用户',
    actionType: 'CREATE',
    method: 'POST',
    url: '/w/v1/system/user',
    invokingMethod: 'SysUserController.create',
    requestData: {
      userName: 'demo.fang.yian',
      nickName: '方以安',
      gender: 1,
      age: 24,
      deptId: deptIdFor('OPS-CONTENT'),
      roles: [roleIdFor('visitor')],
      status: true,
      roleMode: 'switchable',
    },
    responseValue: { id: userIdFor('fang.yian'), userName: 'demo.fang.yian' },
    snapshotAfter: userSnap('fang.yian'),
    durationMs: 67,
  })
  op(24, '09:37:15', {
    actorKey: 'jiang.ruoxi',
    title: '职工',
    actionType: 'CREATE',
    method: 'POST',
    url: '/w/v1/system/employee',
    invokingMethod: 'SysEmployeeController.create',
    requestData: {
      employeeNo: 'DEMO-EMP-0019',
      employeeName: '方以安',
      deptId: deptIdFor('OPS-CONTENT'),
      postId: postIdFor('specialist'),
      userId: userIdFor('fang.yian'),
      entryDate: iso(atLocal(anchor, 24, '00:00')),
      status: 'probation',
    },
    responseValue: { id: employeeIdFor('fang.yian') },
    snapshotAfter: {
      id: employeeIdFor('fang.yian'),
      employeeNo: 'DEMO-EMP-0019',
      employeeName: '方以安',
      deptId: deptIdFor('OPS-CONTENT'),
      postId: postIdFor('specialist'),
      userId: userIdFor('fang.yian'),
      status: 'probation',
    },
    durationMs: 52,
  })

  // A4. 唐可欣晋升：工程师 → 高级工程师（11-30）
  op(18, '10:30:20', {
    actorKey: 'jiang.ruoxi',
    title: '职工',
    actionType: 'UPDATE',
    method: 'PUT',
    url: `/w/v1/system/employee/${employeeIdFor('tang.kexin')}`,
    invokingMethod: 'SysEmployeeController.update',
    requestData: { postId: postIdFor('senior-engineer'), status: 'active' },
    snapshotBefore: {
      id: employeeIdFor('tang.kexin'),
      employeeNo: 'DEMO-EMP-0009',
      employeeName: '唐可欣',
      deptId: deptIdFor('TECH-QA'),
      postId: postIdFor('engineer'),
      status: 'active',
    },
    snapshotAfter: {
      id: employeeIdFor('tang.kexin'),
      employeeNo: 'DEMO-EMP-0009',
      employeeName: '唐可欣',
      deptId: deptIdFor('TECH-QA'),
      postId: postIdFor('senior-engineer'),
      status: 'active',
    },
    durationMs: 46,
  })

  // A5. 审计角色改为 CUSTOM(2) + 指定部门清单 + 菜单补全（12-11）
  op(7, '14:10:05', {
    actorKey: 'gu.chengan',
    title: '角色',
    actionType: 'UPDATE',
    method: 'PUT',
    url: `/w/v1/system/role/${roleIdFor('auditor')}`,
    invokingMethod: 'SysRoleController.update',
    requestData: {
      roleName: 'auditor',
      description: '合规审计：只读查看日志、在线会话与用户目录，数据范围=指定部门（演示角色）',
      order: 22,
      status: true,
      dataScope: 2,
      menus: auditorMenus,
      deptIds: auditorDepts,
    },
    snapshotBefore: { id: roleIdFor('auditor'), roleName: 'auditor', dataScope: 5, deptIds: [] },
    snapshotAfter: {
      id: roleIdFor('auditor'),
      roleName: 'auditor',
      dataScope: 2,
      deptIds: auditorDepts,
    },
    durationMs: 71,
  })

  // A6. 温书言离职：停用用户 → 清口令（12-16 上午）
  op(2, '09:29:10', {
    actorKey: 'gu.chengan',
    title: '用户',
    actionType: 'UPDATE',
    method: 'PUT',
    url: `/w/v1/system/user/${userIdFor('wen.shuyan')}`,
    invokingMethod: 'SysUserController.update',
    requestData: { status: false },
    snapshotBefore: userSnap('wen.shuyan', { status: true }),
    snapshotAfter: userSnap('wen.shuyan', { status: false }),
    durationMs: 57,
  })
  op(2, '09:34:12', {
    actorKey: 'gu.chengan',
    title: 'OPAQUE 认证',
    actionType: 'AUTH',
    operation: 'user.clearPassword',
    method: 'POST',
    url: '/w/v1/auth/opaque/admin/password/clear',
    invokingMethod: 'AuthOpaqueAdminController.clearPasswordFinish',
    requestData: { id: userIdFor('wen.shuyan'), reason: '员工离职，回收口令凭据' },
    durationMs: 48,
  })

  // A7. 陈昊设备遗失：锁定（12-16 18:40）→ 重复锁定被拒（18:48）
  const chenDeviceId = runtimeFor(runtime, 'chen-thinkpad').rowId
  const chenDeviceRow = runtimeFor(runtime, 'chen-thinkpad')
  op(2, '18:40:08', {
    actorKey: 'gu.chengan',
    title: '设备',
    actionType: 'UPDATE',
    operation: 'device.lock',
    method: 'PATCH',
    url: `/w/v1/system/device/${chenDeviceId}/lock`,
    invokingMethod: 'SysDeviceController.lock',
    requestData: {},
    snapshotBefore: {
      id: chenDeviceId,
      deviceName: chenDeviceRow.name,
      locked: false,
      banned: false,
      riskScore: 58,
    },
    snapshotAfter: {
      id: chenDeviceId,
      deviceName: chenDeviceRow.name,
      locked: true,
      banned: false,
    },
    durationMs: 36,
  })
  op(2, '18:48:40', {
    actorKey: 'gu.chengan',
    title: '设备',
    actionType: 'UPDATE',
    operation: 'device.lock',
    method: 'PATCH',
    url: `/w/v1/system/device/${chenDeviceId}/lock`,
    invokingMethod: 'SysDeviceController.lock',
    requestData: {},
    success: false,
    responseCode: '40001',
    responseMsg: '数据已存在',
    durationMs: 22,
  })

  // A8. 12-17 凌晨苏婉清异地登录后：锁设备 → 本人改密 → 管理员解锁
  const suDeviceId = runtimeFor(runtime, 'su-mac').rowId
  op(1, '02:25:10', {
    actorKey: 'gu.chengan',
    title: '设备',
    actionType: 'UPDATE',
    operation: 'device.lock',
    method: 'PATCH',
    url: `/w/v1/system/device/${suDeviceId}/lock`,
    invokingMethod: 'SysDeviceController.lock',
    requestData: {},
    snapshotBefore: {
      id: suDeviceId,
      deviceName: runtimeFor(runtime, 'su-mac').name,
      locked: false,
      riskScore: 26,
    },
    snapshotAfter: { id: suDeviceId, deviceName: runtimeFor(runtime, 'su-mac').name, locked: true },
    durationMs: 33,
  })
  op(1, '09:22:08', {
    actorKey: 'su.wanqing',
    title: 'OPAQUE 认证',
    actionType: 'AUTH',
    operation: 'auth.opaque.changePassword',
    method: 'POST',
    url: '/w/v1/auth/opaque/user/change-password/finish',
    invokingMethod: 'AuthOpaqueUserController.changePasswordFinish',
    requestData: { finish: '[MASKED]', reauthToken: '[MASKED]' },
    durationMs: 96,
  })
  op(1, '09:40:11', {
    actorKey: 'gu.chengan',
    title: '用户',
    actionType: 'UPDATE',
    operation: 'device.unlock',
    method: 'PATCH',
    url: `/w/v1/system/device/${suDeviceId}/unlock`,
    invokingMethod: 'SysDeviceController.unlock',
    requestData: {},
    snapshotBefore: {
      id: suDeviceId,
      deviceName: runtimeFor(runtime, 'su-mac').name,
      locked: true,
      riskScore: 26,
    },
    snapshotAfter: {
      id: suDeviceId,
      deviceName: runtimeFor(runtime, 'su-mac').name,
      locked: false,
    },
    durationMs: 31,
  })

  // A9. 新设备风控：方以安设备 12-09 被误封 → 当天核实后解封（覆盖 device.unban）
  const fangDeviceId = runtimeFor(runtime, 'fang-xiaoxin').rowId
  op(9, '10:20:30', {
    actorKey: 'gu.chengan',
    title: '用户',
    actionType: 'UPDATE',
    operation: 'device.ban',
    method: 'PATCH',
    url: `/w/v1/system/device/${fangDeviceId}/ban`,
    invokingMethod: 'SysDeviceController.ban',
    requestData: {},
    snapshotBefore: {
      id: fangDeviceId,
      deviceName: runtimeFor(runtime, 'fang-xiaoxin').name,
      banned: false,
      riskScore: 16,
    },
    snapshotAfter: {
      id: fangDeviceId,
      deviceName: runtimeFor(runtime, 'fang-xiaoxin').name,
      banned: true,
    },
    durationMs: 29,
  })
  op(9, '16:30:40', {
    actorKey: 'gu.chengan',
    title: '用户',
    actionType: 'UPDATE',
    operation: 'device.unban',
    method: 'PATCH',
    url: `/w/v1/system/device/${fangDeviceId}/unban`,
    invokingMethod: 'SysDeviceController.unban',
    requestData: {},
    snapshotBefore: {
      id: fangDeviceId,
      deviceName: runtimeFor(runtime, 'fang-xiaoxin').name,
      banned: true,
    },
    snapshotAfter: {
      id: fangDeviceId,
      deviceName: runtimeFor(runtime, 'fang-xiaoxin').name,
      banned: false,
    },
    durationMs: 34,
  })

  // A10. 内容运营部负责人变更（12-17 15:10）
  op(1, '15:10:20', {
    actorKey: 'jiang.ruoxi',
    title: '部门',
    actionType: 'UPDATE',
    method: 'PUT',
    url: `/w/v1/system/dept/${deptIdFor('OPS-CONTENT')}`,
    invokingMethod: 'SysDeptController.update',
    requestData: {
      deptName: '内容运营部',
      leader: '方以安',
      phone: '8320',
      sortOrder: 32,
      status: 'enabled',
    },
    snapshotBefore: deptLeaderUpdateBefore,
    snapshotAfter: deptLeaderUpdateAfter,
    durationMs: 43,
  })

  // A11. 12-18 凌晨撞库处置：强制下线（02:22）→ 封禁来源设备（02:25）
  op(0, '02:22:15', {
    actorKey: 'he.siyuan',
    title: '用户监控',
    actionType: 'DELETE',
    operation: 'appMonitorUser.forceQuit',
    method: 'DELETE',
    url: `/w/v1/app/monitor/user/force-quit/${monitorIdFor(MONITOR_TARGETS.attacker)}`,
    invokingMethod: 'AppMonitorUserController.forceQuit',
    requestData: {},
    durationMs: 41,
  })
  const unknownDeviceId = runtimeFor(runtime, 'unknown-android').rowId
  op(0, '02:25:30', {
    actorKey: 'gu.chengan',
    title: '用户',
    actionType: 'UPDATE',
    operation: 'device.ban',
    method: 'PATCH',
    url: `/w/v1/system/device/${unknownDeviceId}/ban`,
    invokingMethod: 'SysDeviceController.ban',
    requestData: {},
    snapshotBefore: {
      id: unknownDeviceId,
      deviceName: runtimeFor(runtime, 'unknown-android').name,
      banned: false,
      riskScore: 92,
    },
    snapshotAfter: {
      id: unknownDeviceId,
      deviceName: runtimeFor(runtime, 'unknown-android').name,
      banned: true,
      riskScore: 92,
    },
    durationMs: 38,
  })

  // A12. 其他显式操作：恢复软删、批量清理日志、强制下线历史会话、设置缓存、清应用缓存
  const deletedRecordId = uuidV7At(
    atLocal(anchor, 8, '10:04').getTime(),
    0,
    'sys_deleted:demo-audit',
    seed,
  )
  op(8, '10:05:20', {
    actorKey: 'gu.chengan',
    title: '软删除',
    actionType: 'UPDATE',
    operation: 'deleted.recover',
    method: 'POST',
    url: '/w/v1/system/deleted/recover',
    invokingMethod: 'SysDeletedController.recover',
    requestData: { id: deletedRecordId, deletedId: projectIdFor('songjian') },
    durationMs: 118,
  })

  const oldLogIds = [0, 1, 2].map((i) =>
    uuidV7At(atLocal(anchor, 101 + i, '09:15').getTime(), i, 'deleted-auth-log', seed),
  )
  op(5, '17:10:20', {
    actorKey: 'gu.chengan',
    title: '登录/注册日志',
    actionType: 'DELETE_MANY',
    method: 'DELETE',
    url: `/w/v1/system/log/auth/deleteMany/${oldLogIds.join(',')}`,
    invokingMethod: 'SysLogAuthController.deleteMany',
    requestData: {},
    responseValue: oldLogIds.map((id) => ({ id })),
    durationMs: 72,
  })

  op(6, '10:52:30', {
    actorKey: 'he.siyuan',
    title: '用户监控',
    actionType: 'DELETE',
    operation: 'appMonitorUser.forceQuit',
    method: 'DELETE',
    url: `/w/v1/app/monitor/user/force-quit/${monitorIdFor(MONITOR_TARGETS.history)}`,
    invokingMethod: 'AppMonitorUserController.forceQuit',
    requestData: {},
    durationMs: 37,
  })
  op(5, '12:10:10', {
    actorKey: 'he.siyuan',
    title: '用户监控',
    actionType: 'DELETE',
    operation: 'appMonitorUser.forceQuit',
    method: 'DELETE',
    url: '/w/v1/app/monitor/user/force-quit/00000000-0000-7000-8000-000000000000',
    invokingMethod: 'AppMonitorUserController.forceQuit',
    requestData: {},
    success: false,
    responseCode: '40002',
    responseMsg: '无效的资源ID',
    durationMs: 14,
  })
  op(4, '15:10:20', {
    actorKey: 'lin.yue',
    title: '用户监控',
    actionType: 'DELETE',
    operation: 'appMonitorUser.forceQuit',
    method: 'DELETE',
    url: `/w/v1/app/monitor/user/force-quit/${monitorIdFor(MONITOR_TARGETS.stale)}`,
    invokingMethod: 'AppMonitorUserController.forceQuit',
    requestData: {},
    durationMs: 43,
  })

  op(7, '17:20:40', {
    actorKey: 'chen.hao',
    title: '应用设置',
    actionType: 'REFRESH',
    operation: 'appSetting.refreshCache',
    method: 'POST',
    url: '/w/v1/app/setting/cache/refresh',
    invokingMethod: 'AppSettingController.refreshCache',
    requestData: {},
    durationMs: 121,
  })
  op(14, '11:05:20', {
    actorKey: 'chen.hao',
    title: '应用缓存',
    actionType: 'CLEAR',
    operation: null,
    method: 'DELETE',
    url: '/w/v1/app/monitor/cache/clear',
    invokingMethod: 'AppMonitorCacheController.clearCache',
    requestData: {},
    durationMs: 188,
  })

  // A13. 用户锁定重置 / 管理员口令更新 / 自助改密
  op(10, '09:18:30', {
    actorKey: 'gu.chengan',
    title: '解锁',
    actionType: 'UPDATE',
    operation: 'user.lock.reset',
    method: 'PUT',
    url: `/w/v1/system/user/lock/reset/${userIdFor('lu.mingxuan')}`,
    invokingMethod: 'SysUserLockController.resetUserLock',
    requestData: {},
    durationMs: 64,
  })
  op(13, '09:15:05', {
    actorKey: 'gu.chengan',
    title: '解锁',
    actionType: 'UPDATE',
    operation: 'user.lock.reset',
    method: 'PUT',
    url: `/w/v1/system/user/lock/reset/${userIdFor('xu.jianing')}`,
    invokingMethod: 'SysUserLockController.resetUserLock',
    requestData: {},
    durationMs: 58,
  })
  op(12, '16:40:25', {
    actorKey: 'gu.chengan',
    title: '解锁',
    actionType: 'UPDATE',
    operation: 'user.lock.reset',
    method: 'PUT',
    url: `/w/v1/system/user/lock/reset/${userIdFor('fang.yian')}`,
    invokingMethod: 'SysUserLockController.resetUserLock',
    requestData: {},
    durationMs: 61,
  })
  op(11, '15:30:10', {
    actorKey: 'gu.chengan',
    title: 'OPAQUE 认证',
    actionType: 'AUTH',
    operation: 'user.updatePassword',
    method: 'POST',
    url: '/w/v1/auth/opaque/admin/password/update/finish',
    invokingMethod: 'AuthOpaqueAdminController.changePasswordFinish',
    requestData: {
      id: userIdFor('fang.yian'),
      finish: '[MASKED]',
      reason: '新员工首次设置登录口令',
    },
    durationMs: 74,
  })
  op(9, '09:35:40', {
    actorKey: 'gu.chengan',
    title: 'OPAQUE 认证',
    actionType: 'AUTH',
    operation: 'user.updatePassword',
    method: 'POST',
    url: '/w/v1/auth/opaque/admin/password/update/finish',
    invokingMethod: 'AuthOpaqueAdminController.changePasswordFinish',
    requestData: {
      id: userIdFor('duan.chengze'),
      finish: '[MASKED]',
      reason: '用户忘记口令，管理员重置',
    },
    durationMs: 69,
  })
  op(8, '14:10:30', {
    actorKey: 'lin.yue',
    title: 'OPAQUE 认证',
    actionType: 'AUTH',
    operation: 'auth.opaque.changePassword',
    method: 'POST',
    url: '/w/v1/auth/opaque/user/change-password/finish',
    invokingMethod: 'AuthOpaqueUserController.changePasswordFinish',
    requestData: { finish: '[MASKED]', reauthToken: '[MASKED]' },
    durationMs: 102,
  })
  op(3, '11:35:40', {
    actorKey: 'gu.chengan',
    title: '用户',
    actionType: 'UPDATE',
    method: 'PUT',
    url: `/w/v1/system/user/${userIdFor('bai.lu')}`,
    invokingMethod: 'SysUserController.update',
    requestData: { description: '演示人员｜产品部 · 产品经理｜无登录凭证' },
    snapshotBefore: userSnap('bai.lu', { description: '演示人员｜产品部' }),
    snapshotAfter: userSnap('bai.lu', { description: '演示人员｜产品部 · 产品经理｜无登录凭证' }),
    durationMs: 49,
  })

  // A14. 失败/异常（业务/校验/保护；全部 HTTP 200 + 非 20000 code）
  op(9, '09:52:20', {
    actorKey: 'gu.chengan',
    title: '用户',
    actionType: 'CREATE',
    method: 'POST',
    url: '/w/v1/system/user',
    invokingMethod: 'SysUserController.create',
    requestData: {
      userName: 'demo.bai.lu',
      nickName: '白露',
      gender: 2,
      roles: [roleIdFor('visitor')],
    },
    success: false,
    responseCode: '40001',
    responseMsg: '数据已存在',
    durationMs: 17,
  })
  op(13, '14:25:20', {
    actorKey: 'jiang.ruoxi',
    title: '岗位',
    actionType: 'CREATE',
    method: 'POST',
    url: '/w/v1/system/post',
    invokingMethod: 'SysPostController.create',
    requestData: {
      postCode: 'DEMO-POST-MANAGER',
      postName: '部门经理',
      sortOrder: 30,
      status: 'enabled',
    },
    success: false,
    responseCode: '40001',
    responseMsg: '数据已存在',
    durationMs: 21,
  })
  op(2, '14:35:20', {
    actorKey: 'jiang.ruoxi',
    title: '职工',
    actionType: 'CREATE',
    method: 'POST',
    url: '/w/v1/system/employee',
    invokingMethod: 'SysEmployeeController.create',
    requestData: {
      employeeNo: 'DEMO-EMP-0013',
      employeeName: '方以安',
      deptId: deptIdFor('OPS-CONTENT'),
      postId: postIdFor('specialist'),
      entryDate: iso(atLocal(anchor, 24, '00:00')),
      status: 'probation',
    },
    success: false,
    responseCode: '40001',
    responseMsg: '数据已存在',
    durationMs: 19,
  })
  op(4, '16:20:10', {
    actorKey: 'gu.chengan',
    title: '角色',
    actionType: 'UPDATE',
    method: 'PUT',
    url: `/w/v1/system/role/${roleIdFor('auditor')}`,
    invokingMethod: 'SysRoleController.update',
    requestData: { roleName: 'auditor', dataScope: 9 },
    success: false,
    responseCode: '40000',
    responseMsg: '请求参数错误',
    durationMs: 12,
  })
  op(4, '16:22:50', {
    actorKey: 'jiang.ruoxi',
    title: '部门',
    actionType: 'UPDATE',
    method: 'PUT',
    url: `/w/v1/system/dept/${deptIdFor('TECH')}`,
    invokingMethod: 'SysDeptController.update',
    requestData: { parentId: deptIdFor('TECH-QA'), deptName: '技术中心' },
    success: false,
    responseCode: '40000',
    responseMsg: '请求参数错误',
    durationMs: 15,
  })
  op(15, '16:20:30', {
    actorKey: 'gu.chengan',
    title: '用户',
    actionType: 'DELETE',
    method: 'DELETE',
    url: `/w/v1/system/user/${userIdFor('gu.chengan')}`,
    invokingMethod: 'SysUserController.delete',
    requestData: {},
    success: false,
    responseCode: '40105',
    responseMsg: '无访问权限',
    durationMs: 18,
  })
  op(0, '14:25:10', {
    actorKey: 'chen.hao',
    title: '应用设置',
    actionType: 'REFRESH',
    operation: 'appSetting.refreshCache',
    method: 'POST',
    url: '/w/v1/app/setting/cache/refresh',
    invokingMethod: 'AppSettingController.refreshCache',
    requestData: {},
    success: false,
    responseCode: '50000',
    responseMsg: '服务器内部错误',
    durationMs: 5021,
  })

  // =========================================================================
  // B. 日常 filler：应用设置刷新 / 用户锁定重置 / 管理员重置口令 / 自助改密 / 清应用缓存
  //    全部是「无持久化状态」或幂等动作，不会与最终行状态矛盾。
  // =========================================================================
  const developerKeys = [
    'chen.hao',
    'lin.yue',
    'shen.zhiyuan',
    'su.wanqing',
    'zhou.zimo',
    'gu.nian',
  ] as const
  const activePeople = PEOPLE.filter((p) => p.status)
  const resetTargets = activePeople.filter((p) => p.realm === 'admin' && p.key !== 'gu.chengan')
  const selfActors = activePeople.filter((p) => p.key !== 'gu.chengan')

  function pickUnused(rng: Rng, pool: readonly string[], used: Set<string>, attempts = 6): string {
    let value = rng.pick(pool)
    for (let i = 0; i < attempts && used.has(value); i++) value = rng.pick(pool)
    used.add(value)
    return value
  }

  for (let d = 29; d >= 0; d--) {
    const noon = atLocal(anchor, d, '12:00')
    const weekday = new Date(noon.getTime() + 8 * 60 * 60 * 1000).getUTCDay()
    const weekend = weekday === 0 || weekday === 6
    const rng = createRng(`operate:filler:day:${d}`, seed)
    if (weekend && !rng.chance(0.35)) continue
    const count = weekend ? 1 : 2 + (d % 2)
    const used = new Set<string>()
    for (let k = 0; k < count; k++) {
      const slot = [9 * 60 + 40, 11 * 60 + 15, 14 * 60 + 35, 16 * 60 + 20][k] as number
      const minute = slot + rng.int(0, 38)
      const at = atLocal(
        anchor,
        d,
        `${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`,
        rng.int(0, 55),
      )
      const roll = rng.next()
      if (roll < 0.28) {
        // 应用设置缓存刷新（developer 专属权限 + @HasRole 允许 admin/developer）
        const actor = pickUnused(rng, developerKeys, used)
        addOp(at, {
          actorKey: actor,
          title: '应用设置',
          actionType: 'REFRESH',
          operation: 'appSetting.refreshCache',
          method: 'POST',
          url: '/w/v1/app/setting/cache/refresh',
          invokingMethod: 'AppSettingController.refreshCache',
          requestData: {},
        })
      } else if (roll < 0.48) {
        // 用户锁屏重置（admin）
        const target = pickUnused(
          rng,
          resetTargets.map((p) => p.key),
          used,
        )
        addOp(at, {
          actorKey: 'gu.chengan',
          title: '解锁',
          actionType: 'UPDATE',
          operation: 'user.lock.reset',
          method: 'PUT',
          url: `/w/v1/system/user/lock/reset/${userIdFor(target)}`,
          invokingMethod: 'SysUserLockController.resetUserLock',
          requestData: {},
        })
      } else if (roll < 0.68) {
        // 管理员重置用户口令（admin；请求里 finish 永远 [MASKED]）
        const target = pickUnused(
          rng,
          resetTargets.map((p) => p.key),
          used,
        )
        addOp(at, {
          actorKey: 'gu.chengan',
          title: 'OPAQUE 认证',
          actionType: 'AUTH',
          operation: 'user.updatePassword',
          method: 'POST',
          url: '/w/v1/auth/opaque/admin/password/update/finish',
          invokingMethod: 'AuthOpaqueAdminController.changePasswordFinish',
          requestData: {
            id: userIdFor(target),
            finish: '[MASKED]',
            reason: '用户申请重置口令（演示）',
          },
        })
      } else if (roll < 0.88) {
        // 用户自助改密（admin / app 均可；app 用户设备是手机）
        const actor = pickUnused(
          rng,
          selfActors.map((p) => p.key),
          used,
        )
        addOp(at, {
          actorKey: actor,
          title: 'OPAQUE 认证',
          actionType: 'AUTH',
          operation: 'auth.opaque.changePassword',
          method: 'POST',
          url: '/w/v1/auth/opaque/user/change-password/finish',
          invokingMethod: 'AuthOpaqueUserController.changePasswordFinish',
          requestData: { finish: '[MASKED]', reauthToken: '[MASKED]' },
        })
      } else {
        // 清空应用缓存（仅 developer；controller 硬闸门 root/developer）
        addOp(at, {
          actorKey: rng.chance(0.6) ? 'chen.hao' : 'lin.yue',
          title: '应用缓存',
          actionType: 'CLEAR',
          operation: null,
          method: 'DELETE',
          url: '/w/v1/app/monitor/cache/clear',
          invokingMethod: 'AppMonitorCacheController.clearCache',
          requestData: {},
          durationMs: 90 + rng.int(0, 220),
        })
      }
    }
  }

  // 排序（时间 → title → url → actor），派生确定性时间有序 UUIDv7
  drafts.sort((a, b) => {
    const dt = a.at.getTime() - b.at.getTime()
    if (dt !== 0) return dt
    const ak = `${String(a.row.title)}|${String(a.row.url)}|${String(a.row.user_name)}`
    const bk = `${String(b.row.title)}|${String(b.row.url)}|${String(b.row.user_name)}`
    return ak < bk ? -1 : ak > bk ? 1 : 0
  })
  const rows: Row[] = drafts.map((draft, index) => ({
    id: uuidV7At(draft.at.getTime(), index, 'sys_log_operate', seed),
    ...draft.row,
  }))

  // 防御：全 operation 覆盖 + 成功/失败并存
  const operations = new Set(rows.map((row) => row.operation).filter((v) => v !== null))
  const expectedOps: OperateOperation[] = [
    'deleted.recover',
    'appMonitorUser.forceQuit',
    'user.updatePassword',
    'user.clearPassword',
    'device.lock',
    'device.unlock',
    'device.ban',
    'device.unban',
    'appSetting.refreshCache',
    'auth.opaque.changePassword',
    'user.lock.reset',
  ]
  for (const expected of expectedOps) {
    if (!operations.has(expected)) throw new Error(`sys_log_operate 缺 operation=${expected}`)
  }
  if (!rows.some((row) => row.success === false)) {
    throw new Error('sys_log_operate 缺失败记录')
  }

  return { tables: { sys_log_operate: rows }, columns: { sys_log_operate: COLUMNS } }
}

/** 测试/README 可引用的标题与操作名（真实 controller 值） */
export const OPERATE_TITLE_FACTS = {
  lock: '设备',
  unlock: '用户',
  ban: '用户',
  unban: '用户',
  deleted: '软删除',
  lockReset: '解锁',
  opaque: 'OPAQUE 认证',
  logAuth: '登录/注册日志',
} as const
