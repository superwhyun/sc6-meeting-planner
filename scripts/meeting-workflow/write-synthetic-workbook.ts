/**
 * TEST DATA — 합성 Meeting Management 통합문서를 파일로 쓴다(실제 회의 자료 아님).
 *   pnpm exec tsx scripts/meeting-workflow/write-synthetic-workbook.ts <output.xlsx>
 */
import { writeFileSync } from "node:fs"

import { buildWorkbook } from "../../tests/meeting-workflow/fixtures/workbook.ts"

const out = process.argv[2]
if (!out || !out.endsWith(".xlsx")) {
  console.error("usage: write-synthetic-workbook.ts <output.xlsx>")
  process.exit(2)
}
writeFileSync(out, buildWorkbook())
console.log(`wrote TEST DATA workbook: ${out}`)
