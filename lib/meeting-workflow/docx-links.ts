import PizZip from "pizzip"

const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const unescapeXml = (s: string) =>
  s.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&")

const URL_RE = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[^\s<>"]*)?$/
const HTTP_URL_RE = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[^\s<>"]*)?$/
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/

const RPR_ORDER = [
  "rStyle",
  "rFonts",
  "b",
  "bCs",
  "i",
  "iCs",
  "caps",
  "smallCaps",
  "strike",
  "dstrike",
  "outline",
  "shadow",
  "emboss",
  "imprint",
  "noProof",
  "snapToGrid",
  "vanish",
  "webHidden",
  "color",
  "spacing",
  "w",
  "kern",
  "position",
  "sz",
  "szCs",
  "highlight",
  "u",
  "effect",
  "bdr",
  "shd",
  "fitText",
  "vertAlign",
  "rtl",
  "cs",
  "em",
  "lang",
  "eastAsianLayout",
  "specVanish",
  "oMath",
]

export type DocLinkEntry = {
  number: string
  url: string
  committee?: string
}

export type CsvAgendaEntry = {
  number: string
  title: string
}

const DOC_NUM_CELL_RE = /^(?:.*?\bN\s*)?(\d+(?:[rR]\d+)?)$/
const NUMBER_HEADERS = ["nnumber", "docnumber", "documentnumber", "docno", "documentno", "문서번호"]

type RelsState = {
  xml: string
  usedIds: Set<string>
  byTarget: Map<string, string>
  counter: number
}

function createRelsState(relsXml: string): RelsState {
  const usedIds = new Set<string>()
  const byTarget = new Map<string, string>()
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const attrs = m[1]
    const id = attrs.match(/\bId="([^"]+)"/)?.[1]
    const target = attrs.match(/\bTarget="([^"]+)"/)?.[1]
    const type = attrs.match(/\bType="([^"]+)"/)?.[1]
    if (id) usedIds.add(id)
    if (id && target && type === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink") {
      byTarget.set(unescapeXml(target), id)
    }
  }
  return { xml: relsXml, usedIds, byTarget, counter: 0 }
}

function ensureHyperlinkRel(state: RelsState, target: string, prefix: string): string {
  const existing = state.byTarget.get(target)
  if (existing) return existing
  let id: string
  do {
    state.counter += 1
    id = `${prefix}${state.counter}`
  } while (state.usedIds.has(id))
  state.usedIds.add(id)
  state.byTarget.set(target, id)
  state.xml = state.xml.replace(
    "</Relationships>",
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(target)}" TargetMode="External"/></Relationships>`,
  )
  return id
}

/**
 * 렌더 후 처리: 지정 문자 스타일(하이퍼링크 스타일)이 적용된 run 중 텍스트가 https URL 또는 이메일인 것을
 * 실제 w:hyperlink로 감싸고 관계(rels)를 새로 추가한다. 템플릿에는 고정 링크 대상이 남지 않는다.
 */
export function linkifyStyledRuns(docx: Uint8Array, styleId: string): { docx: Uint8Array; links: string[] } {
  const zip = new PizZip(docx)
  let xml = zip.file("word/document.xml")!.asText()
  const rels = createRelsState(zip.file("word/_rels/document.xml.rels")!.asText())
  const links: string[] = []
  const styleTag = `<w:rStyle w:val="${styleId}"/>`
  xml = xml.replace(/<w:r>(<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*?<\/w:rPr>)<w:t(?:\s[^>]*)?>([^<]*)<\/w:t><\/w:r>/g, (whole, rPr: string, rawText: string) => {
    if (!rPr.includes(styleTag)) return whole
    const text = unescapeXml(rawText).trim()
    let target: string | null = null
    if (URL_RE.test(text)) target = text
    else if (EMAIL_RE.test(text)) target = `mailto:${text}`
    if (!target) return whole
    const id = ensureHyperlinkRel(rels, target, "rIdMwLink")
    links.push(target)
    return `<w:hyperlink r:id="${id}" w:history="1">${whole}</w:hyperlink>`
  })
  zip.file("word/document.xml", xml)
  zip.file("word/_rels/document.xml.rels", rels.xml)
  return { docx: zip.generate({ type: "uint8array", compression: "DEFLATE" }), links }
}

/** RFC 4180 CSV 파서. BOM·CRLF·따옴표 이스케이프("")를 처리한다. */
export function parseCsvRows(csvText: string): string[][] {
  const src = csvText.replace(/^\uFEFF/, "")
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let inQuotes = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ",") {
      row.push(cell)
      cell = ""
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1
      row.push(cell)
      if (row.some((c) => c.trim() !== "")) rows.push(row)
      row = []
      cell = ""
    } else {
      cell += ch
    }
  }
  row.push(cell)
  if (row.some((c) => c.trim() !== "")) rows.push(row)
  return rows
}

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[\s_-]+/g, "")
}

/**
 * ISO Docs 기고서 목록 CSV에서 문서번호 → URL 매핑을 추출한다.
 * `N number`·`Short URL`(및 선택 `Committee Ref`) 컬럼을 인식한다.
 */
export function extractCsvDocLinks(csvText: string): DocLinkEntry[] {
  const rows = parseCsvRows(csvText)
  if (rows.length < 2) return []
  const headers = rows[0].map(normalizeHeader)
  const numIdx = headers.findIndex((h) => NUMBER_HEADERS.includes(h))
  const urlIdx = headers.findIndex((h) => ["shorturl", "url", "link", "docurl", "documenturl", "링크"].includes(h))
  if (numIdx < 0 || urlIdx < 0) return []
  const committeeIdx = headers.findIndex((h) => ["committeeref", "committee", "wg", "workinggroup"].includes(h))

  const entries: DocLinkEntry[] = []
  const seen = new Set<string>()
  for (const r of rows.slice(1)) {
    const rawNum = (r[numIdx] ?? "").trim()
    const url = (r[urlIdx] ?? "").trim()
    const numMatch = rawNum.match(DOC_NUM_CELL_RE)
    if (!numMatch || !HTTP_URL_RE.test(url)) continue
    const number = numMatch[1]
    const committee = committeeIdx >= 0 ? (r[committeeIdx] ?? "").trim() || undefined : undefined
    const key = `${(committee ?? "").toLowerCase()}::${number.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({ number, url, ...(committee ? { committee } : {}) })
  }
  return entries
}

/**
 * ISO Docs 기고서 목록 CSV에서 시간표 안건 등록용 `(문서번호, 제목)` 목록을 추출한다.
 * `Type` 컬럼이 있으면 Meeting 메타 문서(Agenda, Calling notice 등)를 제외한 기고서를 우선 추출한다.
 */
export function extractCsvAgendaItems(csvText: string, opts?: { group?: string }): CsvAgendaEntry[] {
  const rows = parseCsvRows(csvText)
  if (rows.length < 2) return []
  const headers = rows[0].map(normalizeHeader)
  const numIdx = headers.findIndex((h) => NUMBER_HEADERS.includes(h))
  const titleIdx = headers.findIndex((h) => ["title", "subject", "제목", "안건제목"].includes(h))
  if (numIdx < 0 || titleIdx < 0) return []
  const typeIdx = headers.findIndex((h) => ["type", "doctype", "문서유형"].includes(h))
  const committeeIdx = headers.findIndex((h) => ["committeeref", "committee", "wg", "workinggroup"].includes(h))
  const targetWg = parseCommittee(opts?.group).wg

  const all: Array<{ num: string; title: string; isMeeting: boolean }> = []
  for (const r of rows.slice(1)) {
    if (targetWg && committeeIdx >= 0) {
      const rawCommittee = (r[committeeIdx] ?? "").trim()
      if (rawCommittee) {
        const rowWg = parseCommittee(rawCommittee).wg
        if (rowWg !== targetWg) continue
      }
    }
    const rawNum = (r[numIdx] ?? "").trim()
    const m = rawNum.match(DOC_NUM_CELL_RE)
    const title = (r[titleIdx] ?? "").replace(/\s+/g, " ").trim().slice(0, 500)
    if (!m || !title) continue
    const typeVal = typeIdx >= 0 ? (r[typeIdx] ?? "").trim().toLowerCase() : ""
    all.push({ num: m[1], title, isMeeting: typeVal === "meeting" })
  }
  const nonMeeting = all.filter((x) => !x.isMeeting)
  const chosen = nonMeeting.length > 0 ? nonMeeting : all
  const byNum = new Map<string, CsvAgendaEntry>()
  for (const item of chosen) {
    const key = item.num.toLowerCase()
    if (!byNum.has(key)) byNum.set(key, { number: `N${item.num}`, title: item.title })
  }
  return [...byNum.values()].sort((a, b) => {
    const na = Number(a.number.replace(/^N/i, "").replace(/[^\d].*$/, ""))
    const nb = Number(b.number.replace(/^N/i, "").replace(/[^\d].*$/, ""))
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb
    return a.number.localeCompare(b.number)
  })
}

function detectHyperlinkStyleId(zip: PizZip): string | null {
  const styles = zip.file("word/styles.xml")?.asText()
  if (!styles) return null
  for (const m of styles.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const attrs = m[1]
    const body = m[2]
    if (!/\bw:type="character"/.test(attrs)) continue
    if (!/<w:name\b[^>]*\bw:val="Hyperlink"/.test(body)) continue
    const id = attrs.match(/\bw:styleId="([^"]+)"/)?.[1]
    if (id) return id
  }
  return null
}

function insertRprToken(tokens: { tag: string; xml: string }[], tag: string, xml: string) {
  const order = RPR_ORDER.indexOf(tag)
  const idx = tokens.findIndex((t) => {
    const o = RPR_ORDER.indexOf(t.tag)
    return o >= 0 && order >= 0 && o > order
  })
  if (idx < 0) tokens.push({ tag, xml })
  else tokens.splice(idx, 0, { tag, xml })
}

function parseRprTokens(rPrXml: string | undefined): { tag: string; xml: string }[] {
  const inner = rPrXml ? rPrXml.replace(/^<w:rPr>/, "").replace(/<\/w:rPr>$/, "") : ""
  const tokens: { tag: string; xml: string }[] = []
  for (const m of inner.matchAll(/<w:(\w+)(?:\s[^>]*?)?(?:\/>|>[\s\S]*?<\/w:\1>)/g)) {
    tokens.push({ tag: m[1], xml: m[0] })
  }
  return tokens
}

function buildLinkedRPr(rPrXml: string | undefined, hyperlinkStyleId: string | null): string {
  const tokens = parseRprTokens(rPrXml)
  if (hyperlinkStyleId) {
    // 명시적 검정색(w:color)이 있으면 Hyperlink 문자 스타일의 파란색을 덮어쓰므로 제거한다.
    const filtered = tokens.filter((t) => t.tag !== "rStyle" && t.tag !== "color")
    insertRprToken(filtered, "rStyle", `<w:rStyle w:val="${escapeXml(hyperlinkStyleId)}"/>`)
    return `<w:rPr>${filtered.map((t) => t.xml).join("")}</w:rPr>`
  }
  const filtered = tokens.filter((t) => t.tag !== "color" && t.tag !== "u")
  insertRprToken(filtered, "color", `<w:color w:val="0563C1"/>`)
  insertRprToken(filtered, "u", `<w:u w:val="single"/>`)
  return `<w:rPr>${filtered.map((t) => t.xml).join("")}</w:rPr>`
}

function buildHighlightedRPr(rPrXml: string | undefined): string {
  const filtered = parseRprTokens(rPrXml).filter((t) => t.tag !== "highlight")
  insertRprToken(filtered, "highlight", '<w:highlight w:val="yellow"/>')
  return `<w:rPr>${filtered.map((t) => t.xml).join("")}</w:rPr>`
}

function parseCommittee(committee?: string): { sc?: string; wg?: string } {
  if (!committee) return {}
  return {
    sc: committee.match(/\bSC\s*(\d+)/i)?.[1],
    wg: committee.match(/\bWG\s*(\d+)/i)?.[1],
  }
}

function resolveDocEntry(prefix: string | undefined, num: string, byNumber: Map<string, DocLinkEntry[]>): DocLinkEntry | null {
  const candidates = byNumber.get(num.toLowerCase())
  if (!candidates?.length) return null
  if (!prefix) return candidates[0]
  const pref = parseCommittee(prefix)
  for (const entry of candidates) {
    const ec = parseCommittee(entry.committee)
    if (pref.wg) {
      if (ec.wg && ec.wg !== pref.wg) continue
      if (pref.sc && ec.sc && ec.sc !== pref.sc) continue
      return entry
    }
    if (pref.sc) {
      if (ec.wg) continue
      if (ec.sc && ec.sc !== pref.sc) continue
      return entry
    }
  }
  return null
}

function makeTextRun(rPr: string, text: string): string {
  const spaceAttr = /^\s|\s$/.test(text) ? ' xml:space="preserve"' : ""
  return `<w:r>${rPr}<w:t${spaceAttr}>${escapeXml(text)}</w:t></w:r>`
}

const DOC_REF_RE = /(?<![A-Za-z0-9])((?:(?:ISO\/IEC\s+)?(?:JTC\s*\d+\s*\/\s*)?(?:SC\s*\d+\s*\/\s*)?WG\s*\d+|(?:ISO\/IEC\s+)?(?:JTC\s*\d+\s*\/\s*)?SC\s*\d+)(?:\s*\/\s*|\s+))?N\s*(\d+(?:[rR]\d+)?)(?![A-Za-z0-9])/g

/**
 * 렌더된 DOCX 본문에서 문서번호(예: N579, WG 7 N 590, SC 6/WG 7 N595, SC 6/N1234, WG 7/N612)를 찾아
 * CSV 등 외부 목록의 URL에 해당하는 w:hyperlink를 건다. 기존 w:hyperlink 내부는 건드리지 않는다.
 */
export function linkifyDocNumbers(docx: Uint8Array, entries: DocLinkEntry[]): { docx: Uint8Array; matched: string[] } {
  if (entries.length === 0) return { docx, matched: [] }
  const byNumber = new Map<string, DocLinkEntry[]>()
  for (const entry of entries) {
    const key = entry.number.toLowerCase()
    const list = byNumber.get(key) ?? []
    list.push(entry)
    byNumber.set(key, list)
  }

  const zip = new PizZip(docx)
  const docFile = zip.file("word/document.xml")
  const relsFile = zip.file("word/_rels/document.xml.rels")
  if (!docFile || !relsFile) return { docx, matched: [] }

  const xml = docFile.asText()
  const rels = createRelsState(relsFile.asText())
  const hyperlinkStyleId = detectHyperlinkStyleId(zip)
  const rPrCache = new Map<string, string>()
  const matched: string[] = []

  const parts = xml.split(/(<w:hyperlink\b[\s\S]*?<\/w:hyperlink>)/)
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(/<w:r(?:\s[^>]*)?>(<w:rPr>[\s\S]*?<\/w:rPr>)?<w:t(?:\s[^>]*)?>([^<]*)<\/w:t><\/w:r>/g, (whole, rPr: string | undefined, rawText: string) => {
      const text = unescapeXml(rawText)
      DOC_REF_RE.lastIndex = 0
      const out: string[] = []
      let last = 0
      let changed = false
      for (const m of text.matchAll(DOC_REF_RE)) {
        const idx = m.index ?? 0
        const entry = resolveDocEntry(m[1], m[2], byNumber)
        if (!entry) continue
        changed = true
        if (idx > last) out.push(makeTextRun(rPr ?? "", text.slice(last, idx)))
        const cacheKey = rPr ?? ""
        let linkedRPr = rPrCache.get(cacheKey)
        if (!linkedRPr) {
          linkedRPr = buildLinkedRPr(rPr, hyperlinkStyleId)
          rPrCache.set(cacheKey, linkedRPr)
        }
        const rId = ensureHyperlinkRel(rels, entry.url, "rIdMwDocLink")
        out.push(`<w:hyperlink r:id="${rId}" w:history="1">${makeTextRun(linkedRPr, m[0])}</w:hyperlink>`)
        matched.push(`${m[0]} -> ${entry.url}`)
        last = idx + m[0].length
      }
      if (!changed) return whole
      if (last < text.length) out.push(makeTextRun(rPr ?? "", text.slice(last)))
      return out.join("")
    })
  }

  if (matched.length === 0) return { docx, matched }
  zip.file("word/document.xml", parts.join(""))
  zip.file("word/_rels/document.xml.rels", rels.xml)
  return { docx: zip.generate({ type: "uint8array", compression: "DEFLATE" }), matched }
}

const HIGHLIGHT_SPAN_RE = /(?<!=)==(?!=)((?:(?!==)[\s\S])+?)==(?!=)/g
const AUTO_UNCERTAIN_RE = /\[TBD\]|(?<![A-Za-z0-9_])TBD(?![A-Za-z0-9_])|(?<![A-Za-z0-9])N(?:\d*x{2,}|X{2,})(?![A-Za-z0-9])/g
const AUTO_UNCERTAIN_HINT_RE = /\[TBD\]|(?<![A-Za-z0-9_])TBD(?![A-Za-z0-9_])|(?<![A-Za-z0-9])N(?:\d*x{2,}|X{2,})(?![A-Za-z0-9])/
const SIMPLE_TEXT_RUN_RE = /^<w:r(?:\s[^>]*)?>(<w:rPr>[\s\S]*?<\/w:rPr>)?<w:t(?:\s[^>]*)?>([^<]*)<\/w:t><\/w:r>$/
const SIMPLE_BR_RUN_RE = /^<w:r(?:\s[^>]*)?>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?<w:br(?:\s[^>]*)?\/><\/w:r>$/

type ParagraphToken =
  | { kind: "other"; raw: string; breaksChunk: boolean }
  | { kind: "br"; raw: string }
  | { kind: "text"; raw: string; rPr: string; text: string }

type HighlightSpan = { openStart: number; openEnd: number; closeStart: number; closeEnd: number; text: string }

function collectHighlightSpans(fullText: string): HighlightSpan[] {
  const spans: HighlightSpan[] = []
  if (fullText.includes("==")) {
    HIGHLIGHT_SPAN_RE.lastIndex = 0
    for (const m of fullText.matchAll(HIGHLIGHT_SPAN_RE)) {
      const mStart = m.index ?? 0
      spans.push({ openStart: mStart, openEnd: mStart + 2, closeStart: mStart + 2 + m[1].length, closeEnd: mStart + m[0].length, text: m[1] })
    }
  }
  if (AUTO_UNCERTAIN_HINT_RE.test(fullText)) {
    AUTO_UNCERTAIN_RE.lastIndex = 0
    for (const m of fullText.matchAll(AUTO_UNCERTAIN_RE)) {
      const a = m.index ?? 0
      const b = a + m[0].length
      if (spans.some((sp) => b > sp.openStart && a < sp.closeEnd)) continue
      spans.push({ openStart: a, openEnd: a, closeStart: b, closeEnd: b, text: m[0] })
    }
  }
  spans.sort((a, b) => a.openStart - b.openStart)
  return spans
}

function highlightParagraphXml(pXml: string, highlighted: string[]): string {
  if (!pXml.includes("==") && !AUTO_UNCERTAIN_HINT_RE.test(pXml)) return pXml
  const parts = pXml.split(/(<w:hyperlink\b[\s\S]*?<\/w:hyperlink>)/)
  for (let pIdx = 0; pIdx < parts.length; pIdx += 2) {
    const segXml = parts[pIdx]
    if (!segXml.includes("==") && !AUTO_UNCERTAIN_HINT_RE.test(segXml)) continue
    parts[pIdx] = highlightParagraphSegmentXml(segXml, highlighted)
  }
  return parts.join("")
}

function highlightParagraphSegmentXml(pXml: string, highlighted: string[]): string {
  const tokens: ParagraphToken[] = []
  let last = 0
  for (const m of pXml.matchAll(/<w:r(?:\s[^>]*)?>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g)) {
    const idx = m.index ?? 0
    if (idx > last) {
      const gap = pXml.slice(last, idx)
      tokens.push({ kind: "other", raw: gap, breaksChunk: /<(?:w:fldChar|w:instrText|w:drawing|w:pict|w:object)\b/.test(gap) })
    }
    const runXml = m[0]
    const tm = runXml.match(SIMPLE_TEXT_RUN_RE)
    if (tm) {
      tokens.push({ kind: "text", raw: runXml, rPr: tm[1] ?? "", text: unescapeXml(tm[2]) })
    } else if (SIMPLE_BR_RUN_RE.test(runXml)) {
      tokens.push({ kind: "br", raw: runXml })
    } else {
      tokens.push({ kind: "other", raw: runXml, breaksChunk: true })
    }
    last = idx + runXml.length
  }
  if (last < pXml.length) tokens.push({ kind: "other", raw: pXml.slice(last), breaksChunk: false })

  // Group contiguous text/br tokens (ignoring purely structural wrappers like proofErr/bookmark inside text flow) into chunks.
  const out = tokens.map((t) => t.raw)
  let i = 0
  while (i < tokens.length) {
    if (tokens[i].kind !== "text" && tokens[i].kind !== "br") {
      i += 1
      continue
    }
    const entries: Array<{ tokenIdx: number; kind: "text" | "br"; start: number; end: number; text: string }> = []
    let fullText = ""
    let j = i
    while (j < tokens.length) {
      const tok = tokens[j]
      if (tok.kind === "text") {
        const start = fullText.length
        fullText += tok.text
        entries.push({ tokenIdx: j, kind: "text", start, end: fullText.length, text: tok.text })
      } else if (tok.kind === "br") {
        const start = fullText.length
        fullText += "\n"
        entries.push({ tokenIdx: j, kind: "br", start, end: fullText.length, text: "\n" })
      } else if (tok.breaksChunk) {
        break
      }
      j += 1
    }
    i = j
    const spans = collectHighlightSpans(fullText)
    if (spans.length === 0) continue
    for (const sp of spans) highlighted.push(sp.text)

    for (const entry of entries) {
      if (entry.kind !== "text") continue
      const tok = tokens[entry.tokenIdx]
      if (tok.kind !== "text") continue
      const cuts = new Set<number>([entry.start, entry.end])
      for (const sp of spans) {
        for (const pt of [sp.openStart, sp.openEnd, sp.closeStart, sp.closeEnd]) {
          if (pt > entry.start && pt < entry.end) cuts.add(pt)
        }
      }
      const sortedCuts = [...cuts].sort((a, b) => a - b)
      const rebuilt: string[] = []
      let hlRPr: string | null = null
      for (let k = 0; k < sortedCuts.length - 1; k++) {
        const a = sortedCuts[k]
        const b = sortedCuts[k + 1]
        if (a === b) continue
        const isMarker = spans.some((sp) => (a >= sp.openStart && b <= sp.openEnd) || (a >= sp.closeStart && b <= sp.closeEnd))
        if (isMarker) continue
        const sliceText = entry.text.slice(a - entry.start, b - entry.start)
        const isHighlighted = spans.some((sp) => a >= sp.openEnd && b <= sp.closeStart)
        if (isHighlighted) {
          hlRPr ??= buildHighlightedRPr(tok.rPr || undefined)
          rebuilt.push(makeTextRun(hlRPr, sliceText))
        } else {
          rebuilt.push(makeTextRun(tok.rPr, sliceText))
        }
      }
      out[entry.tokenIdx] = rebuilt.join("")
    }
  }
  return out.join("")
}

/**
 * 렌더된 DOCX에서 `==...==`로 표시된 불분명한 구간을 찾아 마커를 제거하고 Word 형광펜(`<w:highlight w:val="yellow"/>`)을 적용한다.
 */
export function highlightMarkedSpans(docx: Uint8Array): { docx: Uint8Array; highlighted: string[] } {
  const zip = new PizZip(docx)
  const xmlPaths = Object.keys(zip.files).filter((n) => /^word\/(document|(?:header|footer)\d+)\.xml$/.test(n))
  const highlighted: string[] = []
  let changed = false

  for (const xmlPath of xmlPaths) {
    const file = zip.file(xmlPath)
    if (!file) continue
    const xml = file.asText()
    if (!xml.includes("==") && !AUTO_UNCERTAIN_HINT_RE.test(xml)) continue
    const updated = xml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, (pXml) => highlightParagraphXml(pXml, highlighted))
    if (updated !== xml) {
      zip.file(xmlPath, updated)
      changed = true
    }
  }

  if (!changed) return { docx, highlighted: [] }
  return { docx: zip.generate({ type: "uint8array", compression: "DEFLATE" }), highlighted }
}


const W_T_RE = /(<w:t(?:\s[^>]*)?>)([^<]*)(<\/w:t>)/g
const DOUBLE_BRACKET_RE = /\[\[([^[\]\n]{1,200})\]\]/g

/**
 * 템플릿이 "[{{doc_no}}]"처럼 대괄호를 붙이는데 데이터에도 "[SC 6/N123]"이 들어가
 * "[[SC 6/N123]]"이 된 경우 한 겹을 지운다. 텍스트가 여러 run에 나뉘어 있어도 서식은 그대로 둔다.
 */
export function collapseDoubleBrackets(docx: Uint8Array): { docx: Uint8Array; fixed: string[] } {
  const zip = new PizZip(docx)
  const xml = zip.file("word/document.xml")?.asText()
  if (!xml || !xml.includes("[")) return { docx, fixed: [] }
  const fixed: string[] = []
  const out = xml.replace(/<w:p[ >][\s\S]*?<\/w:p>/g, (p) => {
    if (!p.includes("[")) return p
    const nodes = Array.from(p.matchAll(W_T_RE), (m) => ({ index: m.index ?? 0, raw: m[0], open: m[1], text: unescapeXml(m[2]), close: m[3] }))
    const full = nodes.map((n) => n.text).join("")
    const drop = new Set<number>()
    for (const m of full.matchAll(DOUBLE_BRACKET_RE)) {
      const at = m.index ?? 0
      drop.add(at)
      drop.add(at + m[0].length - 1)
      fixed.push(m[1])
    }
    if (drop.size === 0) return p
    let pos = 0
    let result = ""
    let last = 0
    for (const n of nodes) {
      let kept = ""
      for (let i = 0; i < n.text.length; i++) if (!drop.has(pos + i)) kept += n.text[i]
      pos += n.text.length
      result += p.slice(last, n.index) + n.open + escapeXml(kept) + n.close
      last = n.index + n.raw.length
    }
    return result + p.slice(last)
  })
  if (fixed.length === 0) return { docx, fixed }
  zip.file("word/document.xml", out)
  return { docx: zip.generate({ type: "uint8array", compression: "DEFLATE" }), fixed }
}
