import PizZip from "pizzip"
import { documentParagraphs } from "./template.ts"

export function visibleDocxParagraphs(xml: string): string[] {
  return documentParagraphs(xml).map((text) =>
    text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&"),
  )
}

/** DOCX의 본문(+머리글/바닥글) 텍스트를 문단 단위로 다시 읽는다. XML 엔티티는 복원한다. */
export function docxText(bytes: Uint8Array): string[] {
  const zip = new PizZip(bytes)
  if (!zip.file("word/document.xml")) throw new Error("DOCX 본문이 없습니다")
  const parts = Object.keys(zip.files).filter((n) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(n))
  return parts.flatMap((p) => visibleDocxParagraphs(zip.file(p)!.asText()))
}

