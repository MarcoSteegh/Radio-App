import { expect, type Page } from '@playwright/test'
import { mockAllApis } from './mockApi'

/** Start every e2e test from a mocked, deterministic Dutch app. */
export async function setupE2ePage(
  page: Page,
  beforeGoto?: (page: Page) => Promise<void>,
) {
  await page.addInitScript(() => {
    window.localStorage.setItem('radio-locale', 'nl')
  })
  await mockAllApis(page)
  // Extra routes must be registered before goto, otherwise assets requested
  // during the initial render (e.g. map tiles) escape the mock.
  if (beforeGoto) await beforeGoto(page)
  await page.goto('/')
}

/** Station buttons in the results list, excluding the "recently played" duplicate in the player. */
export function stationListButtons(page: Page) {
  return page.locator('#station-list button.station')
}

/** Find a station inside the results list by its visible name. */
export function stationButton(page: Page, name: string) {
  return stationListButtons(page).filter({ hasText: name }).first()
}

/** Click a station in the results list without hitting duplicates or overlays. */
export async function clickStation(page: Page, name: string) {
  const button = stationButton(page, name)
  await expect(button).toBeVisible({ timeout: 10000 })
  await button.click()
}

/** Open a FilterPanel combobox by its label and pick an option by its visible name. */
export async function selectComboboxOption(
  page: Page,
  label: string,
  option: string,
  searchTerm?: string,
) {
  const trigger = page.getByRole('button', { name: label, exact: true })
  await trigger.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')

  const dropdown = page.locator('.combobox-dropdown')
  if (searchTerm) {
    await dropdown.getByRole('combobox', { name: label, exact: true }).fill(searchTerm)
  }
  await dropdown.getByRole('option', { name: option, exact: true }).click()
}
