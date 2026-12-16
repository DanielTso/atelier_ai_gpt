import { test, expect } from '@playwright/test'

test.describe('Project Management', () => {
  test('sidebar navigation is visible', async ({ page }) => {
    await page.goto('/')
    // The expanded sidebar's only <nav> landmark, with its Projects entry
    const nav = page.getByRole('navigation')
    await expect(nav).toBeVisible()
    await expect(nav.getByRole('button', { name: 'Projects' })).toBeVisible()
  })

  test('new project quick action is shown on the home view', async ({ page }) => {
    await page.goto('/')
    // The sidebar has no "new project" button; the home view's QuickActions chip is the entry point
    const newProjectBtn = page.getByRole('button', { name: 'New project', exact: true })
    await expect(newProjectBtn).toBeVisible()
  })
})
