/**
 * 业务演示数据 `app_demo`（22 行）：客户成功回访记录。
 *
 * 同时满足现有 DTO（demo.dto.ts）里的历史校验：demo_string_array 含 '1' 且不含 '2'、
 * demo_number_array 含 -1 且不含 -2、o1 大写、数组长度 1..3 且唯一 —— 这样生成的行可直接经 API 编辑。
 */
import { DEMO_PROJECTS, personByKey } from '../catalog.ts'
import { atLocal, iso } from '../time.ts'
import { deptIdFor, projectIdFor, userIdFor } from './helpers.ts'

type Row = Record<string, unknown>

const DAY_MS = 24 * 60 * 60 * 1000

const COLUMNS = [
  'id',
  'demo_string',
  'demo_phone_number',
  'demo_string_array',
  'demo_number',
  'demo_number_array',
  'demo_boolean',
  'demo_boolean_array',
  'demo_date',
  'demo_date_array',
  'demo_enum',
  'demo_enum_array',
  'demo_uuid',
  'demo_uuid_array',
  'demo_object',
  'created_at',
  'updated_at',
  'created_by',
  'dept_id',
] as const

const TIER_TAGS: Record<number, string> = {
  1: '战略客户',
  2: '重点客户',
  3: '成长客户',
  4: '观察客户',
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export interface DemoBuildResult {
  tables: { app_demo: Row[] }
  columns: Record<string, readonly string[]>
}

export function buildDemoBusiness(anchor: Date): DemoBuildResult {
  const rows: Row[] = DEMO_PROJECTS.map((project, index) => {
    const owner = personByKey(project.owner)
    if (project.collaborator === project.owner) {
      throw new Error(`app_demo ${project.key}: 协作人不能等于负责人`)
    }
    const collaborator = personByKey(project.collaborator)
    if (owner.realm !== 'admin' || collaborator.realm !== 'admin') {
      throw new Error(`app_demo ${project.key}: 负责人/协作人必须是 admin 域演示人员`)
    }
    const maxContact = Math.max(...project.contactDaysAgo)
    const created = atLocal(anchor, maxContact + 12, '10:30')
    const updated = atLocal(
      anchor,
      1 + (index % 5),
      `${10 + (index % 7)}:${pad2((index * 13) % 60)}`,
    )
    const nextFollowUp = new Date(
      atLocal(anchor, 0, '10:00').getTime() + project.nextFollowUpDays * DAY_MS,
    )

    const contacts = project.contactDaysAgo.map((daysAgo) => iso(atLocal(anchor, daysAgo, '10:30')))
    const phone = `1380000${String(1001 + index).padStart(4, '0')}`
    const tierTag = TIER_TAGS[project.tier] as string
    const enumArray: number[] = project.tier === 1 ? [1, 2] : [project.tier - 1, project.tier]
    const prevScore = Math.max(0, project.score - 8)

    return {
      id: projectIdFor(project.key),
      demo_string: `【演示】${project.title}`,
      demo_phone_number: phone,
      // 首项 '1' 是 DTO ArrayContains('1') 的历史契约，其余是业务标签
      demo_string_array: ['1', tierTag, project.tags[1]],
      demo_number: project.score,
      // -1 是 DTO ArrayContains(-1) 的历史哨兵（表示「尚未回访」）
      demo_number_array: [-1, prevScore, project.score],
      demo_boolean: project.renewed,
      demo_boolean_array: [project.renewed, !project.renewed, project.renewed],
      demo_date: iso(nextFollowUp),
      demo_date_array: contacts,
      demo_enum: project.tier,
      demo_enum_array: enumArray,
      demo_uuid: userIdFor(project.owner),
      demo_uuid_array: [userIdFor(project.owner), userIdFor(project.collaborator)],
      demo_object: {
        o1: project.region,
        o2: project.score,
        o3: project.renewed,
      },
      created_at: iso(created),
      updated_at: iso(updated),
      created_by: userIdFor(project.owner),
      dept_id: deptIdFor(project.dept),
    }
  })

  return { tables: { app_demo: rows }, columns: { app_demo: COLUMNS } }
}
