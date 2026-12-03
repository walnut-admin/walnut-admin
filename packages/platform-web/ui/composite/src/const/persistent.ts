/**
 * UI 包层持久化键的**唯一真源**。
 *
 * `COUNTDOWN_MAP` 同时被 composite 的 `useCountdownStorage` 与宿主 admin 的
 * `AppConstPersistKey.COUNTDOWN` 使用 —— 两边必须读写同一份 localStorage 数据。
 * 之前各自写一遍字面量，改一处就静默失联；现在宿主从这里 import。
 */
export const WALNUT_UI_COUNTDOWN_STORAGE_KEY = 'COUNTDOWN_MAP'
