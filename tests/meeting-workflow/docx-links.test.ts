import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

import PizZip from "pizzip"
import { describe, expect, it } from "vitest"

import { POST as agendaSyncPost } from "../../app/api/meetings/[meetingId]/agenda-sync/route.ts"
import { POST as inputsPost } from "../../app/api/meetings/[meetingId]/inputs/route.ts"
import { collapseDoubleBrackets, extractCsvAgendaItems, extractCsvDocLinks, highlightMarkedSpans, linkifyDocNumbers } from "../../lib/meeting-workflow/docx-links.ts"
import { finalizeDocx } from "../../lib/meeting-workflow/filldoc-cli.ts"
import { buildInstructions, TASK_PROMPTS } from "../../lib/meeting-workflow/agent/prompt.ts"
import { createMeeting, getMeeting } from "../../lib/meeting-workflow/service.ts"
import type { HermesClient } from "../../lib/meeting-workflow/agent/hermes.ts"
import { addInput, artifactFile, createJob, getJob, processNextJob } from "../../lib/meeting-workflow/agent/jobs.ts"
import { parseRunInput } from "./hermes-double.ts"
import { ctx, freshDataDir, req, TEST_MEETING } from "./helpers.ts"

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

function xmlProblems(xml: string): string[] {
  const problems: string[] = []
  const bad = xml.match(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9A-Fa-f]+);)/g)
  if (bad) problems.push(`unescaped & x${bad.length}`)
  const stack: string[] = []
  for (const [tag, close, name, self] of xml.matchAll(/<(\/?)([A-Za-z][\w:.-]*)(?:\s[^<>]*?)?(\/?)>/g)) {
    if (tag.startsWith("<?")) continue
    if (self) continue
    if (!close) stack.push(name)
    else if (stack.pop() !== name) {
      problems.push(`mismatched </${name}>`)
      break
    }
  }
  if (stack.length) problems.push(`unclosed <${stack.at(-1)}>`)
  return problems
}

function makeDocxFromAgendaTemplate(paragraphsXml: string, opts: { dropHyperlinkStyle?: boolean } = {}): Uint8Array {
  const zip = new PizZip(readFileSync(path.join(process.cwd(), "template/meeting-workflow/template-final-agenda-sc6-wg7.docx")))
  const doc = zip.file("word/document.xml")!.asText()
  const updated = doc.replace(/<w:body>[\s\S]*?<w:sectPr/, `<w:body>${paragraphsXml}<w:sectPr`)
  zip.file("word/document.xml", updated)
  if (opts.dropHyperlinkStyle) {
    const styles = zip.file("word/styles.xml")!.asText().replace(/<w:style\b[^>]*w:styleId="a5"[\s\S]*?<\/w:style>/, "")
    zip.file("word/styles.xml", styles)
  }
  return zip.generate({ type: "uint8array" })
}

describe("CSV document link extraction", () => {
  it("parses RFC 4180 CSV with BOM, CRLF, quoted commas/newlines, and N-number normalization", () => {
    const csv = [
      '\uFEFFCommittee Ref,Status,"N number",Title,"Short URL"',
      '"ISO/IEC JTC 1/SC 6/WG 7",Published,579,"Study Report, part 1",https://sd.iso.org/documents/open/doc-579',
      '"ISO/IEC JTC 1/SC 6/WG 7",Published,"N 590","Liaison\nwith line break",https://sd.iso.org/documents/open/doc-590',
      '"ISO/IEC JTC 1/SC 6/WG 7",Draft,595,Proposal,https://sd.iso.org/documents/open/doc-595',
      '"ISO/IEC JTC 1/SC 6/WG 7",Draft,,Missing Number,https://sd.iso.org/documents/open/ignored',
      '"ISO/IEC JTC 1/SC 6/WG 7",Draft,599,Unsafe URL,javascript:alert(1)',
    ].join("\r\n")

    expect(extractCsvDocLinks(csv)).toEqual([
      { number: "579", url: "https://sd.iso.org/documents/open/doc-579", committee: "ISO/IEC JTC 1/SC 6/WG 7" },
      { number: "590", url: "https://sd.iso.org/documents/open/doc-590", committee: "ISO/IEC JTC 1/SC 6/WG 7" },
      { number: "595", url: "https://sd.iso.org/documents/open/doc-595", committee: "ISO/IEC JTC 1/SC 6/WG 7" },
    ])
  })
})

describe("linkifyDocNumbers", () => {
  const entries = [
    { number: "579", url: "https://sd.iso.org/documents/open/doc-579", committee: "ISO/IEC JTC 1/SC 6/WG 7" },
    { number: "590", url: "https://sd.iso.org/documents/open/doc-590", committee: "ISO/IEC JTC 1/SC 6/WG 7" },
    { number: "595", url: "https://sd.iso.org/documents/open/doc-595", committee: "ISO/IEC JTC 1/SC 6/WG 7" },
    { number: "597", url: "https://sd.iso.org/documents/open/doc-597", committee: "ISO/IEC JTC 1/SC 6/WG 7" },
  ]

  it("links single and multiple doc references inside runs, reuses rels, and respects OOXML rPr order", () => {
    const rPr = `<w:rPr><w:rFonts w:ascii="Cambria" w:hAnsi="Cambria"/><w:color w:val="000000" w:themeColor="text1"/><w:sz w:val="20"/></w:rPr>`
    const body = [
      `<w:p><w:r>${rPr}<w:t xml:space="preserve">N579: Report &amp; WG 1 N 590 (unmatched committee) and SC 6 N590</w:t></w:r></w:p>`,
      `<w:p><w:r>${rPr}<w:t xml:space="preserve">N597: Comments on WG 7 N 590 and SC 6/WG 7 N595 &amp; N 579</w:t></w:r></w:p>`,
      `<w:p><w:r>${rPr}<w:t xml:space="preserve">PWI 25520 and N57 must not match</w:t></w:r></w:p>`,
      `<w:p><w:hyperlink r:id="rIdExisting" w:history="1"><w:r>${rPr}<w:t>N595</w:t></w:r></w:hyperlink></w:p>`,
    ].join("")

    const { docx, matched } = linkifyDocNumbers(makeDocxFromAgendaTemplate(body), entries)
    expect(matched).toEqual([
      "N579 -> https://sd.iso.org/documents/open/doc-579",
      "N597 -> https://sd.iso.org/documents/open/doc-597",
      "WG 7 N 590 -> https://sd.iso.org/documents/open/doc-590",
      "SC 6/WG 7 N595 -> https://sd.iso.org/documents/open/doc-595",
      "N 579 -> https://sd.iso.org/documents/open/doc-579",
    ])

    const zip = new PizZip(docx)
    for (const name of Object.keys(zip.files).filter((n) => /\.(xml|rels)$/.test(n))) {
      expect(xmlProblems(zip.file(name)!.asText()), name).toEqual([])
    }
    const xml = zip.file("word/document.xml")!.asText()
    const rels = zip.file("word/_rels/document.xml.rels")!.asText()

    // URL deduplicated in rels (N579 appears twice, only one Relationship row for doc-579)
    expect(rels.match(/doc-579/g)?.length).toBe(1)
    expect(rels).toContain('Target="https://sd.iso.org/documents/open/doc-590"')
    expect(rels).toContain('Target="https://sd.iso.org/documents/open/doc-595"')
    expect(rels).toContain('Target="https://sd.iso.org/documents/open/doc-597"')

    // Hyperlink style "a5" applied without overriding explicit black w:color
    const hyperlinks = xml.match(/<w:hyperlink r:id="rIdMwDocLink\d+" w:history="1">[\s\S]*?<\/w:hyperlink>/g) ?? []
    expect(hyperlinks).toHaveLength(5)
    for (const linkXml of hyperlinks) {
      expect(linkXml).toContain('<w:rStyle w:val="a5"/>')
      expect(linkXml).not.toContain('w:val="000000"')
    }
    // Existing hyperlink untouched
    expect(xml).toContain('<w:hyperlink r:id="rIdExisting" w:history="1">')

    // All rPr elements conform to OOXML RPR_ORDER
    const misordered = Array.from(xml.matchAll(/<w:rPr>(.*?)<\/w:rPr>/g), (m) =>
      Array.from(m[1].matchAll(/<w:(\w+)/g), (n) => RPR_ORDER.indexOf(n[1])).filter((i) => i >= 0),
    ).filter((idx) => idx.some((v, i) => i > 0 && v < idx[i - 1]))
    expect(misordered).toEqual([])
  })

  it("resolves slash-style committee prefixes like [SC 6/N1234] and [WG 7/N612] to the right list", () => {
    const mixed = [
      { number: "612", url: "https://sd.iso.org/documents/open/wg7-612", committee: "ISO/IEC JTC 1/SC 6/WG 7" },
      { number: "612", url: "https://sd.iso.org/documents/open/sc6-612", committee: "ISO/IEC JTC 1/SC 6" },
    ]
    const body = [
      `<w:p><w:r><w:t xml:space="preserve">[SC 6/N612] Summary of voting</w:t></w:r></w:p>`,
      `<w:p><w:r><w:t xml:space="preserve">[WG 7/N612] Convenor report</w:t></w:r></w:p>`,
    ].join("")
    const { matched } = linkifyDocNumbers(makeDocxFromAgendaTemplate(body), mixed)
    expect(matched).toEqual([
      "SC 6/N612 -> https://sd.iso.org/documents/open/sc6-612",
      "WG 7/N612 -> https://sd.iso.org/documents/open/wg7-612",
    ])
  })

  it("falls back to blue single-underline formatting when styles.xml has no Hyperlink character style", () => {
    const rPr = `<w:rPr><w:rFonts w:ascii="Cambria" w:hAnsi="Cambria"/><w:b/><w:color w:val="000000"/><w:sz w:val="20"/></w:rPr>`
    const body = `<w:p><w:r>${rPr}<w:t>N579: Study report</w:t></w:r></w:p>`
    const base = makeDocxFromAgendaTemplate(body, { dropHyperlinkStyle: true })
    const { docx, matched } = linkifyDocNumbers(base, entries)
    expect(matched).toHaveLength(1)

    const xml = new PizZip(docx).file("word/document.xml")!.asText()
    const link = xml.match(/<w:hyperlink r:id="rIdMwDocLink1" w:history="1">[\s\S]*?<\/w:hyperlink>/)?.[0] ?? ""
    expect(link).toContain('<w:color w:val="0563C1"/>')
    expect(link).toContain('<w:u w:val="single"/>')
    expect(link).not.toContain('w:val="000000"')

    const misordered = Array.from(xml.matchAll(/<w:rPr>(.*?)<\/w:rPr>/g), (m) =>
      Array.from(m[1].matchAll(/<w:(\w+)/g), (n) => RPR_ORDER.indexOf(n[1])).filter((i) => i >= 0),
    ).filter((idx) => idx.some((v, i) => i > 0 && v < idx[i - 1]))
    expect(misordered).toEqual([])
  })
})

describe("finalizeDocx & registerArtifacts CSV linkification", () => {
  it("finalizeDocx applies docLinks cleanly", () => {
    const body = `<w:p><w:r><w:t>N579: Contribution</w:t></w:r></w:p>`
    const out = finalizeDocx(makeDocxFromAgendaTemplate(body), {
      docLinks: [{ number: "579", url: "https://sd.iso.org/documents/open/doc-579" }],
    })
    const xml = new PizZip(out).file("word/document.xml")!.asText()
    expect(xml).toContain('<w:hyperlink r:id="rIdMwDocLink1" w:history="1">')
  })

  it("processNextJob automatically links doc numbers from attached CSV inputs when registering output docx", async () => {
    freshDataDir()
    const meeting = createMeeting(TEST_MEETING)
    const csvBytes = new TextEncoder().encode(
      "Committee Ref,Status,N number,Title,Short URL\nISO/IEC JTC 1/SC 6/WG 7,Published,579,Test Doc,https://sd.iso.org/documents/open/doc-579\n",
    )
    const csvInput = addInput(meeting.id, "contributions.csv", csvBytes)
    const scInput = addInput(meeting.id, "sc-list.csv", new TextEncoder().encode("Committee Ref,Status,N number,Title,Short URL\nISO/IEC JTC 1/SC 6,Published,18900,SC Doc,https://sd.iso.org/documents/open/doc-18900\n"))
    const { job } = createJob(meeting.id, { task: "final_agenda", inputIds: [csvInput.id, scInput.id] })

    const fakeDocx = makeDocxFromAgendaTemplate(`<w:p><w:r><w:t>N579: Test Doc</w:t></w:r></w:p>`)
    const client = {
      baseUrl: "http://127.0.0.1:1",
      async createRun({ input }: { input: string }) {
        const req = parseRunInput(input)
        writeFileSync(path.join(req.outputDir, "final-agenda.docx"), fakeDocx)
        return { runId: "r1", replayed: false }
      },
      async getRun() {
        return {
          run_id: "r1",
          status: "completed",
          output: JSON.stringify({
            status: "completed",
            summary_ko: "ok",
            outputs: [{ output_name: "final-agenda.docx", template_id: "final-agenda-sc6-wg7-v1" }],
            clarifications: [],
            confirmed_facts: [],
            assumptions: [],
            unplaced_items: [],
          }),
        }
      },
      async stopRun() {},
    } as unknown as HermesClient

    const processedId = await processNextJob({ client, workerId: "w1", pollMs: 1, sleep: async () => {} })
    expect(processedId).toBe(job.id)
    const updatedJob = getJob(meeting.id, job.id)
    expect(updatedJob.status, updatedJob.error ?? "").toBe("succeeded")
    expect(updatedJob.artifacts).toHaveLength(1)

    const { bytes } = artifactFile(meeting.id, updatedJob.artifacts[0].id)
    const zip = new PizZip(bytes)
    expect(zip.file("word/document.xml")!.asText()).toContain('<w:hyperlink r:id="rIdMwDocLink1" w:history="1">')
    expect(zip.file("word/_rels/document.xml.rels")!.asText()).toContain('Target="https://sd.iso.org/documents/open/doc-579"')
  })
})

describe("CSV agenda item registration & sync", () => {
  it("extracts contributions excluding Meeting meta rows when General rows exist, sorted ascending", () => {
    const csv = [
      "Committee Ref,Status,N number,Title,Short URL,Type",
      "SC 6/WG 7,Available,601,Agreed Agenda,https://sd.iso.org/documents/open/601,Meeting",
      "SC 6/WG 7,Available,600,Study Report on FN2.0,https://sd.iso.org/documents/open/600,General",
      "SC 6/WG 7,Available,579,Initial WD 25505-2,https://sd.iso.org/documents/open/579,General",
    ].join("\n")

    expect(extractCsvAgendaItems(csv)).toEqual([
      { number: "N579", title: "Initial WD 25505-2" },
      { number: "N600", title: "Study Report on FN2.0" },
    ])
  })

  it("uploads CSV to register agenda items, preserves existing IDs on re-upload, and supports agenda-sync", async () => {
    freshDataDir()
    const meeting = createMeeting(TEST_MEETING)

    const csv1 = new File(
      [
        "Committee Ref,Status,N number,Title,Short URL,Type\n" +
          "SC 6/WG 7,Available,590,Initial draft TR 24988,https://sd.iso.org/documents/open/590,General\n" +
          "SC 6/WG 7,Available,579,Initial WD 25505-2,https://sd.iso.org/documents/open/579,General\n",
      ],
      "contrib-1.csv",
      { type: "text/csv" },
    )
    const form1 = new FormData()
    form1.append("files", csv1)
    const res1 = await inputsPost(req(`/api/meetings/${meeting.id}/inputs`, { method: "POST", form: form1 }), ctx({ meetingId: meeting.id }))
    expect(res1.status).toBe(201)
    const body1 = await res1.json()
    expect(body1.agendaSync).toEqual({ addedCount: 2, updatedCount: 0 })
    expect(body1.meeting.agendaItems.map((i: { number: string; title: string }) => `${i.number}:${i.title}`)).toEqual([
      "N579:Initial WD 25505-2",
      "N590:Initial draft TR 24988",
    ])
    const originalId579 = body1.meeting.agendaItems[0].id

    const csv2 = new File(
      [
        "Committee Ref,Status,N number,Title,Short URL,Type\n" +
          "SC 6/WG 7,Available,579,Updated WD 25505-2,https://sd.iso.org/documents/open/579,General\n" +
          "SC 6/WG 7,Available,595,EV-Charger NWIP,https://sd.iso.org/documents/open/595,General\n",
      ],
      "contrib-2.csv",
      { type: "text/csv" },
    )
    const form2 = new FormData()
    form2.append("files", csv2)
    const res2 = await inputsPost(req(`/api/meetings/${meeting.id}/inputs`, { method: "POST", form: form2 }), ctx({ meetingId: meeting.id }))
    expect(res2.status).toBe(201)
    const body2 = await res2.json()
    expect(body2.agendaSync).toEqual({ addedCount: 1, updatedCount: 1 })
    const saved = getMeeting(meeting.id)
    expect(saved.agendaItems).toHaveLength(3)
    expect(saved.agendaItems[0]).toEqual({ id: originalId579, number: "N579", title: "Updated WD 25505-2" })

    const syncRes = await agendaSyncPost(req(`/api/meetings/${meeting.id}/agenda-sync`, { method: "POST", body: {} }), ctx({ meetingId: meeting.id }))
    expect(syncRes.status).toBe(200)
    const syncBody = await syncRes.json()
    expect(syncBody.items).toHaveLength(3)
  })
})

describe("highlightMarkedSpans & no-question highlight prompts", () => {
  it("converts ==...== spans (including multiline across w:br) to yellow Word highlight while ignoring ==== dividers", () => {
    const body = [
      `<w:p><w:r><w:rPr><w:b/><w:sz w:val="20"/></w:rPr><w:t>Venue: ==TBD== and link ==Zoom link== ====</w:t></w:r></w:p>`,
      `<w:p><w:r><w:t>==Line 1</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>Line 2==</w:t></w:r></w:p>`,
    ].join("")

    const { docx, highlighted } = highlightMarkedSpans(makeDocxFromAgendaTemplate(body))
    expect(highlighted).toEqual(["TBD", "Zoom link", "Line 1\nLine 2"])

    const docXml = new PizZip(docx).file("word/document.xml")!.asText()
    expect(xmlProblems(docXml)).toEqual([])
    expect(docXml).not.toContain("==TBD==")
    expect(docXml).toContain("====")
    expect(docXml).toContain('<w:highlight w:val="yellow"/>')

    for (const m of docXml.matchAll(/<w:rPr>([\s\S]*?)<\/w:rPr>/g)) {
      const tags = [...m[1].matchAll(/<w:(\w+)/g)].map((x) => x[1])
      const orders = tags.map((t) => RPR_ORDER.indexOf(t)).filter((idx) => idx >= 0)
      expect(orders).toEqual([...orders].sort((a, b) => a - b))
    }
  })

  it("finalizeDocx applies yellow highlight AND hyperlink together on ==N579: ...==", () => {
    const body = `<w:p><w:r><w:rPr><w:color w:val="000000"/><w:sz w:val="20"/></w:rPr><w:t>==N579: Uncertain placement==</w:t></w:r></w:p>`
    const out = finalizeDocx(makeDocxFromAgendaTemplate(body), {
      docLinks: [{ number: "579", url: "https://sd.iso.org/documents/open/doc-579" }],
    })
    const docXml = new PizZip(out).file("word/document.xml")!.asText()
    expect(xmlProblems(docXml)).toEqual([])
    expect(docXml).not.toContain("==")
    expect(docXml).toContain("<w:hyperlink ")
    expect(docXml).toContain('<w:highlight w:val="yellow"/>')
    expect(docXml).toContain("N579")
    expect(docXml).toContain(": Uncertain placement")
  })

  it("preserves fallback formatting and only pauses Final Agenda for essential scheduling details", () => {
    const instructions = buildInstructions()
    expect(instructions).toContain("==...==")
    expect(instructions).toContain("highlight")
    expect(instructions).toContain("Do NOT overwrite those template-specified defaults with `==TBD==`")
    expect(instructions).toContain("do NOT call `vision_analyze`")
    expect(instructions).toContain("without pausing for clarification")
    expect(buildInstructions("final_agenda")).toContain('status "needs_clarification"')
    expect(buildInstructions("final_agenda")).toContain("has no template default")
    expect(buildInstructions("final_agenda")).toContain("If the user confirms a value is undecided")
    for (const task of ["calling_notice", "draft_agenda", "final_agenda", "draft_recommendations", "draft_resolutions", "meeting_minutes"] as const) {
      expect(TASK_PROMPTS[task]).toContain("형광색")
      expect(TASK_PROMPTS[task]).not.toContain("질문해 주세요")
      expect(TASK_PROMPTS[task]).not.toContain("질문하세요")
    }
    expect(TASK_PROMPTS.draft_agenda).toContain("filldoc extract-doc")
    expect(TASK_PROMPTS.final_agenda).toContain("filldoc extract-doc")
    expect(TASK_PROMPTS.draft_recommendations).toContain("filldoc extract-doc")
    expect(TASK_PROMPTS.draft_resolutions).toContain("filldoc extract-doc")
  })

  it("auto-highlights bare TBD, [TBD], and Nxxx placeholders across non-agenda documents without touching existing hyperlinks", () => {
    const body = [
      `<w:p><w:r><w:t>Doc: SC 6/WG 7 Nxxx, Target: N5xx, Status: [TBD], Owner: TBD (Next week N579)</w:t></w:r></w:p>`,
      `<w:p><w:hyperlink r:id="rId1"><w:r><w:t>https://example.com/TBD</w:t></w:r></w:hyperlink></w:p>`,
    ].join("")
    const { docx, highlighted } = highlightMarkedSpans(makeDocxFromAgendaTemplate(body))
    expect(highlighted).toEqual(["Nxxx", "N5xx", "[TBD]", "TBD"])
    const docXml = new PizZip(docx).file("word/document.xml")!.asText()
    expect(xmlProblems(docXml)).toEqual([])
    const linkPart = docXml.match(/<w:hyperlink r:id="rId1">[\s\S]*?<\/w:hyperlink>/)?.[0] ?? ""
    expect(linkPart).not.toContain("<w:highlight")
    expect(docXml).not.toMatch(/Next week[\s\S]*<w:highlight[\s\S]*Next week/)
  })
})

describe("collapseDoubleBrackets", () => {
  const docx = (body: string) => {
    const zip = new PizZip()
    zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)
    return new Uint8Array(zip.generate({ type: "uint8array" }))
  }
  const texts = (bytes: Uint8Array) => Array.from(new PizZip(bytes).file("word/document.xml")!.asText().matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g), (m) => Array.from(m[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g), (t) => t[1]).join(""))

  it("removes one layer of brackets around a doc number even when split across runs, keeping formatting", () => {
    const input = docx(
      '<w:p><w:r><w:t>[</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>[SC 6/N18823]</w:t></w:r><w:r><w:t>]</w:t></w:r><w:r><w:t xml:space="preserve"> PWI study report template</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>[WG 7/N617] First draft agenda &amp; notes</w:t></w:r></w:p>',
    )
    const r = collapseDoubleBrackets(input)
    expect(r.fixed).toEqual(["SC 6/N18823"])
    expect(texts(r.docx)).toEqual(["[SC 6/N18823] PWI study report template", "[WG 7/N617] First draft agenda &amp; notes"])
    expect(new PizZip(r.docx).file("word/document.xml")!.asText()).toContain("<w:b/></w:rPr><w:t>[SC 6/N18823]</w:t>")
  })

  it("leaves documents without double brackets untouched", () => {
    const input = docx('<w:p><w:r><w:t>[WG 7/N617] Title</w:t></w:r></w:p>')
    expect(collapseDoubleBrackets(input).docx).toBe(input)
  })
})
