/**
 * 历史 migration 冻结账本（**内容 hash + 旧路径**）。
 *
 * 背景：2026-12-18 用户口径 —— migration 只做结构、不新增数据回填 migration；历史已执行 migration
 * 不篡改、暂不改名（后续由 lead 统一改名）。因此本账本按**文件内容 sha256** 认 legacy：即使后续
 * 只改文件名（内容不变）也仍然放行；内容一旦变化就会命中 `legacy-modified` 违规。
 *
 * 新增 migration 不要往这里加！例外必须经评审后在 PR 中显式登记（path + hash + 理由），
 * 且不能是新的数据回填 migration（`lint:db-migrations` 对非 legacy 文件一律拒绝 DML）。
 */
export interface LegacyMigration {
  /** 2026-12-18 冻结时的仓库路径（相对 migrations 目录） */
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
    sha256: '61b610a2f1f319feccc3b87c7492c242526d10dada40c5517ffe2f6f21c2e688',
    dml: true,
    note: 'legacy: multi-client kernel DDL + policy seed rows',
  },
  {
    originalPath: '1793450000000-MultiClientRtUnique.ts',
    sha256: '7fff70f1141126a6084265a347434c3c2d2c26b6fe0c65f14959b567c65a498b',
    dml: false,
    note: 'multi-client unique DDL',
  },
  {
    originalPath: '1793460000000-AuthSchemaDedup.ts',
    sha256: 'e2b1b0459f1c09925e271156b0b6dac269950f868826275efb8ee30c92ddb1e9',
    dml: true,
    note: 'legacy: auth schema dedup before constraints',
  },
  {
    originalPath: '1793470000000-AuthDataCanon.ts',
    sha256: 'a21b00872f86e4b037d48930aa79b1d0b900054d5ffbad31b7ba461ec892db17',
    dml: true,
    note: 'legacy: auth data canonicalization',
  },
  {
    originalPath: '1793480000000-UserDeviceDropLinkType.ts',
    sha256: '1303187e623cd23d72115818e1c144bb5c3c754cad01012ee76259415fcb2885',
    dml: false,
    note: 'drop column DDL',
  },
  {
    originalPath: '1793490000000-AuthWechatMiniapp.ts',
    sha256: '67a3ae893766ec98c39d5a21eb2b2355163f825f7fe407301c89632c206d1f4d',
    dml: true,
    note: 'legacy: wechat miniapp DDL + policy rows',
  },
  {
    originalPath: '1793500000000-AuthClientPolicyManagement.ts',
    sha256: 'ba7748bb98030a69b3a19e93f6a8ae62dfa293d3712ad00bb8cc4564fcfa7e78',
    dml: true,
    note: 'legacy: client policy schema + data rewrite',
  },
  {
    originalPath: '1793510000000-AuthDeviceLogin.ts',
    sha256: '325b244ebc583d40d1e1ce5d3f6b10a66eab90fbf322d6fb02f0a16945d7d96b',
    dml: false,
    note: 'device-login DDL',
  },
  {
    originalPath: '1793520000000-AdminMobileClientType.ts',
    sha256: 'b311965df2b4d8c6231d7f483359b00232ae166d18592257a87825bd1dc92c8b',
    dml: true,
    note: 'legacy: client-type rows DDL-coupled rewrite',
  },
  {
    originalPath: '1793530000000-AuthDeviceKey.ts',
    sha256: 'b1796bdbb6e87dcb9a81ad5f080cf7c34b011ae627670c6d0d292d62a7f06730',
    dml: false,
    note: 'device-key DDL',
  },
  {
    originalPath: '1793540000000-AppPassword.ts',
    sha256: '255a33c773b092b42c6f18e2debb9b87b23ae46496f8e5ae08c737fba5d1ad59',
    dml: true,
    note: 'legacy: app password DDL + policy rows',
  },
  {
    originalPath: '1793550000000-AuthClientPolicyRealm.ts',
    sha256: '18ebd5ac9fe25bc40d6a998b80e393d1ad4544dc7aafbe72df82cb87cf7830a9',
    dml: true,
    note: 'legacy: client policy realm DDL + rewrite',
  },
  {
    originalPath: '1793560000000-DropAdminMobileClient.ts',
    sha256: '5be5ccdf342fc642c93cc4e459f4bd4631fa2b953c71f34c8b7d967ab379f489',
    dml: true,
    note: 'legacy: drop admin-mobile client + row rewrite',
  },
  {
    originalPath: '1793570000000-AuthClientPolicyChannels.ts',
    sha256: 'a997a454a3fd2f516141ef4cc2e945efdc757098f8f12a804634c1414fd1a02d',
    dml: true,
    note: 'legacy: client policy channels DDL + rewrite',
  },
  {
    originalPath: '1793580000000-EnableAppWebDesktopClients.ts',
    sha256: '531974c44f6e874357b802cb5ff84ced84a32a45f6453f861814e52be7cb713f',
    dml: true,
    note: 'legacy: feature gate client rows',
  },
  {
    originalPath: '1793590000000-EnableStandardCapForDesktopMobile.ts',
    sha256: 'a88a32419272dbb96e4cdef5f21334012da410411c17ff75c840d9b0501db17f',
    dml: true,
    note: 'legacy: feature gate client rows',
  },
  {
    originalPath: '1793600000000-EnableMiniappWasmCapOpaque.ts',
    sha256: '7ae5b61a41170dcce33cb0b051258f0ef6aed5c9525e66200554811a13c0a064',
    dml: true,
    note: 'legacy: feature gate client rows',
  },
  {
    originalPath: '1793610000000-PolicyCenter.ts',
    sha256: 'f027d3e83092f04aaa6d21edf96dc45b59b58344de1f24f6dc03573bcf54d3b7',
    dml: false,
    note: 'Policy Center DDL',
  },
  {
    originalPath: '1793620000000-SessionMaintenanceRetry.ts',
    sha256: '9c9cefb27180bedae82e5f5831ab5425fd0d3715681cef10137e6284b4fa4bec',
    dml: false,
    note: 'session maintenance DDL',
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
