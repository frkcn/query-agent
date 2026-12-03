import { expect, test } from '@playwright/test'
import { login } from './helpers.ts'

test('an unknown URL shows the 404 page with a way back', async ({ page }) => {
  await page.goto('/no-such-page')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('This page drifted off.')
  await page.getByRole('link', { name: 'Go to sign in' }).click()
  await page.waitForURL('/login')

  await login(page, 'alice@acme.test')
  await page.goto('/no-such-page')
  await page.getByRole('link', { name: 'Back to chats' }).click()
  await page.waitForURL('/')
})
