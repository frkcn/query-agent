import { expect, type Page } from '@playwright/test'

const PASSWORD = process.env.SEED_PASSWORD ?? 'queryagent-demo'

export async function login(page: Page, email: string) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL('/')
}

export async function ask(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.waitForURL(/\/c\//)
}

/** Raw markdown of the latest answer (dev builds expose it for exact checks). */
export async function rawAnswer(page: Page): Promise<string> {
  return (await page.getByTestId('assistant-text').last().getAttribute('data-raw')) ?? ''
}

export async function expectRunStatus(page: Page, status: string, timeout = 60_000) {
  await expect(page.getByTestId('assistant').last()).toHaveAttribute('data-run-status', status, {
    timeout,
  })
}
