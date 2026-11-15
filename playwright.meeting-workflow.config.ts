import { defineConfig, devices } from "@playwright/test"

/**
 * 회의 workflow 브라우저 E2E. 이미 127.0.0.1에만 bind된 서버를 대상으로 한다(서버를 직접 띄우지 않음).
 *   MW_BASE_URL=http://127.0.0.1:<port> MW_E2E_OUT=<artifact-dir> pnpm exec playwright test -c playwright.meeting-workflow.config.ts
 */
const baseURL = process.env.MW_BASE_URL ?? ""
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)) throw new Error("MW_BASE_URL=http://127.0.0.1:<port> 가 필요합니다")

export default defineConfig({
  testDir: "./tests/e2e-meeting-workflow",
  outputDir: `${process.env.MW_E2E_OUT ?? "test-results"}/playwright-output`,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  timeout: 120_000,
  use: { baseURL, trace: "retain-on-failure", acceptDownloads: true },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
})
