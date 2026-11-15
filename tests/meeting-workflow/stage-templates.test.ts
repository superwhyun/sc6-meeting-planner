import { readFileSync } from "node:fs"

import PizZip from "pizzip"
import { beforeEach, describe, expect, it } from "vitest"

import { GET as listGet } from "../../app/api/meeting-templates/route.ts"
import { GET as stageGet, POST as stagePost } from "../../app/api/meeting-templates/[task]/route.ts"
import { GET as downloadGet } from "../../app/api/meeting-templates/[task]/download/route.ts"
import { AGENT_TASKS } from "../../lib/meeting-workflow/agent/prompt.ts"
import { ctx, freshDataDir, req } from "./helpers.ts"

const DEFAULT = "template/meeting-workflow/template-final-agenda-sc6-wg7.docx"

function edited(transform: (xml: string) => string): Buffer {
  const zip = new PizZip(readFileSync(DEFAULT))
  for (const name of Object.keys(zip.files).filter((n) => /^word\/.*\.xml$/.test(n))) zip.file(name, transform(zip.file(name)!.asText()))
  return zip.generate({ type: "nodebuffer" })
}

function upload(task: string, name: string, bytes: Uint8Array) {
  const form = new FormData()
  form.append("file", new File([Buffer.from(bytes)], name))
  return stagePost(req(`/api/meeting-templates/${task}`, { method: "POST", form }), ctx({ task }))
}

const download = async (task: string) => {
  const res = await downloadGet(req(`/api/meeting-templates/${task}/download`), ctx({ task }))
  return { res, bytes: Buffer.from(await res.arrayBuffer()) }
}

beforeEach(() => { freshDataDir() })

describe("stage template download / replace", () => {
  it("lists every stage with its designated template and downloads the exact file", async () => {
    const body = await (await listGet(req("/api/meeting-templates"), ctx({}))).json()
    expect(body.templates.map((t: { task: string }) => t.task)).toEqual([...AGENT_TASKS])
    expect(body.templates.every((t: { ok: boolean; absPath?: string }) => t.ok && t.absPath === undefined)).toBe(true)
    const { res, bytes } = await download("final_agenda")
    expect(res.status).toBe(200)
    expect(res.headers.get("content-disposition")).toContain("template-final-agenda-sc6-wg7.docx")
    expect(bytes.equals(readFileSync(DEFAULT))).toBe(true)
  })

  it("replaces the template directly with an edited upload without parsing placeholders", async () => {
    const changed = edited((xml) => xml.replace("Closing of the meeting", "Closing of the meeting (TEST edited)"))
    const res = await upload("final_agenda", "Edited Final.docx", changed)
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.template).toMatchObject({ ok: true, fileName: "Edited Final.docx" })
    expect(body.template.uploadedAt).toBeTruthy()
    const after = await download("final_agenda")
    expect(after.bytes.equals(changed)).toBe(true)
    expect(after.res.headers.get("content-disposition")).toContain("Edited%20Final.docx")
    const other = await (await stageGet(req("/api/meeting-templates/draft_agenda"), ctx({ task: "draft_agenda" }))).json()
    expect(other.template.fileName).toBe("template-agenda-sc6-wg7.docx")
    expect(other.template.uploadedAt).toBeUndefined()

    await upload("final_agenda", "Renamed.docx", edited((xml) => xml.replaceAll("time_plan_title", "plan_heading")))
    expect((await download("final_agenda")).res.headers.get("content-disposition")).toContain("Renamed.docx")

    await upload("final_agenda", "Restored.docx", changed)
    expect((await download("final_agenda")).res.headers.get("content-disposition")).toContain("Restored.docx")
  })

  it("rejects non-docx files and broken docx without changing the current template", async () => {
    expect((await upload("final_agenda", "notes.txt", Buffer.from("TEST"))).status).toBe(400)
    expect((await upload("final_agenda", "broken.docx", Buffer.from("not a zip"))).status).toBe(400)
    expect((await upload("unknown_stage", "x.docx", readFileSync(DEFAULT))).status).toBe(404)
    expect((await download("final_agenda")).bytes.equals(readFileSync(DEFAULT))).toBe(true)
  })

  it("keeps a separate template per group type with no shared fallback for AG/AHG", async () => {
    const get = async (type: string) => (await (await stageGet(req(`/api/meeting-templates/final_agenda?type=${type}`), ctx({ task: "final_agenda" }))).json()).template
    // AG has nothing until an AG template is uploaded; WG keeps its default
    expect(await get("AG")).toMatchObject({ groupType: "AG", ok: false, fileName: "" })
    expect(await get("WG")).toMatchObject({ groupType: "WG", ok: true, fileName: "template-final-agenda-sc6-wg7.docx" })
    const form = new FormData()
    form.append("file", new File([new Uint8Array(edited((xml) => xml.replace("1. Opening of the meeting", "1. Opening of the AG meeting")))], "AG Final.docx"))
    expect((await stagePost(req("/api/meeting-templates/final_agenda?type=AG", { method: "POST", form }), ctx({ task: "final_agenda" }))).status).toBe(201)
    expect(await get("AG")).toMatchObject({ fileName: "AG Final.docx", ok: true })
    expect(await get("AHG")).toMatchObject({ ok: false })
    expect(await get("WG")).toMatchObject({ fileName: "template-final-agenda-sc6-wg7.docx" })
    const dl = await downloadGet(req("/api/meeting-templates/final_agenda/download?type=AG"), ctx({ task: "final_agenda" }))
    expect(new PizZip(Buffer.from(await dl.arrayBuffer())).file("word/document.xml")!.asText()).toContain("Opening of the AG meeting")
    expect((await stageGet(req("/api/meeting-templates/final_agenda?type=XX"), ctx({ task: "final_agenda" }))).status).toBe(400)
  })
})
