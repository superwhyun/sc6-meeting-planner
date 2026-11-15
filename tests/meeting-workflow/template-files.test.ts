import { readFileSync } from "node:fs"

import PizZip from "pizzip"
import { describe, expect, it } from "vitest"

import { loadRegistry } from "../../lib/meeting-workflow/template-registry.ts"

/** Word는 LibreOffice와 달리 깨진 XML이나 순서가 틀린 서식 요소가 있으면 파일을 열지 않는다. */
function xmlProblems(xml: string): string[] {
  const problems: string[] = []
  const bad = xml.match(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9A-Fa-f]+);)/g)
  if (bad) problems.push(`unescaped & x${bad.length}`)
  const stack: string[] = []
  for (const [tag, close, name, self] of xml.matchAll(/<(\/?)([A-Za-z][\w:.-]*)(?:\s[^<>]*?)?(\/?)>/g)) {
    if (tag.startsWith("<?")) continue
    if (self) continue
    if (!close) stack.push(name)
    else if (stack.pop() !== name) { problems.push(`mismatched </${name}>`); break }
  }
  if (stack.length) problems.push(`unclosed <${stack.at(-1)}>`)
  return problems
}

const RPR_ORDER = ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath"]

describe("registered template files open in Word", () => {
  for (const t of loadRegistry(process.cwd()).templates) {
    it(`${t.file}: well-formed XML and schema-ordered run properties`, () => {
      const zip = new PizZip(readFileSync(t.file))
      for (const name of Object.keys(zip.files).filter((n) => /\.(xml|rels)$/.test(n))) expect(xmlProblems(zip.file(name)!.asText()), name).toEqual([])
      const doc = zip.file("word/document.xml")!.asText()
      const misordered = Array.from(doc.matchAll(/<w:rPr>(.*?)<\/w:rPr>/g), (m) => Array.from(m[1].matchAll(/<w:(\w+)/g), (n) => RPR_ORDER.indexOf(n[1])).filter((i) => i >= 0))
        .filter((idx) => idx.some((v, i) => i > 0 && v < idx[i - 1]))
      expect(misordered).toEqual([])
    })
  }
})
