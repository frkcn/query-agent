import { expect, test } from '@playwright/test'
import { ask, expectRunStatus, login, rawAnswer } from './helpers.ts'

test('retry adds a second answer with a 1/2 switcher', async ({ page }) => {
  await login(page, 'alice@acme.test')
  await ask(page, 'Revenue by month (retry me)')
  await expectRunStatus(page, 'completed')
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  // The switcher shows once the new answer has finished streaming (LLM-like pacing).
  await expect(page.getByText('2/2')).toBeVisible({ timeout: 60_000 })
  await expectRunStatus(page, 'completed')
  await page.getByRole('button', { name: 'Previous version' }).last().click()
  await expect(page.getByText('1/2')).toBeVisible()
})

test('editing a question answers the new version', async ({ page }) => {
  await login(page, 'alice@acme.test')
  await ask(page, 'Revenue by month (edit me)')
  await expectRunStatus(page, 'completed')
  await page.getByTestId('user-message').hover()
  await page.getByRole('button', { name: 'Edit message' }).click()
  await page.getByLabel('Edit message').fill('#tenant')
  await page.getByRole('button', { name: 'Send', exact: true }).first().click()
  await expect(page.getByTestId('user-message')).toContainText('#tenant')
  await expectRunStatus(page, 'completed')
  await expect.poll(() => rawAnswer(page)).toContain('tenant')
})

test('delete hides the chat; Undo brings it back', async ({ page }) => {
  const title = `Revenue by month (delete me ${Date.now()})`
  await login(page, 'alice@acme.test')
  await ask(page, title)
  await expectRunStatus(page, 'completed')
  const url = page.url()
  await page.getByRole('button', { name: 'Chat options' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.waitForURL('/')
  await expect(page.getByRole('navigation').getByText(title)).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await page.waitForURL(url)
  await expect(page.getByRole('navigation').getByText(title)).toBeVisible()
})

test('⌘K searches message text and shows a snippet', async ({ page }) => {
  await login(page, 'alice@acme.test')
  await ask(page, '#long explain churn (snippet)')
  await expectRunStatus(page, 'completed')
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('textbox', { name: 'Search chats' }).fill('promo code')
  await expect(page.locator('mark').first()).toBeVisible()
})
