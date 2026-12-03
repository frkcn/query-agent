import { expect, test } from '@playwright/test'
import { login } from './helpers.ts'

declare global {
  interface Window {
    __frames?: string[]
  }
}

test('the first message opens the chat complete, with no empty in-between frame', async ({
  page,
}) => {
  await login(page, 'alice@acme.test')
  const text = `Revenue by month (opens complete ${Date.now()})`
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
  // Record what the chat pane shows on every animation frame after Send.
  await page.evaluate(() => {
    const frames: string[] = []
    window.__frames = frames
    const t0 = performance.now()
    const tick = () => {
      if (location.pathname.startsWith('/c/')) {
        frames.push(document.querySelector('main')?.textContent ?? '')
      }
      if (performance.now() - t0 < 2000) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.waitForURL(/\/c\//)
  await page.waitForTimeout(2100)
  const frames = await page.evaluate(() => window.__frames ?? [])
  expect(frames.length).toBeGreaterThan(0)
  // Every frame of the chat already shows the question: it never renders empty first.
  for (const f of frames) expect(f).toContain(text)
})
