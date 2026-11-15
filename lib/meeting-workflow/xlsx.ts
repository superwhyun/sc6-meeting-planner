import PizZip from "pizzip"

/**
 * 최소 xlsx(OOXML SpreadsheetML) 읽기기.
 * - 압축 해제 전에 central directory를 직접 읽어 zip bomb·경로 조작·암호화·ZIP64를 거부한다.
 * - 값만 읽는다(수식은 캐시된 값). 매크로(vbaProject.bin) 포함 파일은 거부한다.
 */

export const XLSX_LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxEntries: 2000,
  maxTotalUncompressed: 60 * 1024 * 1024,
  maxEntryUncompressed: 30 * 1024 * 1024,
  maxRatio: 150,
  maxRows: 5000,
  maxCols: 200,
}

export class XlsxError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

export type ZipEntryInfo = { name: string; compressedSize: number; uncompressedSize: number; encrypted: boolean }

export function inspectZipEntries(bytes: Uint8Array): ZipEntryInfo[] {
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new XlsxError("not_zip", "xlsx(zip) 파일 형식이 아닙니다")
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // End of central directory: 뒤에서부터 시그니처 0x06054b50 탐색 (주석 최대 65535바이트)
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new XlsxError("corrupt_zip", "zip 디렉터리를 찾을 수 없습니다")
  const count = view.getUint16(eocd + 10, true)
  const cdSize = view.getUint32(eocd + 12, true)
  const cdOffset = view.getUint32(eocd + 16, true)
  if (count === 0xffff || cdOffset === 0xffffffff) throw new XlsxError("zip64", "ZIP64 형식은 지원하지 않습니다")
  if (count > XLSX_LIMITS.maxEntries) throw new XlsxError("too_many_entries", "zip 항목 수가 너무 많습니다")
  if (cdOffset + cdSize > bytes.length) throw new XlsxError("corrupt_zip", "zip 디렉터리가 손상되었습니다")

  const entries: ZipEntryInfo[] = []
  let p = cdOffset
  let total = 0
  const decoder = new TextDecoder()
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) throw new XlsxError("corrupt_zip", "zip 항목이 손상되었습니다")
    const flags = view.getUint16(p + 8, true)
    const compressedSize = view.getUint32(p + 20, true)
    const uncompressedSize = view.getUint32(p + 24, true)
    const nameLen = view.getUint16(p + 28, true)
    const extraLen = view.getUint16(p + 30, true)
    const commentLen = view.getUint16(p + 32, true)
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen))
    p += 46 + nameLen + extraLen + commentLen

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) throw new XlsxError("zip64", "ZIP64 형식은 지원하지 않습니다")
    if (name.startsWith("/") || name.includes("\\") || /^[a-zA-Z]:/.test(name) || name.split("/").includes("..") || name.includes("\0")) {
      throw new XlsxError("unsafe_path", "zip 내부에 허용되지 않는 경로가 있습니다")
    }
    if (uncompressedSize > XLSX_LIMITS.maxEntryUncompressed) throw new XlsxError("entry_too_large", "압축 해제 크기가 너무 큰 항목이 있습니다")
    if (uncompressedSize > 1024 * 1024 && compressedSize > 0 && uncompressedSize / compressedSize > XLSX_LIMITS.maxRatio) {
      throw new XlsxError("zip_bomb", "압축률이 비정상적으로 높은 항목이 있습니다")
    }
    total += uncompressedSize
    if (total > XLSX_LIMITS.maxTotalUncompressed) throw new XlsxError("too_large_uncompressed", "압축 해제 전체 크기가 너무 큽니다")
    entries.push({ name, compressedSize, uncompressedSize, encrypted: (flags & 1) === 1 })
  }
  if (entries.some((e) => e.encrypted)) throw new XlsxError("encrypted", "암호화된 zip 항목은 지원하지 않습니다")
  return entries
}

export type CellValue = string | number | boolean | { date: string } | null
export type Sheet = { name: string; rows: CellValue[][] }

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e === "amp") return "&"
    if (e === "lt") return "<"
    if (e === "gt") return ">"
    if (e === "quot") return '"'
    if (e === "apos") return "'"
    const code = e.startsWith("#x") ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : ""
  })
}

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`))
  return m ? decodeXml(m[1]) : undefined
}

/** <si>/<is> 안의 텍스트: 발음기호(rPh) 제외, 서식 run(<r>)은 이어붙인다. */
function richText(xml: string): string {
  const withoutPhonetic = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "")
  return Array.from(withoutPhonetic.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g), (m) => decodeXml(m[1])).join("")
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58])

function isDateFormatCode(code: string): boolean {
  const stripped = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "")
  return /[dmy]/i.test(stripped) && !/^general$/i.test(stripped.trim())
}

function serialToIso(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 1) return null
  // 1900 체계: Excel의 1900-02-29 버그 때문에 기준일을 1899-12-30으로 둔다.
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
  const ms = base + Math.floor(serial) * 86_400_000
  const d = new Date(ms)
  if (d.getUTCFullYear() < 1950 || d.getUTCFullYear() > 2200) return null
  return d.toISOString().slice(0, 10)
}

function colIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? ""
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function resolveTarget(target: string): string {
  if (target.startsWith("/")) return target.slice(1)
  const parts = ("xl/" + target).split("/")
  const out: string[] = []
  for (const part of parts) {
    if (part === "..") out.pop()
    else if (part && part !== ".") out.push(part)
  }
  return out.join("/")
}

export function readXlsx(bytes: Uint8Array): Sheet[] {
  if (bytes.length > XLSX_LIMITS.maxBytes) throw new XlsxError("too_large", "파일이 너무 큽니다")
  const entries = inspectZipEntries(bytes)
  const names = new Set(entries.map((e) => e.name))
  if (!names.has("[Content_Types].xml") || !names.has("xl/workbook.xml")) {
    throw new XlsxError("not_xlsx", "Excel 통합문서(xlsx) 구조가 아닙니다")
  }
  if ([...names].some((n) => /vbaProject\.bin$/i.test(n))) throw new XlsxError("macro", "매크로가 포함된 파일은 업로드할 수 없습니다")

  let zip: PizZip
  try {
    zip = new PizZip(bytes)
  } catch {
    throw new XlsxError("corrupt_zip", "zip 파일을 열 수 없습니다")
  }
  const read = (path: string) => zip.file(path)?.asText()

  const workbookXml = read("xl/workbook.xml") ?? ""
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(workbookXml)
  const relsXml = read("xl/_rels/workbook.xml.rels") ?? ""
  const rels = new Map<string, string>()
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id")
    const target = attr(m[0], "Target")
    if (id && target) rels.set(id, resolveTarget(target))
  }

  const shared: string[] = []
  const sstXml = read("xl/sharedStrings.xml")
  if (sstXml) for (const m of sstXml.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(m[1] ? richText(m[1]) : "")

  const dateStyles = new Set<number>()
  const stylesXml = read("xl/styles.xml")
  if (stylesXml) {
    const custom = new Map<number, string>()
    for (const m of stylesXml.matchAll(/<numFmt\b[^>]*>/g)) {
      const id = Number(attr(m[0], "numFmtId"))
      const code = attr(m[0], "formatCode") ?? ""
      custom.set(id, code)
    }
    const cellXfs = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? ""
    let idx = 0
    for (const m of cellXfs.matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)) {
      const fmt = Number(attr(m[0], "numFmtId") ?? "0")
      if (BUILTIN_DATE_FORMATS.has(fmt) || (custom.has(fmt) && isDateFormatCode(custom.get(fmt)!))) dateStyles.add(idx)
      idx++
    }
  }

  const sheets: Sheet[] = []
  for (const m of workbookXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], "name") ?? ""
    const rid = attr(m[0], "r:id")
    const path = rid ? rels.get(rid) : undefined
    const xml = path && names.has(path) ? read(path) : undefined
    if (!xml) {
      sheets.push({ name, rows: [] })
      continue
    }
    const rows: CellValue[][] = []
    for (const rowMatch of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
      const rowAttrs = rowMatch[1] ?? rowMatch[3] ?? ""
      const rNum = Number(rowAttrs.match(/\br="(\d+)"/)?.[1] ?? rows.length + 1)
      if (rNum > XLSX_LIMITS.maxRows) throw new XlsxError("too_many_rows", `행이 너무 많습니다 (최대 ${XLSX_LIMITS.maxRows})`)
      const row: CellValue[] = []
      let nextCol = 0
      for (const c of (rowMatch[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const cAttrs = c[1]
        const ref = cAttrs.match(/\br="([A-Z]+)\d+"/)?.[1]
        const col = ref ? colIndex(ref) : nextCol
        nextCol = col + 1
        if (col >= XLSX_LIMITS.maxCols) continue
        const type = cAttrs.match(/\bt="(\w+)"/)?.[1] ?? "n"
        const style = Number(cAttrs.match(/\bs="(\d+)"/)?.[1] ?? "-1")
        const inner = c[2] ?? ""
        const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1]
        let value: CellValue = null
        if (type === "s" && v !== undefined) value = shared[Number(v)] ?? ""
        else if (type === "inlineStr") value = richText(inner.match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? "")
        else if (type === "str" && v !== undefined) value = decodeXml(v)
        else if (type === "b" && v !== undefined) value = v === "1"
        else if (type === "e") value = null
        else if (v !== undefined) {
          const num = Number(v)
          if (dateStyles.has(style)) {
            const iso = serialToIso(num, date1904)
            value = iso ? { date: iso } : num
          } else value = num
        }
        row[col] = value
      }
      for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = null
      rows[rNum - 1] = row
    }
    for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = []
    sheets.push({ name, rows })
  }
  return sheets
}
