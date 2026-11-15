import PizZip from "pizzip"

const TABLE_RE = /<w:tbl>(?:(?!<w:tbl>)[\s\S])*?<\/w:tbl>/g
const ROW_RE = /<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g
const CELL_RE = /<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g
const cellText = (cell: string) => Array.from(cell.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g), (m) => m[1]).join("").trim()

/** tcPr의 스키마 순서(tcW, gridSpan 다음)에 vMerge를 넣는다. */
function withVMerge(cell: string, restart: boolean): string {
  const tag = restart ? '<w:vMerge w:val="restart"/>' : "<w:vMerge/>"
  if (!/<w:tcPr>/.test(cell)) return cell.replace(/^(<w:tc(?:\s[^>]*)?>)/, `$1<w:tcPr>${tag}</w:tcPr>`)
  return cell.replace(/<w:tcPr>((?:<w:tcW[^>]*\/>)?(?:<w:gridSpan[^>]*\/>)?)/, `<w:tcPr>$1${tag}`)
}

/** 병합되어 가려지는 칸: 서식(pPr)만 남긴 빈 문단. */
function emptied(cell: string): string {
  const tcPr = cell.match(/<w:tcPr>[\s\S]*?<\/w:tcPr>/)?.[0] ?? ""
  const pPr = cell.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? ""
  const open = cell.match(/^<w:tc(?:\s[^>]*)?>/)![0]
  return `${open}${tcPr}<w:p>${pPr}</w:p></w:tc>`
}

/**
 * 렌더 후 처리: 첫 행에 `header` 제목 칸이 있는 표에서, 그 열의 같은 값이 연속된 칸을 세로로 병합한다
 * (예: 시간표의 Date 열). 병합 정보는 템플릿 엔진으로 표현할 수 없어 렌더 결과에 적용한다.
 */
export function mergeRepeatedColumn(docx: Uint8Array, header: string): { docx: Uint8Array; merged: number } {
  const zip = new PizZip(docx)
  let merged = 0
  const xml = zip.file("word/document.xml")!.asText().replace(TABLE_RE, (table) => {
    const rows: string[] = table.match(ROW_RE) ?? []
    if (rows.length < 3) return table
    const col = (rows[0].match(CELL_RE) ?? []).findIndex((c) => cellText(c) === header)
    if (col < 0) return table
    const cells = rows.map((row) => row.match(CELL_RE) ?? [])
    const out = rows.slice()
    let start = 1
    for (let i = 2; i <= rows.length; i++) {
      const value = cells[start][col] ? cellText(cells[start][col]) : ""
      if (i < rows.length && value && cells[i][col] && cellText(cells[i][col]) === value) continue
      if (i - start > 1) {
        for (let r = start; r < i; r++) {
          const replaced = r === start ? withVMerge(cells[r][col], true) : withVMerge(emptied(cells[r][col]), false)
          let c = 0
          out[r] = rows[r].replace(CELL_RE, (cell) => (c++ === col ? replaced : cell))
        }
        merged += 1
      }
      start = i
    }
    let r = 0
    return table.replace(ROW_RE, () => out[r++])
  })
  if (!merged) return { docx, merged }
  zip.file("word/document.xml", xml)
  return { docx: new Uint8Array(zip.generate({ type: "uint8array", compression: "DEFLATE" })), merged }
}
