import type { AfterPackContext } from 'electron-builder'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { flipFuses, FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses'

/**
 * electron-builder 的 `afterPack` 钩子（P3）：对**已打包的 Electron 可执行文件**烧 Fuses。
 *
 * 为什么必须在 afterPack 里做：Fuses 写在 exe 的哨兵区，只能对最终二进制生效；而 NSIS
 * 安装器会把 `win-unpacked/` 原样收进去 ⇒ 必须在 **pack 之后、生成安装器之前**完成。
 * 钩子由 `build/electron-builder.yml` 的 `afterPack` 指向本文件。
 *
 * 烧制口径（默认拒绝外部注入面；与 `src/main/security.ts` 的「默认拒绝」同向）：
 *   · RunAsNode = false —— 关掉 `ELECTRON_RUN_AS_NODE`，外部脚本不能把壳当 Node 运行时用；
 *   · EnableNodeOptionsEnvironmentVariable = false —— 忽略 `NODE_OPTIONS` / `NODE_EXTRA_CA_CERTS`；
 *   · EnableNodeCliInspectArguments = false —— 忽略 `--inspect*` / SIGUSR1 的调试器入口；
 *   · GrantFileProtocolExtraPrivileges = false —— 本壳不用 `file://` 加载页面（红线），
 *     文件协议的额外特权一并收回；
 *   · OnlyLoadAppFromAsar = true —— 只从 `app.asar` 找应用代码，防止旁路投放同名 app 目录；
 *   · EnableEmbeddedAsarIntegrityValidation = true —— 启动时校验 `app.asar` 完整性
 *     （Electron 45 / Windows 30+ 支持；electron-builder 会把哈希写进 exe 资源）。
 *
 * 钩子同时是**打包输入的自检**：缺 admin dist 或可执行文件时直接让打包失败，而不是产出一个
 * 装完白屏的安装器。
 */

/**
 * `@electron/fuses` 的 FuseState 枚举值（dist/constants：DISABLE = 48 / ENABLE = 49）。
 * 它的类型入口没有 re-export 这个枚举，这里按稳定的哨兵协议写死；读回校验只做等值比较。
 */
const FUSE_STATE_DISABLE = 48
const FUSE_STATE_ENABLE = 49

const EXPECTED_FUSES = [
  [FuseV1Options.RunAsNode, FUSE_STATE_DISABLE, 'ELECTRON_RUN_AS_NODE'],
  [
    FuseV1Options.EnableNodeOptionsEnvironmentVariable,
    FUSE_STATE_DISABLE,
    'NODE_OPTIONS / NODE_EXTRA_CA_CERTS',
  ],
  [FuseV1Options.EnableNodeCliInspectArguments, FUSE_STATE_DISABLE, '--inspect / SIGUSR1'],
  [FuseV1Options.GrantFileProtocolExtraPrivileges, FUSE_STATE_DISABLE, 'file:// 额外特权'],
  [FuseV1Options.OnlyLoadAppFromAsar, FUSE_STATE_ENABLE, '只从 app.asar 加载'],
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FUSE_STATE_ENABLE, 'app.asar 完整性校验'],
] as const

export default async function afterPack(context: AfterPackContext): Promise<void> {
  const { appOutDir, electronPlatformName, packager } = context

  if (electronPlatformName !== 'win32')
    throw new Error(`Fuses 钩子只配置了 Windows 产物，收到 ${electronPlatformName}`)

  // extraResources 的落点是 resources/admin/dist（见 electron-builder.yml）。
  const adminIndex = join(appOutDir, 'resources', 'admin', 'dist', 'index.html')
  if (!existsSync(adminIndex))
    throw new Error(
      `打包产物缺少 admin dist（${adminIndex}）—— 先执行 \`pnpm --filter @walnut/admin build\` 再打包`,
    )

  const executable = join(appOutDir, `${packager.appInfo.productFilename}.exe`)
  if (!existsSync(executable)) throw new Error(`找不到打包后的可执行文件：${executable}`)

  await flipFuses(executable, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  })

  // 读回实际烧写状态：Fuses 的失败模式是「静默保持默认」，不读回来就无法证明生效。
  const wire = await getCurrentFuseWire(executable)
  const wrong = EXPECTED_FUSES.filter(([option, expected]) => wire[option] !== expected)
  if (wrong.length > 0) {
    const detail = wrong
      .map(([option, expected, label]) => `${label}：期望 ${expected}，实际 ${wire[option]}`)
      .join('；')
    throw new Error(`Fuses 烧制后校验失败（${executable}）：${detail}`)
  }

  console.log(
    `[desktop/fuses] 已烧制并校验 ${executable}：${EXPECTED_FUSES.map(([, , label]) => label).join(' / ')}（按预期关闭或开启）`,
  )
}
