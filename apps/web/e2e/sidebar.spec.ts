import { expect, test } from '@playwright/test'
import { ask, expectRunStatus, login } from './helpers.ts'

test('create a project, start a chat in it with +, and collapse it by its title', async ({
  page,
}) => {
  const name = `Pricing ${Date.now()}`
  await login(page, 'dave@acme.test')
  const nav = page.getByRole('navigation', { name: 'Workspace' })
  await nav.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByLabel('Project name').fill(name)
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await expect(dialog).toBeHidden()

  const folder = nav.getByRole('button', { name, exact: true })
  await expect(folder).toHaveAttribute('aria-expanded', 'true')
  // + opens an empty composer for the project; clicking it again creates nothing.
  const plus = nav.getByRole('button', { name: `New chat in ${name}` })
  await folder.hover()
  await plus.click()
  await folder.hover()
  await plus.click()
  await expect(page.getByText(`New chat in ${name}`)).toBeVisible()
  expect(new URL(page.url()).pathname).toBe('/')
  await expect(nav.getByRole('link', { name: 'New chat' })).toHaveCount(1)
  const title = `Revenue by month (in ${name})`
  await ask(page, title)
  await expectRunStatus(page, 'completed')
  const chat = nav.getByRole('link', { name: title })
  await expect(chat).toBeVisible()

  // The title only toggles the folder; it never starts a chat.
  const url = page.url()
  await folder.click()
  await expect(folder).toHaveAttribute('aria-expanded', 'false')
  await expect(chat).toBeHidden()
  expect(page.url()).toBe(url)
  await folder.click()
  await expect(chat).toBeVisible()
})

test('delete a chat from its ⋮ menu in the sidebar; Undo restores it', async ({ page }) => {
  const title = `Revenue by month (sidebar delete ${Date.now()})`
  await login(page, 'dave@acme.test')
  await ask(page, title)
  await expectRunStatus(page, 'completed')
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'Workspace' })
  await nav.getByRole('link', { name: title }).hover()
  await nav.getByRole('button', { name: `Options for ${title}` }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await expect(nav.getByRole('link', { name: title })).toHaveCount(0)
  await expect(page).toHaveURL('/')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(nav.getByRole('link', { name: title })).toBeVisible()
})

test('rename a chat inline from its ⋮ menu; Escape cancels', async ({ page }) => {
  const stamp = Date.now()
  const title = `Revenue by month (rename ${stamp})`
  await login(page, 'dave@acme.test')
  await ask(page, title)
  await expectRunStatus(page, 'completed')
  const nav = page.getByRole('navigation', { name: 'Workspace' })

  await nav.getByRole('link', { name: title }).hover()
  await nav.getByRole('button', { name: `Options for ${title}` }).click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const field = nav.getByRole('textbox', { name: 'Chat title' })
  await expect(field).toBeFocused()
  await field.fill('Throwaway')
  await field.press('Escape')
  await expect(nav.getByRole('link', { name: title })).toBeVisible()

  await nav.getByRole('link', { name: title }).hover()
  await nav.getByRole('button', { name: `Options for ${title}` }).click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await field.fill(`Renamed inline ${stamp}`)
  await field.press('Enter')
  await expect(nav.getByRole('link', { name: `Renamed inline ${stamp}` })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Renamed inline ${stamp}`)
  // The header's rename dialog starts from the new title, without a reload.
  await page.getByRole('button', { name: 'Chat options' }).click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await expect(page.getByRole('dialog').getByLabel('Chat title')).toHaveValue(
    `Renamed inline ${stamp}`,
  )
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(nav.getByRole('link', { name: `Renamed inline ${stamp}` })).toBeVisible()
})

test('rename a chat from the header menu in a dialog', async ({ page }) => {
  const stamp = Date.now()
  await login(page, 'dave@acme.test')
  await ask(page, `Revenue by month (dialog ${stamp})`)
  await expectRunStatus(page, 'completed')
  await page.getByRole('button', { name: 'Chat options' }).click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const dialog = page.getByRole('dialog', { name: 'Rename chat' })
  await dialog.getByLabel('Chat title').fill(`Renamed in dialog ${stamp}`)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Renamed in dialog ${stamp}`)
  await expect(
    page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', {
      name: `Renamed in dialog ${stamp}`,
    }),
  ).toBeVisible()
})
