/**
 * 一次性 step-up ticket 的 E2E 证据判据（纯函数，便于单测）。
 *
 * `SECURITY:SENSITIVE:TICKET:USED:<sha256>` 墓碑**不含 userId / deviceId**（键是 ticket 的 hash，
 * TTL 300s），所以「有没有新消费一张票」只能做**动作前后快照差集**：
 * - 直接扫存量 `USED:*` 并 `> 0` 会被上一轮 / 上一用例留下的墓碑影响（假绿或假红）；
 * - 同一张票重放（或 SCAN 迭代重复返回）会让同一 key 出现多次，需要按 key 去重；
 * - 旧 `sensitive_op:<user>:<device>:<level>` 设备级授权键需单独判断（不能与新墓碑混成一个
 *   boolean，否则「旧键存在 + 新票已消费」会被误判为通过）。
 */

/** 计算「动作后新增的 USED 墓碑 key 数」：按 key 去重、与 before 做差集（顺序无关）。 */
export function countNewUsedTicketKeys(
  before: readonly string[],
  after: readonly string[],
): number {
  const known = new Set(before)
  const added = new Set<string>()
  for (const key of after) {
    if (!known.has(key)) added.add(key)
  }
  return added.size
}
