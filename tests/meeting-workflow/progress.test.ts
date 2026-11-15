import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"

import { beforeEach, describe, expect, it } from "vitest"

import { exchangeRoot, jobDir, outputDir } from "../../lib/meeting-workflow/agent/files.ts"
import { jobProgress } from "../../lib/meeting-workflow/agent/progress.ts"
import { freshDataDir } from "./helpers.ts"

let id: string
beforeEach(() => {
  freshDataDir()
  id = randomUUID()
})

const job = (status: string, kinds: string[]) => ({ id, status, createdAt: "2026-11-14T00:00:00.000Z", events: kinds.map((kind) => ({ at: "2026-11-14T00:00:30.000Z", kind })) })
const states = (p: ReturnType<typeof jobProgress>) => Object.fromEntries(p.steps.map((s) => [s.key, s.state]))

describe("job progress", () => {
  it("moves from queue to writing to document as Hermes writes files", () => {
    expect(states(jobProgress(job("queued", ["queued"])))).toMatchObject({ queued: "active", submitted: "pending" })
    expect(states(jobProgress(job("running", ["queued", "claimed"])))).toMatchObject({ queued: "done", submitted: "active" })
    const running = job("running", ["queued", "claimed", "submitted"])
    expect(states(jobProgress(running))).toMatchObject({ submitted: "done", writing: "active", render: "pending" })
    const out = outputDir(id)
    mkdirSync(out, { recursive: true })
    writeFileSync(path.join(jobDir(exchangeRoot(), id), "data.json"), "{}")
    const writing = jobProgress(running)
    expect(states(writing).writing).toBe("active")
    expect(Date.parse(writing.lastActivityAt!)).toBeGreaterThan(Date.parse("2026-11-14T00:00:30.000Z"))
    writeFileSync(path.join(out, "TEST Notice.docx"), "x")
    const rendered = jobProgress(running)
    expect(states(rendered)).toMatchObject({ writing: "done", render: "active" })
    expect(rendered.current).toContain("TEST Notice.docx")
  })

  it("marks the step where a job stopped, asked a question or finished", () => {
    expect(states(jobProgress(job("failed", ["claimed", "submitted"])))).toMatchObject({ writing: "failed", render: "pending" })
    expect(states(jobProgress(job("needs_clarification", ["claimed", "submitted"])))).toMatchObject({ writing: "question" })
    expect(jobProgress(job("succeeded", ["submitted", "artifact"])).steps.every((s) => s.state === "done")).toBe(true)
  })
})
