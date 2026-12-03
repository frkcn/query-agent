import { expect, test } from '@playwright/test'
import { ask, expectRunStatus, login, rawAnswer } from './helpers.ts'

test('new chat: steps, chart, collapsed trace when done', async ({ page }) => {
  await login(page, 'alice@acme.test')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Alice')
  await ask(page, 'Revenue by month for the last year /chart')
  await expectRunStatus(page, 'completed')
  await expect(page.getByText(/Worked for \d+s/)).toBeVisible()
  await expect(page.getByTestId('steps')).toHaveCount(0) // collapsed by default
  await page.getByText(/Worked for \d+s/).click()
  await expect(page.getByTestId('steps').locator('li')).toHaveCount(4)
  expect(await rawAnswer(page)).toContain('```mermaid')
})

test('Stop ends a slow query and keeps the partial answer', async ({ page }) => {
  await login(page, 'alice@acme.test')
  await ask(page, '#slow full scan')
  await expect(page.getByText(/Running query/).first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Stop' }).click()
  await expectRunStatus(page, 'cancelled', 15_000)
  await expect(page.getByText('Stopped. The partial answer is kept.')).toBeVisible()
})

test('approval: Allow resumes with masked emails', async ({ page }) => {
  await login(page, 'alice@acme.test')
  await ask(page, 'Top customers with their emails')
  const card = page.getByTestId('approval-card')
  await expect(card).toContainText('contact details', { timeout: 30_000 })
  await card.getByRole('button', { name: 'Allow' }).click()
  await expectRunStatus(page, 'completed')
  expect(await rawAnswer(page)).toMatch(/\*\*\*@/)
})

test('approval: Deny with a reason, the agent adapts', async ({ page }) => {
  await login(page, 'alice@acme.test')
  await ask(page, 'Top customers with their emails')
  const card = page.getByTestId('approval-card')
  await card.getByRole('button', { name: 'Deny' }).click({ timeout: 30_000 })
  await card.getByLabel('Reason (optional)').fill('no contact data')
  await card.getByRole('button', { name: 'Deny' }).click()
  await expectRunStatus(page, 'completed')
  expect(await rawAnswer(page)).toContain("I won't use contact details")
})

test('⌘K finds a chat by title', async ({ page }) => {
  await login(page, 'alice@acme.test')
  await ask(page, 'Revenue by month (search me)')
  await expectRunStatus(page, 'completed')
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Alice')
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('textbox', { name: 'Search chats' }).fill('search me')
  // Wait for the debounced server search, not the recents list, before choosing.
  await expect(page.getByRole('option').first().locator('mark').first()).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Revenue by month (search me)')
})

test('a viewer gets a read-only home', async ({ page }) => {
  await login(page, 'carol@acme.test')
  await expect(page.getByText('You have read-only access')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0)
})
