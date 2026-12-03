import { defineConfig, devices } from '@playwright/test'

const root = new URL('../..', import.meta.url).pathname
const env = { AGENT_MOCK_SPEED: process.env.AGENT_MOCK_SPEED ?? '0.4' }

/**
 * Runs against the dev stack (docker compose + seeded dev DB). Reuses servers that are already
 * running (`pnpm dev`), otherwise starts each one.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  workers: 1,
  use: { baseURL: 'http://localhost:5173', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm --filter @qa/agent-mock start',
      url: 'http://localhost:3100/healthz',
      cwd: root,
      env,
      reuseExistingServer: true,
    },
    {
      command: 'pnpm --filter @qa/api start',
      url: 'http://localhost:3000/healthz',
      cwd: root,
      reuseExistingServer: true,
    },
    {
      command: 'pnpm --filter @qa/worker start',
      url: 'http://localhost:3200/healthz',
      cwd: root,
      reuseExistingServer: true,
    },
    {
      command: 'pnpm --filter @qa/web dev',
      url: 'http://localhost:5173',
      cwd: root,
      reuseExistingServer: true,
    },
  ],
})
