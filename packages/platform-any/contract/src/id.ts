/**
 * 记录 id 的跨端 wire 判据（C2）与批量 id 分隔符（C4）—— 两端同一份值。
 *
 * ## 为什么在 contract
 *
 * UUID 语法判据原先在 server（`libs/pipes` / `dept.controller` / `pg-column-op` /
 * `locale.pipe`）与 admin（`@walnut/utils` 的 `list-filters` 模块）各写一份同形正则；批量 id 的
 * 分隔符同样是两端各自写 `','`。两侧都是 wire 约定，改一处漏一处不会编译报错，只会让
 * 「前端判成 uuid、后端拒收」这类不一致在运行期出现 —— 所以按值上收这里。
 */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * 判据：这个值是不是语法合法的 uuid 字符串。
 *
 * 非字符串（含 null / undefined / 数字）一律 false —— 调用方应据此直接拒绝入参，
 * 不要先 `String(value)` 再判断（那会把数字/对象也放进来）。
 */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

/**
 * 批量 id 的 wire 分隔符（C4）—— 前端 `deleteManyApi` 把选中行 key 拼成
 * `a,b,c`，server 的 uuid 列表 pipe / 软删除回填按同一分隔符拆分。
 */
export const BATCH_ID_SEPARATOR = ','
