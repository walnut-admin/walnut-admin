#!/usr/bin/env node
/**
 * UI 目录组各子包的层内禁止面（@/ 别名 / vue-i18n / 模板 $t / @walnut/ui/src 深路径）。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/check-ui-layers.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
