/**
 * 已评审 DML migration 例外账本（path + sha256 + reason）。
 *
 * 默认规则：新增 migration 只做结构，禁止 INSERT/UPDATE/DELETE。确有必须由迁移承载的
 * DDL 耦合数据收敛时，须先经人工评审并在 PR 中登记此账本；`lint:db-migrations` 只对
 * 路径、内容哈希、理由三项都精确匹配的条目放行，哈希变化即视为未评审的新内容。
 * 不把新迁移塞进 LEGACY_MIGRATIONS（那是历史冻结账本，不是新数据迁移的白名单）。
 */
export interface ReviewedDmlMigrationException {
  /** migrations 目录内的文件名（不是目录；不要用前缀 / glob 匹配） */
  path: string
  /** 评审时的文件内容 sha256（hex，小写） */
  sha256: string
  /** 为什么必须由 migration 承载 DML、经谁批准、边界在哪；不能留空 */
  reason: string
}

export const REVIEWED_DML_MIGRATION_EXCEPTIONS: readonly ReviewedDmlMigrationException[] = [
  {
    path: '20261228-ConvergeLegacyRealm.ts',
    sha256: '1e399354046cbb19de5273b7897a8a947a22cf0db467982ef697eaf9efed5510',
    reason:
      '用户批准的 v0.4.5 受控前向迁移（见 ADR 0060 的 2026-12-31 受控例外追记）：仅修复 v0.4.2 realm 旧库——旧迁移账本无法重跑，必须先按确定性规则归并旧菜单/角色/权限/策略并重指向 junction，再删除 realm 列/旧索引、补角色 flags 与全局唯一索引。DML 已评审：只在 legacy realm 列存在的分支触发（最终 schema / 全新安装为 no-op），不删业务菜单与角色（仅删已淘汰的 6 条 app seed 重复行并合并其引用），策略按行归并配置；不可用于普通数据回填，后续新迁移不得复用此批准。',
  },
]
