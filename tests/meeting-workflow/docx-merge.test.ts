import PizZip from "pizzip"
import { describe, expect, it } from "vitest"

import { mergeRepeatedColumn } from "../../lib/meeting-workflow/docx-merge.ts"

const cell = (text: string) => `<w:tc><w:tcPr><w:tcW w:w="1000" w:type="pct"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`
const table = (rows: string[][]) => `<w:tbl><w:tblPr/>${rows.map((r) => `<w:tr>${r.map(cell).join("")}</w:tr>`).join("")}</w:tbl>`
const docx = (body: string) => {
  const zip = new PizZip()
  zip.file("word/document.xml", `<w:document><w:body>${body}</w:body></w:document>`)
  return new Uint8Array(zip.generate({ type: "uint8array" }))
}
const xmlOf = (bytes: Uint8Array) => new PizZip(bytes).file("word/document.xml")!.asText()

describe("mergeRepeatedColumn", () => {
  it("merges consecutive equal cells in the column under the header, including identical rows", () => {
    const plan = table([["Date", "Session", "Group"], ["D1", "AM 1", "WG 7"], ["D1", "AM 1", "WG 7"], ["D1", "PM 1", "WG 7"], ["D2", "AM 1", "WG 7"], ["D3", "AM 1", "WG 7"], ["D3", "AM 2", "WG 7"]])
    const other = table([["No", "Title"], ["1", "Same"], ["1", "Same"]])
    const { docx: out, merged } = mergeRepeatedColumn(docx(other + plan), "Date")
    expect(merged).toBe(2)
    const xml = xmlOf(out)
    expect(xml.startsWith(`<w:document><w:body>${other}`)).toBe(true)
    const rows = Array.from(xml.slice(xml.lastIndexOf("<w:tbl>")).matchAll(/<w:tr>([\s\S]*?)<\/w:tr>/g), (m) => m[1])
    const first = (r: string) => r.match(/<w:tc>[\s\S]*?<\/w:tc>/)![0]
    expect(first(rows[1])).toContain('<w:tcW w:w="1000" w:type="pct"/><w:vMerge w:val="restart"/>')
    expect(first(rows[1])).toContain("D1")
    for (const r of [2, 3, 6]) {
      expect(first(rows[r])).toContain("<w:vMerge/>")
      expect(first(rows[r])).not.toContain("<w:t>")
      expect(first(rows[r])).toContain('<w:jc w:val="center"/>')
    }
    expect(first(rows[4])).not.toContain("vMerge")
    expect(rows[2]).toContain("<w:t>AM 1</w:t>")
    expect(rows[3]).toContain("<w:t>PM 1</w:t>")
  })

  it("leaves documents without the header untouched", () => {
    const input = docx(table([["No", "Title"], ["1", "A"], ["1", "A"]]))
    const { docx: out, merged } = mergeRepeatedColumn(input, "Date")
    expect(merged).toBe(0)
    expect(out).toBe(input)
  })
})
