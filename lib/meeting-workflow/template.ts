import { createHash } from "node:crypto"

export const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex")

export function documentParagraphs(docXml: string): string[] {
  return Array.from(docXml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g), (m) =>
    Array.from(m[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g), (t) => t[1]).join(""),
  )
}

