import PizZip from "pizzip"

/**
 * TEST DATA ONLY — 합성 Meeting Management 통합문서 생성기.
 * 실제 회의·인물·문서번호가 아니며, 모든 이름/링크는 example.invalid·EXAMPLE 표기를 쓴다.
 */

export type FixtureCell = string | number | { date: string } | null
export type FixtureSheet = { name: string; rows: FixtureCell[][] }

export const TEST_CONFIG_ROWS: FixtureCell[][] = [
  ["Meeting", "Title", "TEST DATA - Synthetic WG 7 meeting"],
  ["Meeting", "Venue", "Testville, Exampleland (TEST DATA)"],
  ["Meeting", "Duration", "30 Nov - 04 Dec 2026"],
]

export const WORK_ITEM_HEADER = [
  "Reference",
  "Document title",
  "Current stage",
  "Due Date",
  "2 Year Deadline",
  "Target Date",
  "Acronym",
  "Next Plan",
  "Project Link",
  "OSD",
  "Latest Doc",
  "Project Leaders",
  null,
]

const PREFIX = "Telecommunications and information exchange between systems — "

export const WORK_ITEM_ROWS: FixtureCell[][] = [
  ["ISO/IEC AWI 99901-1", `${PREFIX}Synthetic test protocol (TEST DATA)`, 20.2, { date: "2028-05-01" }, null, { date: "2027-02-15" }, "STP", "WD", "https://example.invalid/project/99901-1", "https://example.invalid/osd/99901-1", "TEST-N1", "Alice EXAMPLE (XA)", "Bob SAMPLE (XB)"],
  ["ISO/IEC AWI TR 99902", `${PREFIX}Synthetic technical report (TEST DATA)`, "AWI", "-", null, "2027-03-01", "STR", "TR", "-", "-", "-", "Carol TESTER (XC)", null],
  ["PWI 99903", "Synthetic preliminary item over deadline (TEST DATA)", "00.00", null, { date: "2026-06-01" }, null, "PWI-OVER", "NP", "-", "-", "-", "Dan PLACEHOLDER (XD)", null],
  ["PWI 99904", "Synthetic preliminary item near deadline (TEST DATA)", "00.00", null, "2027-03-15", null, "PWI-NEAR", "TR or NP", "-", "-", "-", "Eve FIXTURE (XE)", null],
  ["PWI 99905", "Synthetic preliminary item without deadline (TEST DATA)", "00.00", null, null, null, "PWI-NODL", "", "-", "-", "-", null, null],
]

export function defaultSheets(): FixtureSheet[] {
  return [
    { name: "Config", rows: TEST_CONFIG_ROWS },
    { name: "_Work Items", rows: [WORK_ITEM_HEADER, ...WORK_ITEM_ROWS] },
  ]
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

function colName(i: number): string {
  let s = ""
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

function dateSerial(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number)
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000
}

/** 헤더 행 문자열은 sharedStrings로, 나머지 문자열은 inlineStr로 써서 두 경로를 모두 검증한다. */
export function buildWorkbook(sheets: FixtureSheet[] = defaultSheets()): Uint8Array {
  const zip = new PizZip()
  const shared: string[] = []
  const sharedIndex = (s: string) => {
    const i = shared.indexOf(s)
    if (i >= 0) return i
    shared.push(s)
    return shared.length - 1
  }

  sheets.forEach((sheet, si) => {
    const rowsXml = sheet.rows
      .map((row, ri) => {
        const cells = row
          .map((v, ci) => {
            const ref = `${colName(ci)}${ri + 1}`
            if (v === null || v === undefined) return ""
            if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`
            if (typeof v === "object") return `<c r="${ref}" s="1"><v>${dateSerial(v.date)}</v></c>`
            if (ri === 0) return `<c r="${ref}" t="s"><v>${sharedIndex(v)}</v></c>`
            return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`
          })
          .join("")
        return `<row r="${ri + 1}">${cells}</row>`
      })
      .join("")
    zip.file(
      `xl/worksheets/sheet${si + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
    )
  })

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join("")}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
  )
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  )
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join("")}</sheets></workbook>`,
  )
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join("")}<Relationship Id="rId100" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId101" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
  )
  zip.file(
    "xl/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`,
  )
  zip.file(
    "xl/sharedStrings.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared
      .map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`)
      .join("")}</sst>`,
  )
  return zip.generate({ type: "uint8array", compression: "DEFLATE" })
}

/** 열 하나를 뺀 _Work Items 시트. */
export function sheetsWithoutColumn(column: string): FixtureSheet[] {
  const idx = WORK_ITEM_HEADER.indexOf(column)
  const strip = (row: FixtureCell[]) => row.filter((_, i) => i !== idx)
  return [
    { name: "Config", rows: TEST_CONFIG_ROWS },
    { name: "_Work Items", rows: [strip(WORK_ITEM_HEADER), ...WORK_ITEM_ROWS.map(strip)] },
  ]
}

/** 명시 분류 열(Classification)을 추가한 시트. */
export function sheetsWithClassification(values: string[]): FixtureSheet[] {
  return [
    { name: "Config", rows: TEST_CONFIG_ROWS },
    { name: "_Work Items", rows: [["Classification", ...WORK_ITEM_HEADER], ...WORK_ITEM_ROWS.map((r, i) => [values[i] ?? null, ...r])] },
  ]
}
