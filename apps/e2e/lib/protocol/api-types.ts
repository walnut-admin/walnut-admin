/**
 * `@walnut/api-types`（openapi-typescript 从 `apps/server/openapi.json` 的机械产出）与协议客户端
 * 之间的**类型桥**。
 *
 * 为什么要有这一层：`request<T>` / `root<T>` 过去完全靠调用方手写泛型，后端把响应体改名 / 改嵌套时
 * E2E 的类型检查不会红 —— 只有某条字段断言碰巧失败才会暴露。现在默认 `T` 从生成物的
 * `paths[路径][方法]` 推导，调用点仍可显式覆盖（`request<string>` / `root<SystemUser>`）。
 *
 * 推导只有一份实现（C9 /）：`EndpointData` / `DynamicEndpointData` / `HttpMethod` 直接
 */
import type { EndpointData } from '@walnut/api-types'

export type { DynamicEndpointData, EndpointData, HttpMethod } from '@walnut/api-types'

/**
 * `POST /system/user/list` 成功响应的 `data`（分页壳 `{ data, total }`）。
 *
 * 修复后生成物的路径级响应与真实 wire 同形（`data` 是**单个**分页壳对象，不再是
 * 「分页壳的数组」），所以这里直接走默认推导；`EndpointData` 负责剥掉响应壳的
 * `code` / `msg` 与可选性。
 *
 * 行类型是 server `SysUserDTOListResponse` 的 pick 子集
 * （id / userName / nickName / status / createdAt / updatedAt / roles_count）——
 */
export type SystemUserListPage = EndpointData<'/system/user/list', 'POST'>

/** `POST /system/role/list` 成功响应的 `data`（分页壳；行**不含** menus / deptIds —— 见 R2 发现） */
export type SystemRoleListPage = EndpointData<'/system/role/list', 'POST'>

/** `POST /system/menu/list` 成功响应的 `data`（分页壳；行带 meta 对象） */
export type SystemMenuListPage = EndpointData<'/system/menu/list', 'POST'>

/** `POST /app/setting/list` 成功响应的 `data`（分页壳） */
export type AppSettingListPage = EndpointData<'/app/setting/list', 'POST'>

/**
 * `POST /app/monitor/cache/list` 成功响应的 `data`（分页壳）。
 *
 * 行里的 `key` 是**去掉 `WALNUT_CACHE_` 前缀后的展示键**（`SYSTEM:LANGUAGE:PUBLIC_LIST`、
 * `APP:SETTING` …），不是 Redis 原始键 —— 缓存清空用例按它做等值过滤。
 */
export type AppMonitorCacheListPage = EndpointData<'/app/monitor/cache/list', 'POST'>
