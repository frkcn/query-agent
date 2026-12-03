import { expect, test } from '@playwright/test'
import { ask, expectRunStatus, login } from './helpers.ts'

test('a send whose response is lost is retried with the same id: one message, one run', async ({
  page,
}) => {
  await login(page, 'dave@acme.test')
  await ask(page, `Revenue by month (first, ${Date.now()})`)
  await expectRunStatus(page, 'completed')

  // The next send reaches the server, but its response never reaches the browser.
  const bodies: string[] = []
  let dropped = false
  await page.route('**/api/conversations/*/messages', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    bodies.push(route.request().postData() ?? '')
    if (!dropped) {
      dropped = true
      await route.fetch() // the server receives and processes it
      return route.abort('connectionreset') // …but the browser sees a network error
    }
    return route.fallback()
  })

  const text = `Revenue by month (retried, ${Date.now()})`
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
  await page.getByRole('button', { name: 'Send' }).click()
  // The retry (after ~0.5 s) gets the same run back; wait for the new answer, not the old one.
  await expect(page.getByTestId('user-message').filter({ hasText: text })).toHaveCount(1)
  await expect(page.getByTestId('assistant')).toHaveCount(2)
  await expectRunStatus(page, 'completed')

  expect(bodies).toHaveLength(2)
  const ids = bodies.map((b) => (JSON.parse(b) as { clientMessageId: string }).clientMessageId)
  expect(ids[1]).toBe(ids[0])
  await expect(page.getByTestId('user-message').filter({ hasText: text })).toHaveCount(1)
  await expect(page.getByRole('alert')).toHaveCount(0)
})
