import { afterEach, describe, expect, it, vi } from "vitest"
import { guardRequest, hostAllowed } from "../../lib/meeting-workflow/http.ts"

afterEach(() => vi.unstubAllEnvs())

describe("explicit user-approved Tailscale access", () => {
  it("defaults to localhost only", () => {
    vi.stubEnv("MEETING_WORKFLOW_TAILNET_IP", "")
    expect(hostAllowed("127.0.0.1:3417")).toBe(true)
    expect(hostAllowed("100.64.0.1:3417")).toBe(false)
  })
  it("allows only the configured exact tailnet IP", () => {
    vi.stubEnv("MEETING_WORKFLOW_TAILNET_IP", "100.64.0.1")
    expect(hostAllowed("100.64.0.1:3417")).toBe(true)
    expect(hostAllowed("100.64.0.2:3417")).toBe(false)
    expect(hostAllowed("192.168.0.1:3417")).toBe(false)
    expect(hostAllowed("evil.example:3417")).toBe(false)
    expect(hostAllowed("100.64.0.1.evil.example:3417")).toBe(false)
  })
  it.each(["0.0.0.0", "192.168.0.1", "100.63.0.1", "100.128.0.1", "100.64.999.1"])("rejects invalid/non-tailnet configuration %s", (ip) => {
    vi.stubEnv("MEETING_WORKFLOW_TAILNET_IP", ip)
    expect(hostAllowed(ip + ":3417")).toBe(false)
  })
  it("additionally allows the configured exact private LAN IP", () => {
    vi.stubEnv("MEETING_WORKFLOW_TAILNET_IP", "100.64.0.1")
    vi.stubEnv("MEETING_WORKFLOW_LAN_IP", "192.168.0.22")
    expect(hostAllowed("100.64.0.1:3432")).toBe(true)
    expect(hostAllowed("192.168.0.22:3432")).toBe(true)
    expect(hostAllowed("192.168.0.23:3432")).toBe(false)
    expect(hostAllowed("192.168.0.22.evil.example:3432")).toBe(false)
  })
  it.each(["8.8.8.8", "0.0.0.0", "100.64.0.1", "172.32.0.1", "192.168.0.999"])("rejects non-private LAN configuration %s", (ip) => {
    vi.stubEnv("MEETING_WORKFLOW_TAILNET_IP", "")
    vi.stubEnv("MEETING_WORKFLOW_LAN_IP", ip)
    expect(hostAllowed(ip + ":3432")).toBe(false)
  })
  it("retains same-origin and cross-site checks", () => {
    vi.stubEnv("MEETING_WORKFLOW_TAILNET_IP", "100.64.0.1")
    const make = (origin: string, site = "same-origin") => new Request("http://100.64.0.1:3417/api/meetings", {method:"POST",headers:{host:"100.64.0.1:3417",origin,"sec-fetch-site":site}})
    expect(guardRequest(make("http://100.64.0.1:3417"))).toBe(null)
    expect(guardRequest(make("http://evil.example"))?.status).toBe(403)
    expect(guardRequest(make("http://100.64.0.1:3417", "cross-site"))?.status).toBe(403)
  })
})
