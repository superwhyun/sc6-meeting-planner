import path from "node:path"

import { describe, expect, it } from "vitest"

import { contentDisposition, displayFileName, safeJoin, UnsafePathError } from "../../lib/meeting-workflow/storage.ts"

describe("storage path safety", () => {
  const root = path.join("/srv", "data")
  it.each(["..", "../x", "a/b", "a\\b", "/etc/passwd", "", ".hidden", "a\0b", "x".repeat(200)])("rejects unsafe segment %j", (seg) => {
    expect(() => safeJoin(root, seg)).toThrow(UnsafePathError)
  })
  it("joins safe UUID segments inside the root", () => {
    expect(safeJoin(root, "uploads", "0b5c0d36-6a5b-4e0e-9c64-2d8b2d8a8c1a.xlsx")).toBe(path.join(root, "uploads", "0b5c0d36-6a5b-4e0e-9c64-2d8b2d8a8c1a.xlsx"))
  })
  it("reduces uploaded names to a display-only basename", () => {
    expect(displayFileName("../../etc/passwd.xlsx")).toBe("passwd.xlsx")
    expect(displayFileName("C:\\Users\\x\\file.xlsx")).toBe("file.xlsx")
    expect(displayFileName("a\u0000b\nc.xlsx")).toBe("abc.xlsx")
  })
  it("builds RFC 5987 content-disposition with ASCII fallback", () => {
    expect(contentDisposition("WG7-Draft-Agenda-Nxxx-rev1.docx")).toBe(`attachment; filename="WG7-Draft-Agenda-Nxxx-rev1.docx"; filename*=UTF-8''WG7-Draft-Agenda-Nxxx-rev1.docx`)
    expect(contentDisposition('회의"\r\n.docx')).toMatch(/^attachment; filename="[A-Za-z0-9._ _-]+"; filename\*=UTF-8''/)
  })
})
