import { appInput, createConfirmedUser, expect, signIn, test, uniqueEmail } from "./helpers"

const PASSWORD = "e2e-Password-123456"

test("a saved collapsed sidebar is applied without a hydration error", async ({ page }) => {
  const email = uniqueEmail("sidebar")
  await createConfirmedUser(email, PASSWORD)

  const errors: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })
  page.on("pageerror", (error) => errors.push(String(error)))

  await page.goto("/sign-in")
  await signIn(page, email, PASSWORD)
  await expect(page).toHaveURL(/\/app$/)

  await page.evaluate(() => localStorage.setItem("sidebarExpanded", "false"))
  errors.length = 0
  await page.reload()
  await expect(appInput(page)).toBeVisible()

  await expect(page.getByRole("button", { name: "Open sidebar" })).toBeVisible()
  expect(errors.filter((text) => /hydrat|#418|#423|#425/i.test(text))).toEqual([])
})

test("an expanded sidebar stays expanded and remembers a change", async ({ page }) => {
  const email = uniqueEmail("sidebar2")
  await createConfirmedUser(email, PASSWORD)

  await page.goto("/sign-in")
  await signIn(page, email, PASSWORD)
  await expect(page).toHaveURL(/\/app$/)
  await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible()

  await page.getByRole("button", { name: "Close sidebar" }).click()
  await expect(page.getByRole("button", { name: "Open sidebar" })).toBeVisible()
  await page.reload()
  await expect(page.getByRole("button", { name: "Open sidebar" })).toBeVisible()
})
