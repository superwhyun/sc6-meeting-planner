/**
 * Hermes 작업 worker (별도 프로세스). DB의 queued job을 하나씩 Hermes Runs API로 실행하고 결과를 기록한다.
 *
 *   MEETING_WORKFLOW_DATA_DIR=... MEETING_WORKFLOW_HERMES_BASE_URL=http://127.0.0.1:18642 \
 *   MEETING_WORKFLOW_HERMES_API_KEY_FILE=... pnpm exec tsx scripts/meeting-workflow/agent-worker.ts [--once]
 *
 * 시작 시 이전에 running이던 job을 reconciliation(재실행 아님)한다. 동시 실행 1개.
 */
import { randomUUID } from "node:crypto"

import { HermesClient, hermesConfigFromEnv } from "../../lib/meeting-workflow/agent/hermes.ts"
import { heartbeat, processNextJob, reconcileRunning } from "../../lib/meeting-workflow/agent/jobs.ts"

const workerId = `worker-${process.pid}-${randomUUID().slice(0, 8)}`
const startedAt = new Date().toISOString()
const { config, problem } = hermesConfigFromEnv()
const client = config ? new HermesClient(config) : null
const deps = { client, clientProblem: problem, workerId }
let stopping = false
process.on("SIGTERM", () => (stopping = true))
process.on("SIGINT", () => (stopping = true))

async function main() {
  console.log(`[meeting-workflow worker] ${workerId} start; hermes=${config ? config.baseUrl : `not configured (${problem})`}`)
  heartbeat(workerId, startedAt)
  const hb = setInterval(() => heartbeat(workerId, startedAt), 10_000)
  const reconciled = await reconcileRunning(deps)
  if (reconciled.length) console.log(`[meeting-workflow worker] reconciled ${reconciled.length} job(s)`)
  const once = process.argv.includes("--once")
  while (!stopping) {
    const id = await processNextJob(deps)
    if (id) console.log(`[meeting-workflow worker] processed job ${id}`)
    if (once && !id) break
    if (!id) await new Promise((r) => setTimeout(r, 2000))
  }
  clearInterval(hb)
  console.log("[meeting-workflow worker] stopped")
}

main().catch((e) => {
  console.error("[meeting-workflow worker] fatal:", e)
  process.exit(1)
})
