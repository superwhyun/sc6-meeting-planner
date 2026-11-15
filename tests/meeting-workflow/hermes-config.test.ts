import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { describe, expect, it } from "vitest"

import { checkHermesUrl, HermesClient, hermesConfigFromEnv, MIN_JOB_TIMEOUT_SECONDS } from "../../lib/meeting-workflow/agent/hermes.ts"
import { readReply } from "../../lib/meeting-workflow/agent/prompt.ts"

describe("Hermes target allowlist (SSRF guard)", () => {
  it.each(["http://127.0.0.1:18642", "http://localhost:8642", "http://[::1]:8642"])("accepts loopback %s", (u) => {
    expect(checkHermesUrl(u)).toBe(u)
  })
  it.each([
    "http://169.254.169.254",
    "http://192.168.0.12:8888",
    "http://100.64.0.1:8642",
    "http://evil.example",
    "file:///etc/passwd",
    "http://user:pw@127.0.0.1:8642",
    "http://127.0.0.1:8642/v1/runs",
    "http://127.0.0.1:8642/?x=1",
    "gopher://127.0.0.1:70",
  ])("rejects %s", (u) => {
    expect(() => checkHermesUrl(u)).toThrow()
  })
  it("accepts an off-host origin only when an admin lists it exactly", () => {
    expect(checkHermesUrl("http://100.64.0.1:8642", ["http://100.64.0.1:8642"])).toBe("http://100.64.0.1:8642")
    expect(() => checkHermesUrl("http://100.64.0.2:8642", ["http://100.64.0.1:8642"])).toThrow()
  })
  it("reads the key from a file, enforces >=3600s timeouts and reports problems without the key", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-key-"))
    const keyFile = path.join(dir, "k")
    writeFileSync(keyFile, "secret-test-key-value\n")
    const ok = hermesConfigFromEnv({ MEETING_WORKFLOW_HERMES_BASE_URL: "http://127.0.0.1:1", MEETING_WORKFLOW_HERMES_API_KEY_FILE: keyFile, MEETING_WORKFLOW_AGENT_JOB_TIMEOUT_SECONDS: "60" } as unknown as NodeJS.ProcessEnv)
    expect(ok.config?.apiKey).toBe("secret-test-key-value")
    expect(ok.config?.timeoutSeconds).toBe(MIN_JOB_TIMEOUT_SECONDS)
    expect(hermesConfigFromEnv({ MEETING_WORKFLOW_HERMES_BASE_URL: "http://127.0.0.1:1", MEETING_WORKFLOW_AGENT_JOB_TIMEOUT_SECONDS: "7200", MEETING_WORKFLOW_HERMES_API_KEY: "k" } as unknown as NodeJS.ProcessEnv).config?.timeoutSeconds).toBe(7200)
    const bad = hermesConfigFromEnv({ MEETING_WORKFLOW_HERMES_BASE_URL: "http://169.254.169.254", MEETING_WORKFLOW_HERMES_API_KEY: "secret-test-key-value" } as unknown as NodeJS.ProcessEnv)
    expect(bad.config).toBeNull()
    expect(bad.problem).not.toContain("secret-test-key-value")
  })
  it("does not follow redirects from the Hermes endpoint", async () => {
    const fake = (async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } })) as unknown as typeof fetch
    const c = new HermesClient({ baseUrl: "http://127.0.0.1:1", apiKey: "k", timeoutSeconds: 3600 }, fake)
    await expect(c.getRun("run_abcdef123456")).rejects.toThrow(/redirect/)
    await expect(c.getRun("../../admin")).rejects.toThrow()
  })
})

describe("Hermes model selection", () => {
  it("returns only safe provider/model labels from the configured inventory", async () => {
    const client = new HermesClient({ baseUrl: "http://127.0.0.1:1", apiKey: "secret", timeoutSeconds: 3600 }, (async () => new Response(JSON.stringify({ model: "Model-A", provider: "spark", providers: [{ slug: "spark", name: "Spark", models: ["Model-A", "Model-B"], api_url: "http://private-provider", api_key: "never-return-this" }] }))) as typeof fetch)
    const result = await client.modelOptions()
    expect(result.options).toEqual([{ provider: "spark", model: "Model-A", label: "Spark / Model-A" }, { provider: "spark", model: "Model-B", label: "Spark / Model-B" }])
    expect(JSON.stringify(result)).not.toMatch(/never-return-this|private-provider/)
  })
  it("sends explicit model/provider and reasoning_effort overrides, and omits them for the default selection", async () => {
    const bodies: Array<Record<string, unknown>> = []
    const client = new HermesClient({ baseUrl: "http://127.0.0.1:1", apiKey: "secret", timeoutSeconds: 3600 }, (async (_url: unknown, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return new Response(JSON.stringify({ run_id: "run_modeltest123456" })) }) as typeof fetch)
    const args = { input: "test", instructions: "test", sessionId: "s", idempotencyKey: "k" }
    await client.createRun({ ...args, model: "Model-B", provider: "spark", reasoningEffort: "medium" })
    await client.createRun(args)
    expect(bodies[0]).toMatchObject({ model: "Model-B", provider: "spark", model_options: { reasoning_effort: "medium" } })
    expect(bodies[1]).not.toHaveProperty("model")
    expect(bodies[1]).not.toHaveProperty("provider")
    expect(bodies[1]).not.toHaveProperty("model_options")
  })
})

describe("Hermes replies", () => {
  it("shows natural replies and accepts existing JSON replies without a strict contract", () => {
    expect(readReply("등록 마감일을 알려주세요.").summary_ko).toBe("등록 마감일을 알려주세요.")
    expect(readReply('```json\n{"status":"completed","summary_ko":"완료"}\n```').summary_ko).toBe("완료")
    expect(readReply('{"partial":').summary_ko).toBe('{"partial":')
  })
})
