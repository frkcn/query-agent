import { expect, type Page, test } from '@playwright/test'
import { LONG_ANSWER } from '@qa/agent-mock/scenarios'
import { ask, login, rawAnswer } from './helpers.ts'

/** Samples the answer while it streams; every sample must be a prefix of the golden text. */
async function expectPrefixesUntilDone(page: Page) {
  const assistant = page.getByTestId('assistant').last()
  for (let i = 0; i < 400; i++) {
    const text = await rawAnswer(page)
    expect(LONG_ANSWER.startsWith(text), `not a prefix: …${text.slice(-60)}`).toBe(true)
    if ((await assistant.getAttribute('data-run-status')) === 'completed') return
    await page.waitForTimeout(100)
  }
  throw new Error('run did not complete')
}

test('reload mid-run resumes the stream with no duplicate text', async ({ page, context }) => {
  await login(page, 'alice@acme.test')
  await ask(page, '#long explain churn')
  await expect.poll(async () => (await rawAnswer(page)).length).toBeGreaterThan(80)

  await page.reload()
  await expect.poll(async () => (await rawAnswer(page)).length).toBeGreaterThan(80)

  const second = await context.newPage()
  await second.goto(page.url())

  await expectPrefixesUntilDone(page)
  await expectPrefixesUntilDone(second)
  await expect.poll(() => rawAnswer(page)).toBe(LONG_ANSWER)
  await expect.poll(() => rawAnswer(second)).toBe(LONG_ANSWER)
})
