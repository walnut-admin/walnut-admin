#!/usr/bin/env node
/**
 * `pnpm walnut` 的入口：仓库级命令的统一门面（命令表在 `src/lib/commands.ts`）。
 *
 * 用法：
 *   pnpm walnut [选项] <命令 id> [<命令 id>…]   按表里的顺序执行选中的命令
 *   pnpm walnut --list                    每行一条「id、分组、说明」
 *   pnpm walnut --json                    整张表的机器可读形态
 *   pnpm walnut --dry-run <id>            只打印将要执行的命令行
 *   pnpm walnut --help                    打印用法
 */
import process from 'node:process'
import { runCli } from '../src/lib/cli.ts'
import { main } from '../src/run/main.ts'

await runCli(() => main(process.argv.slice(2)))
