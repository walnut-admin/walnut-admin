/**
 * ADR 编号 → 站内链接 的静态兜底表（只存 slug；标题 / 状态由 markdown 插件构建时实时扫描 adr/ 目录获取）。
 * 自动增强的 WAdrRef 由 `plugins/doc-interactions.ts` 每次构建实时读盘（不依赖本表，也不会引用已删除的非编号页）。
 * 本表只服务手动 `<WAdrRef code="0055" />` 的 href 兜底；`doc-interactions.test.ts` 校验它与 adr/ 下的编号文件一致。
 */

export const ADR_INDEX_HREF = '/content/adr/'

export const ADR_SLUGS: Readonly<Record<string, string>> = {
  '0001': '0001-package-naming',
  '0002': '0002-dual-mode-consumption',
  '0003': '0003-no-env-defaults',
  '0004': '0004-direct-contract-consumption',
  '0005': '0005-jit-vs-build',
  '0006': '0006-runtime-api-separation',
  '0007': '0007-backend-libs-not-workspace',
  '0008': '0008-unified-versioning-separate-deploy',
  '0009': '0009-ci-quality-gates',
  '0010': '0010-no-ts-project-references',
  '0011': '0011-dependency-governance-release',
  '0012': '0012-toolchain-divergence',
  '0013': '0013-barrel-exports-policy',
  '0014': '0014-eslint-config-strategy',
  '0015': '0015-testing-strategy',
  '0016': '0016-validation-strategy',
  '0017': '0017-package-reorganization',
  '0018': '0018-git-hooks-lefthook',
  '0019': '0019-tsconfig-presets-and-no-mjs',
  '0020': '0020-remove-unplugin-auto-import',
  '0021': '0021-postgresql-migration',
  '0022': '0022-backend-lib-layering-and-composition-roots',
  '0023': '0023-contract-uplift-and-route-parity-gates',
  '0024': '0024-health-probes-liveness-readiness-separation',
  '0025': '0025-cron-single-instance-lock-and-bootstrap-ownership',
  '0026': '0026-shared-sign-raw-across-frontend-and-backend',
  '0027': '0027-data-scope-row-level-six-tier-and-rls',
  '0028': '0028-top-level-tooling-directory',
  '0029': '0029-command-table-and-entry',
  '0030': '0030-admin-build-config-as-tooling-package',
  '0031': '0031-rust-toolchain-migration',
  '0032': '0032-backend-tsconfig-single-source-and-build-assertions',
  '0033': '0033-server-esm-migration',
  '0034': '0034-ui-package-phased-rebuild',
  '0035': '0035-platform-any-purity-admission',
  '0036': '0036-contract-uplift-cipher-uuid-separator',
  '0037': '0037-component-sinking-criteria',
  '0038': '0038-value-conversion-in-component-boundary',
  '0039': '0039-multi-end-client-selection',
  '0040': '0040-desktop-shell-loopback-integration',
  '0041': '0041-http-uplift-to-platform-any',
  '0042': '0042-desktop-quick-login-fixed-port-device-key',
  '0043': '0043-auth-capability-matrix-and-unified-opaque',
  '0044': '0044-native-cap-strategy-and-miniapp-wxwebassembly-gate',
  '0045': '0045-internal-typed-policy-center-evolution',
  '0046': '0046-backend-env-config-governance',
  '0047': '0047-auth-multi-instance-readiness-shared-state',
  '0048': '0048-totp-recovery-replay-and-account-linking-mfa',
  '0049': '0049-desktop-loopback-progressive-enhancement-diagnostics',
  '0050': '0050-database-data-planes-demo-prod-sync',
  '0051': '0051-client-sdk-auth-and-logging-boundaries',
  '0052': '0052-client-business-request-layer-and-business-group',
  '0053': '0053-client-sdk-four-packages-and-session-key-policies',
  '0054': '0054-request-signing-hardening-v2-and-device-proof',
  '0055': '0055-session-p256-v3-request-signing',
  '0056': '0056-device-identity-sdk',
  '0057': '0057-permission-convergence',
  '0058': '0058-package-entrypoints-and-barrel-boundaries',
  '0059': '0059-unified-account-role-permission-and-multiclient-access',
  '0060': '0060-unified-permission-model-migration-boundaries',
  '0061': '0061-response-signing-default-coverage',
}

/** 规范化 1–4 位编号为四位字符串；非编号返回 undefined。 */
export function normalizeAdrCode(input: string | number | null | undefined): string | undefined {
  if (input === null || input === undefined) return undefined
  const digits = String(input)
    .trim()
    .replace(/^ADR[- ]?/i, '')
  if (!/^\d{1,4}$/.test(digits)) return undefined
  return digits.padStart(4, '0')
}

export function getAdrHref(input: string | number | null | undefined): string | undefined {
  const code = normalizeAdrCode(input)
  if (!code) return undefined
  const slug = ADR_SLUGS[code]
  return slug ? `/content/adr/${slug}` : undefined
}
