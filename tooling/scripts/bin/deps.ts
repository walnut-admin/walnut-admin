#!/usr/bin/env node
/**
 * `pnpm walnut deps` 的 bin：所有逻辑在 `src/deps/flow.ts`，这里只做 CLI 出口的统一映射。
 */
import { main } from '../src/deps/flow.ts'
import { runCli } from '../src/lib/cli.ts'

await runCli(main)
