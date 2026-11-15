/** TEST DATA 기고 목록 엑셀 생성: pnpm exec tsx scripts/meeting-workflow/write-synthetic-contributions.ts <out.xlsx> */
import { writeFileSync } from "node:fs"

import { buildContributionsWorkbook } from "../../tests/meeting-workflow/fixtures/contributions-workbook.ts"

const out = process.argv[2]
if (!out) {
  console.error("출력 경로가 필요합니다")
  process.exit(2)
}
writeFileSync(out, buildContributionsWorkbook())
console.log(out)
