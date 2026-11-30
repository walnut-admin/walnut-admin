import type { AppLoggerLogTypeType } from '@walnut/contract/audit'
import {
  WalnutAdminDecoratorFieldDate,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { TransformSizeToKB } from '@walnut-server/decorators/transformer'
import {
  CreateWalnutAdminRequestListDTO,
  CreateWalnutAdminResponseListDTO,
} from '@walnut-server/list'
import { RealPartialType, RealPickType } from '@walnut-server/utils/dto'
import { AppLoggerLogType } from '@walnut/contract/audit'

// C5：应用日志类型（application / error）上收 `@walnut/contract/audit`；
// 本 DTO 保留 swagger / 校验面，值集不再是第二份真源。
export { AppLoggerLogType, type AppLoggerLogTypeType } from '@walnut/contract/audit'

/**
 * 日志文件行（list 响应面）。
 *
 * 批 6-A：5 个字段原先都是「`?` + `@IsOptional()`」双真源形态。它们由
 * `AppLoggerService.list` 逐条从 `fs.stat` 组装、5 个键恒有值（`compact` 只滤掉
 * stat 失败的整行），故去掉 `?` 与 `@IsOptional()`。
 *
 * **批次 1 · P0 之后（R3 订正过：这段原先写反了）**：list 的三个槽位里，
 * **只有 `sort` / `page` 开了** `nestedWhenPresent`，**`query` 刻意没开**
 * （理由见 `libs/list/src/list.dto.ts` 的 ListDTO 注释：query 基座带着必填字段与
 * 创建语义的值域约束，直接下钻会把 9 条现存请求打成 400）。
 *
 * 因此：
 * - `fileName` / `logType` 没有 `@IsOptional()` **不影响本端点的入参校验**（query 不下钻）；
 *   它们保持"恒有值"是因为响应面由 `AppLoggerService.list` 从 `fs.stat` 逐条组装。
 * - 真正生效的是 **sort 槽位**：`sort[].field` 的 `onlyIn` 白名单会拦 —— 所以下面
 *   `AppLoggerDTOListRequest` 必须显式给 `sortOnlyIn`（含 `fileMTime`）。
 *
 * 契约收口 C2 / D6：新增稳定派生 `id`（= 日志文件相对路径），响应行从此有真实主键
 * 语义的标识 —— swagger 面因此**有意**变更（`required` 增补 `id`、schema 新增该键）。
 */
export class AppLoggerDTO {
  /**
   * 稳定派生 id（契约收口 C2 / D6）：**日志文件的相对路径**（与下面的 `filePath`
   * 同值），全列表内唯一 —— 行由 `fs.stat` 从日志目录逐条组装，没有数据库主键，
   * 这里给出的是「真实的稳定标识」而不是为了满足泛型约束虚构的主键。
   *
   * 为什么需要：`@walnut/api-types` 的 `AppLogger` 曾用 `& { id: string }` 兜住
   * `BaseAPI<T extends { id: string }>` 的约束（DESIGN-ISSUES 的虚构项）；server
   * 下发这个键后垫层删除、wire 与类型一致。admin 的 rowKey 仍用 `filePath`（不变）。
   */
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'stable row id (derived from the log file path)',
      description: 'not a database primary key — assembled rows use the log file path as id',
    },
  })
  id: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'log file name',
    },
  })
  fileName: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'log file path',
    },
  })
  filePath: string

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      title: 'log file size KB',
    },
  })
  @TransformSizeToKB()
  fileSize: number

  @WalnutAdminDecoratorFieldDate({
    swaggerOptions: {
      title: 'log file modify time',
    },
  })
  fileMTime: Date

  @WalnutAdminDecoratorFieldEnum(() => AppLoggerLogType, {
    swaggerOptions: {
      title: 'log file type',
    },
  })
  logType: AppLoggerLogTypeType
}

// list
// sortOnlyIn 必填：`CreateWalnutAdminRequestListDTO` 缺省会用"query 基座的全部键"当白名单，
// 而这里基座是 `RealPickType(AppLoggerDTO, ['fileName','logType'])` —— `fileMTime` 不在里面，
// 打开 nestedWhenPresent 后 `sort:[{field:'fileMTime'}]` 会被 onlyIn 判 400（api-spec 在用）。
// 注意：`AppLoggerService.list` 目前**忽略** sort（恒按 fileMTime desc），白名单只是契约面。
export class AppLoggerDTOListRequest extends CreateWalnutAdminRequestListDTO(
  RealPickType(AppLoggerDTO, ['fileName', 'logType']),
  { sortOnlyIn: ['fileName', 'logType', 'fileMTime'] },
) {}

export class AppLoggerDTOListResponse extends CreateWalnutAdminResponseListDTO(
  // 响应行：Partial + 稳定 id 必填（组装行恒有，见 AppLoggerDTO.id 的语义说明）
  RealPartialType(AppLoggerDTO, { requiredKeys: ['id'] }),
) {}

/**
 * `GET /app/logger/:logType/:fileName?page=n` 响应 —— `AppLoggerService.read` 手工
 * 组装的形态（每次读 30 行），与 list 行（AppLoggerDTO）不同形。仅文档化，wire 不变。
 */
export class AppLoggerReadResponseDTO {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'log file name',
    },
  })
  fileName: string

  @WalnutAdminDecoratorFieldString({
    isArray: true,
    swaggerOptions: {
      title: 'log lines of current page (30 lines per page)',
    },
  })
  fileContent: string[]

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'log file path relative to the logs folder',
    },
  })
  filePath: string
}
