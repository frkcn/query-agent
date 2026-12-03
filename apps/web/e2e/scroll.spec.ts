import { expect, test } from '@playwright/test'
import { ask, expectRunStatus, login } from './helpers.ts'

test.use({ viewport: { width: 1100, height: 600 } })

test('the chat follows a streaming answer, and stops following once you scroll up', async ({
  page,
}) => {
  await login(page, 'alice@acme.test')
  await ask(page, `#long explain churn (follow ${Date.now()})`)
  const scroller = page.getByTestId('chat-scroller')
  const gap = () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  const height = () => scroller.evaluate((el) => el.scrollHeight)

  // Wait until the answer is taller than the view, then check we stay at the bottom as it grows.
  await expect.poll(async () => (await height()) > 900, { timeout: 30_000 }).toBe(true)
  const before = await height()
  await expect.poll(height, { timeout: 15_000 }).toBeGreaterThan(before + 100)
  expect(await gap()).toBeLessThanOrEqual(80)

  // Scroll up to read: more text arrives but the view stays where the reader left it.
  await scroller.evaluate((el) => {
    el.scrollTop = 0
  })
  const grown = await height()
  await expect.poll(height, { timeout: 15_000 }).toBeGreaterThan(grown + 100)
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(0)
  await expectRunStatus(page, 'completed', 90_000)
})
