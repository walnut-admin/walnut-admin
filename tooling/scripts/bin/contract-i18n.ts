#!/usr/bin/env node
/**
 * i18n 生成物 parity 门禁（`apps/api/src/i18n/*` ↔ `libs/types/src/i18n.generated.d.ts` ↔ contract 响应码）。
 *
 * 退出码与输出由 `runCli` 统一（0 通过 / 1 查出违规 / 2 前置条件未满足）—— 见 `src/lib/cli.ts`。
 */
import { main } from '../src/ci/contract-i18n.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
