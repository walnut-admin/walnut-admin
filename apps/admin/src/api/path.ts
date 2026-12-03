/**
 * 路由模板填参 / 动态拼接 —— 实现已下沉 `@walnut/client/api/path`（B1：随 `BaseAPI` 解绑
 * 迁入平台包）。本文件保留 re-export，admin 内既有 `../path` 引用面不变。
 */
export { appendRoute, fillRoute } from '@walnut/client/api/path'
