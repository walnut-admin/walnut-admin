/**
 * `deps` 入口与 `deps:policy` 共用的选择器 / 精确版本解析。
 *
 * 本仓的 catalog 与例外登记都要求**精确版本**：`^` / `~` / `>=` / `*` / dist-tag 都不是
 * 可接受的输入。把这条判据放在一个纯模块里，CLI 参数与策略门禁才不会各写一套。
 */

/** 精确 semver（含 prerelease / build metadata） */
export const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i

/** npm 包名（含 scoped）；这里不追求完整 npm 词法，只拒绝明显的拼错 / 路径注入 */
const PACKAGE_NAME = /^(?:@\w[\w.-]*\/)?\w[\w.-]*$/

/**
 * pnpm 12.26+ 允许的受 scope 限制名称通配 + 精确版本：
 * `@scope/tool-*@1.2.3`。scope 本身不许通配，名字段必须含 `*`；只用于消费侧的
 * minimumReleaseAgeExclude / trustPolicyExclude，不是新增依赖的合法包名。
 */
const SCOPED_NAME_PATTERN = /^@\w[\w.-]*\/[\w.-]*\*[\w.-]*$/

export interface ExactSelector {
  name: string
  version: string
}

export interface ExactSelectorOptions {
  /** 仅 exclude 列表使用：允许 pnpm 12.26+ 的 @scope/name-*@exact-version 形式。 */
  allowScopedNamePattern?: boolean
}

export function isExactVersion(value: string): boolean {
  return EXACT_VERSION.test(value)
}

/**
 * `<name>@<exact-version>`：命令行 `deps add` / `deps upgrade` 的入参。
 *
 * 用最后一个 `@` 切分（scoped 包名本身以 `@` 开头）；不是范围、不是 tag、不是 `npm:` 别名。
 */
export function parsePackageSpec(spec: string): ExactSelector | null {
  const at = spec.lastIndexOf('@')
  if (at <= 0) return null
  const name = spec.slice(0, at)
  const version = spec.slice(at + 1)
  if (!PACKAGE_NAME.test(name) || !EXACT_VERSION.test(version)) return null
  return { name, version }
}

/**
 * exclude / allowBuilds 的精确选择器：默认仅精确 name@version；开启 allowScopedNamePattern
 * 后接受 pnpm 12.26+ 的 `@scope/name-*@x.y.z`（仍拒绝范围、无版本通配、parent>child）。
 */
export function parseExactSelector(
  selector: string,
  options: ExactSelectorOptions = {},
): ExactSelector | null {
  const trimmed = selector.trim()
  if (trimmed === '' || trimmed.includes('>') || /\s/.test(trimmed)) return null
  const plain = parsePackageSpec(trimmed)
  if (plain !== null || options.allowScopedNamePattern !== true) return plain
  const at = trimmed.lastIndexOf('@')
  if (at <= 0) return null
  const name = trimmed.slice(0, at)
  const version = trimmed.slice(at + 1)
  if (!SCOPED_NAME_PATTERN.test(name) || !EXACT_VERSION.test(version)) return null
  return { name, version }
}
