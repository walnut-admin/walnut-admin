/** `db-data-plane` 命令主体（bin 只写 `runCli(main)`）。 */
import process from 'node:process'
import { out } from '../../lib/log.ts'
import { parseDataPlaneArgs, usageText } from './args.ts'
import { executeDataPlane } from './run.ts'

export async function main(): Promise<void> {
  const parsed = parseDataPlaneArgs(process.argv.slice(2))
  if (parsed.help) {
    out(usageText())
    return
  }
  await executeDataPlane(process.cwd(), parsed.options)
}
