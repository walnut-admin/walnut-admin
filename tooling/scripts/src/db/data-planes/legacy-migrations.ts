/**
 * 历史 migration 冻结账本（内容 hash + 旧路径；legacy 按文件内容 sha256 认）。
 * 背景：migration 只做结构；历史已执行 migration 默认只读、不改名，内容变化即 `legacy-modified`。
 * Round18 一次性重基线：统一账号—角色—权限模型收口，历史链按最终全局结构整体重写
 * （去掉旧账号维度列 / CHECK / 索引 / 策略行，移除只做该维度的 1 条历史迁移）并重算下列
 * sha256；后续历史 migration 仍只读，结构变更走新增 migration。
 * 旧库**不提供原地升级**：需备份后按新迁移链重建 + seed，再按字段映射导入业务数据。
 * 新增 migration 不要往这里加！例外须经评审在 PR 中显式登记（path + hash + 理由），
 * 且不能是新的数据回填 migration（`lint:db-migrations` 对非 legacy 文件一律拒绝 DML）。
 */
export interface LegacyMigration {
  /** 冻结时的仓库路径（相对 migrations 目录） */
  originalPath: string
  sha256: string
  /** 冻结时是否含 DML（INSERT/UPDATE/DELETE）；仅作审计信息，legacy 一律放行 */
  dml: boolean
  /** 一句话说明为什么属于 legacy（DDL 耦合归一 / 策略回填 / 已执行历史） */
  note: string
}

export const LEGACY_MIGRATIONS: readonly LegacyMigration[] = [
  {
    originalPath: '1792922206018-InitSchema.ts',
    sha256: '043931f99431387c82ccf677e0c7e27c5376fe0aab3df36da31a7405c2fe689b',
    dml: false,
    note: 'init DDL',
  },
  {
    originalPath: '1793320975988-OrgFoundation.ts',
    sha256: 'bce7c0752c34f844fddc8c354036bb9d1a69d9c10ef99b6d8d1e24fc0f3fa625',
    dml: false,
    note: 'org DDL',
  },
  {
    originalPath: '1793336000000-DataScopePhase1.ts',
    sha256: 'be95aa879348a050fc9744f9e4544de05d999604468f9796570ade1810eede23',
    dml: true,
    note: 'legacy: DDL-coupled data-scope normalization/backfill',
  },
  {
    originalPath: '1793340000000-DataScopePhase2Dept.ts',
    sha256: 'f18975df1ac7f9f1eaebe28e83342b4cc7dad653108b1d3eeb5893b080cf9d25',
    dml: true,
    note: 'legacy: DDL-coupled data-scope dept backfill',
  },
  {
    originalPath: '1793350000000-DataScopePhase2DemoDept.ts',
    sha256: '081f28da1a2a3f0dd5d5ffa8f80d42c565671d8e7392cb52ef2c95aace81c0dc',
    dml: false,
    note: 'demo dept DDL',
  },
  {
    originalPath: '1793360000000-DataScopePhase3Rls.ts',
    sha256: '7b9ff6ecfc61b0523ae5d49e443c6fc9c476022c447ce04c1b49e95845737e45',
    dml: false,
    note: 'RLS DDL',
  },
  {
    originalPath: '1793370000000-RefreshTokenActiveUnique.ts',
    sha256: '21618ab55bbc184fcd4368cfcc254a0c04b38873168f1575409e393cdc9a580d',
    dml: false,
    note: 'refresh-token unique DDL',
  },
  {
    originalPath: '1793380000000-DeviceStaleFlag.ts',
    sha256: 'b9a563045ca25507c520efd6b8a7006536ed87e79d096e197614727927a6ff44',
    dml: false,
    note: 'device stale flag DDL',
  },
  {
    originalPath: '1793390000000-DeviceIdFormCheck.ts',
    sha256: '55f2b0159e749e01435fdc2bdbb1e98c1727baef3de171042639674ed7f657c3',
    dml: false,
    note: 'device-id CHECK DDL',
  },
  {
    originalPath: '1793400000000-UserLockPwdAttempts.ts',
    sha256: 'c0d1afd73fb920012855eb16bb77813ef947bbb92d3cdd45cd4e7d71aadb9bf7',
    dml: false,
    note: 'lock attempts DDL',
  },
  {
    originalPath: '1793410000000-LogOperateOperationNullable.ts',
    sha256: 'be1cb6a5b793dac9006405491c3728f6fad0f19a830db83c01192b035f16003c',
    dml: false,
    note: 'nullable column DDL',
  },
  {
    originalPath: '1793420000000-SysLangLocaleCheck.ts',
    sha256: 'a7e34ce46f448a4ef53caf77d5e56a530e6e42e38d33c92cc39d80076e075791',
    dml: true,
    note: 'legacy: DDL-coupled CHECK data cleanup',
  },
  {
    originalPath: '1793430000000-RefreshTokenSessionId.ts',
    sha256: 'b32a9ceb07e56caaddacbb843718a7d1ff75d8ef59dcb13e895117c0e7c41c7f',
    dml: false,
    note: 'session id DDL',
  },
  {
    originalPath: '1793440000000-MultiClientKernel.ts',
    sha256: '8fe1a50f997d87c6db8496da0c00c8a13d71c075f87bc1646a8d0071af046066',
    dml: true,
    note: 'legacy: rewritten R18 to final global model (client kernel DDL + policy seed rows)',
  },
  {
    originalPath: '1793450000000-MultiClientRtUnique.ts',
    sha256: '514055f3d66c9da34f89e478ed6842abeecd559d199d2b9185d829d49f498ea2',
    dml: false,
    note: 'legacy: rewritten R18 to final global model (multi-client unique DDL)',
  },
  {
    originalPath: '1793460000000-AuthSchemaDedup.ts',
    sha256: '9298de8779d3b5a6796dafdf46961438ab1bc290f1fa9ff94b159db327a53e3c',
    dml: true,
    note: 'legacy: rewritten R18 to final global model (auth schema checks + index cleanup)',
  },
  {
    originalPath: '1793470000000-AuthDataCanon.ts',
    sha256: 'f71294fe16aa217ae757d8066b3cd7ca654f38875e9bd2ddcc210cfc5d1d8e3a',
    dml: true,
    note: 'legacy: rewritten R18 to final global model (policy + setting normalization)',
  },
  {
    originalPath: '1793480000000-UserDeviceDropLinkType.ts',
    sha256: '1303187e623cd23d72115818e1c144bb5c3c754cad01012ee76259415fcb2885',
    dml: false,
    note: 'drop column DDL',
  },
  {
    originalPath: '1793490000000-AuthWechatMiniapp.ts',
    sha256: 'dda70d751a7acababa71f9129e260b1708ce3a7c6e50f2e389f1aa90f39560f5',
    dml: true,
    note: 'legacy: rewritten R18 to final global model (wechat DDL + role/policy rows)',
  },
  {
    originalPath: '1793500000000-AuthClientPolicyManagement.ts',
    sha256: 'faf76b26eff3559abb6fc3834e0247d41594ba551dee9853efa566238c7e6859',
    dml: true,
    note: 'legacy: rewritten R18 to final global model (policy defaults normalization)',
  },
  {
    originalPath: '1793510000000-AuthDeviceLogin.ts',
    sha256: '325b244ebc583d40d1e1ce5d3f6b10a66eab90fbf322d6fb02f0a16945d7d96b',
    dml: false,
    note: 'device-login DDL',
  },
  {
    originalPath: '1793520000000-AdminMobileClientType.ts',
    sha256: 'ba79967bfc9fd0876484fb9f8e8d27b3aaded4ada31c674184f34db7e271740d',
    dml: true,
    note: 'legacy: rewritten R18 to final global model (client-type rows DDL-coupled rewrite)',
  },
  {
    originalPath: '1793530000000-AuthDeviceKey.ts',
    sha256: 'b1796bdbb6e87dcb9a81ad5f080cf7c34b011ae627670c6d0d292d62a7f06730',
    dml: false,
    note: 'device-key DDL',
  },
  {
    originalPath: '1793540000000-AppPassword.ts',
    sha256: 'dece2d4f8cba9e154bba9723a1b865c7f8c25117f68421e283067399cece3257',
    dml: true,
    note: 'legacy: rewritten R18 to final global model (app password DDL + policy rows)',
  },
  {
    originalPath: '1793560000000-DropAdminMobileClient.ts',
    sha256: '1a0192a0703095d35dc01452548e1e1d90086c184a91aa7d83fd421d9ed8836e',
    dml: true,
    note: 'legacy: rewritten R18 to final global model (drop transient client + row cleanup)',
  },
  {
    originalPath: '1793570000000-AuthClientPolicyChannels.ts',
    sha256: 'd7398424c23c8167143e5eeb8e2fe704e1e398130550fee8e446e5db58f1c016',
    dml: false,
    note: 'legacy: rewritten R18 to final global model (policy channel columns DDL)',
  },
  {
    originalPath: '1793580000000-EnableAppWebDesktopClients.ts',
    sha256: '242e9f6670c241156ae913b946948b93de20fb9cee046760e3df70e7878c85c4',
    dml: true,
    note: 'legacy: rewritten R18 to final global model (enable four-end policy matrix)',
  },
  {
    originalPath: '1793590000000-EnableStandardCapForDesktopMobile.ts',
    sha256: '2460883ed6f8670e2c2455eee39bf9259c56bc70524e6d0c9bf3e99c3b2e32b4',
    dml: true,
    note: 'legacy: rewritten R18 to final global model (desktop/mobile require_cap normalization)',
  },
  {
    originalPath: '1793600000000-EnableMiniappWasmCapOpaque.ts',
    sha256: 'fff96e87b48c749ee396fb4dc5e5826223f8aab1ea48a34f17d6dda810a129e6',
    dml: true,
    note: 'legacy: rewritten R18 to final global model (miniapp require_cap normalization)',
  },
  {
    originalPath: '1793610000000-PolicyCenter.ts',
    sha256: 'f027d3e83092f04aaa6d21edf96dc45b59b58344de1f24f6dc03573bcf54d3b7',
    dml: false,
    note: 'Policy Center DDL',
  },
  {
    originalPath: '1793620000000-SessionMaintenanceRetry.ts',
    sha256: '8ebd0b06cb2a58bc32ed8fecddcbf0f65ba12aeac21e36e19e8dad2c94f5cc34',
    dml: false,
    note: 'legacy: rewritten R18 to final global model (session maintenance backfill)',
  },
  {
    originalPath: '1793630000000-PolicyCenterBackfill.ts',
    sha256: '16aee67b51b65d954743958b65076f0eb639bc5abe8900276542967a3f2a4cd3',
    dml: true,
    note: 'legacy: Policy Center app_setting backfill — frozen; new data changes must use data plane/manifest',
  },
  {
    originalPath: '1793640000000-TotpBindUnique.ts',
    sha256: 'f93b15efc454098b76f9025ad5f111fedf92b7cb45a89e449e6024cc9fb648b4',
    dml: true,
    note: 'legacy: dedup before TOTP bind unique index',
  },
]
