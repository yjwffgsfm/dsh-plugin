import { expect, test } from '@playwright/test'

test('sign in flow', async ({ page }) => {
  await page.getByText('Sign in to Headplane').click()
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByText('Connect your devices').waitFor()
  await page.getByText('Windows').click()
  await page.getByText('Create key').click()
  await page.getByText('Add machine').click()
  await page.getByText('Edit routes').click()
  await page.getByText('Change role').click()
})
