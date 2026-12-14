/**
 * 权限匹配器的 **thin re-export** —— 实现已下沉到 `@walnut/contract/permission-match`
 * （R2 批次 B1）：服务端 guard 与 admin store 共用同一份纯函数，避免两套语义漂移。
 *
 * 保留本文件是为了既有 import 路径（`permission.guard.ts`、guards barrel、
 * `*.spec.ts`）零改动；**不要在这里复制实现**。架构 drift spec
 * （`apps/api/test/architecture/authorization-port.drift.spec.ts`）会校验本文件只有
 * re-export。
 */
export * from '@walnut/contract/permission-match'
