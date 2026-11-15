import PizZip from "pizzip"

/**
 * 업로드한 xlsx에서 값이 없는 행을 지운다. 구글 시트 내보내기는 서식 때문에 시트마다 ~1000행이 잡혀
 * 읽는 쪽(Hermes)이 빈 행까지 처리하게 되므로, 저장 전에 정리한다. 값이 있는 행의 번호·내용·서식은 그대로 둔다.
 */

const ROW_RE = /<row\b[^>]*\/>|<row\b[^>]*>[\s\S]*?<\/row>/g

/** 셀에 값이 있는가: 비어 있지 않은 <v> 또는 인라인 문자열(<is>…<t>…</t>). */
function hasValue(row: string): boolean {
  return /<v>[^<]+<\/v>/.test(row) || /<is>[\s\S]*?<t(?:\s[^>]*)?>[^<]+<\/t>/.test(row)
}

function colLetters(n: number): string {
  let s = ""
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s
  return s
}

export function trimSheetXml(xml: string): { xml: string; removed: number } {
  let removed = 0
  let lastRow = 0
  let lastCol = 0
  const out = xml.replace(ROW_RE, (row) => {
    if (!hasValue(row)) {
      removed += 1
      return ""
    }
    lastRow = Math.max(lastRow, Number(row.match(/<row\b[^>]*\sr="(\d+)"/)?.[1] ?? 0))
    for (const m of row.matchAll(/<c\b[^>]*\sr="([A-Z]+)\d+"[^>]*>[\s\S]*?<\/c>/g)) {
      if (!hasValue(m[0])) continue
      let n = 0
      for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64)
      lastCol = Math.max(lastCol, n)
    }
    return row
  })
  if (!removed) return { xml, removed }
  const ref = lastRow && lastCol ? `A1:${colLetters(lastCol)}${lastRow}` : "A1"
  return { xml: out.replace(/<dimension\b[^>]*\/>/, `<dimension ref="${ref}"/>`), removed }
}

/** 시트 XML마다 빈 행을 지운 xlsx. 지울 행이 없으면 원본 바이트 그대로. */
export function trimXlsx(bytes: Uint8Array): { bytes: Uint8Array; removed: number } {
  const zip = new PizZip(bytes)
  let removed = 0
  for (const name of Object.keys(zip.files).filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n))) {
    const result = trimSheetXml(zip.file(name)!.asText())
    if (!result.removed) continue
    zip.file(name, result.xml)
    removed += result.removed
  }
  if (!removed) return { bytes, removed }
  return { bytes: new Uint8Array(zip.generate({ type: "uint8array", compression: "DEFLATE" })), removed }
}
