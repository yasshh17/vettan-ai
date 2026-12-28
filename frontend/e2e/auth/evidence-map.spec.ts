import type { Page, Route } from "@playwright/test"
import { appInput, createConfirmedUser, expect, signIn, test, uniqueEmail } from "./helpers"
import example from "../../src/content/evidence-map-example.json"

const PASSWORD = "e2e-Password-123456"
const API = "http://127.0.0.1:9"
const SESSION = "33333333-3333-4333-8333-333333333333"
const ANSWER = "55555555-5555-4555-8555-555555555555"

const cors = (route: Route) => ({
  "access-control-allow-origin": route.request().headers()["origin"] ?? "*",
  "access-control-allow-credentials": "true",
})

const chip = (page: Page) => page.getByRole("switch", { name: /Evidence map/ })
const card = (page: Page) => page.getByRole("region", { name: "About evidence maps" })
const explainer = (page: Page) => page.getByRole("tooltip")

async function openApp(page: Page) {
  const email = uniqueEmail("map")
  await createConfirmedUser(email, PASSWORD)
  await page.route(`${API}/api/evidence-map/enabled`, (route) =>
    route.fulfill({ json: { enabled: true }, headers: cors(route) })
  )
  await page.goto("/sign-in")
  await signIn(page, email, PASSWORD)
  await expect(page).toHaveURL(/\/app$/)
  await expect(chip(page)).toBeVisible()
}

test("the intro card shows once, and the explainer waits until it's closed", async ({ page }) => {
  await openApp(page)
  await expect(card(page)).toBeVisible()
  await chip(page).hover()
  await expect(explainer(page)).toHaveCount(0)

  await page.getByRole("button", { name: "Close evidence map intro" }).focus()
  await page.keyboard.press("Enter")
  await expect(card(page)).toHaveCount(0)
  await expect(chip(page)).toBeFocused()
  await expect(explainer(page)).toHaveCount(0)

  await page.reload()
  await expect(chip(page)).toBeVisible()
  await expect(card(page)).toHaveCount(0)

  await page.mouse.move(0, 0)
  await chip(page).hover()
  await expect(explainer(page)).toBeVisible()
  const box = (await explainer(page).boundingBox())!
  await page.mouse.move(box.x + 60, box.y + box.height - 20, { steps: 12 })
  await expect(explainer(page)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(explainer(page)).toHaveCount(0)

  await page.mouse.move(0, 0)
  await appInput(page).focus()
  for (let i = 0; i < 5 && !(await chip(page).evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab")
  }
  await expect(chip(page)).toBeFocused()
  await expect(explainer(page)).toBeVisible()
  await page.keyboard.press("Space")
  await expect(chip(page)).toHaveAttribute("aria-checked", "true")
  await expect(explainer(page)).toHaveCount(0)
})

test("Try an example opens the published case with no backend call, and Back returns to the button", async ({
  page,
  api,
}) => {
  await openApp(page)
  await expect(card(page)).toBeVisible()
  await page.waitForLoadState("networkidle")
  const before = api.length

  await page.getByRole("button", { name: "Try an example" }).click()
  await expect(page.getByRole("heading", { level: 1, name: example.title })).toBeFocused()
  await expect(page.getByText("Example", { exact: true })).toBeVisible()
  await expect(page.getByText(/A published case report, not one of your answers/)).toBeVisible()
  expect(api.length).toBe(before)

  await page.getByRole("button", { name: "Back" }).click()
  await expect(page.getByRole("button", { name: "Try an example" })).toBeFocused()
  await expect(card(page)).toBeVisible()

  await page.getByRole("button", { name: "Try an example" }).click()
  await expect(page.getByText("Example", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "New chat" }).first().click()
  await expect(page.getByText("Example", { exact: true })).toHaveCount(0)
  await expect(appInput(page)).toBeVisible()
})

for (const [name, size] of [
  ["desktop", { width: 1440, height: 900 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test(`Sources opens on ${name}, works from the keyboard and gives way to a step's evidence`, async ({ page }) => {
    await page.setViewportSize(size)
    await openApp(page)
    await page.getByRole("button", { name: "Try an example" }).click()
    const button = page.getByRole("button", { name: /^Sources/ })
    const heading = page.getByRole("heading", { name: "1 of 3 sources used" })

    await button.focus()
    await page.keyboard.press("Enter")
    await expect(heading).toBeVisible()
    await expect(page.getByText("Quoted in 6 steps and 2 things to know")).toBeVisible()
    await page.getByText("Found at 3 links").click()
    await expect(page.locator("summary", { hasText: "Found at 3 links" }).locator("svg")).toHaveCSS("rotate", "90deg")
    await expect(page.getByRole("link", { name: /^pmc\.ncbi\.nlm\.nih\.gov/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

    await page.keyboard.press("Escape")
    await expect(heading).toHaveCount(0)
    await expect(button).toBeFocused()

    await button.click()
    const step = page.getByRole("button", { name: /^Imaging suggested small bowel obstruction/ })
    await step.click()
    await expect(heading).toHaveCount(0)
    await expect(page.getByText("Full text read")).toBeVisible()
    await expect(step).toHaveCSS("border-top-color", "rgb(156, 144, 255)")
  })
}

test("on a short phone every Try asking button can be reached, with nothing off to the side", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 667 })
  await openApp(page)
  await expect(card(page)).toBeVisible()
  await chip(page).click()

  const last = page.getByRole("button", { name: "Cancer vaccine developments" })
  // A wheel, not scrollIntoView: scripts can scroll a box that people can't.
  await page.mouse.move(195, 330)
  await page.mouse.wheel(0, 2000)
  await expect(last).toBeInViewport({ ratio: 1 })
  await page.mouse.wheel(0, -2000)
  await expect(page.getByRole("heading", { level: 1, name: "Vettan" })).toBeInViewport({ ratio: 1 })
  expect(await page.locator("main").evaluate((m) => m.scrollWidth - m.clientWidth)).toBe(0)
})

test("a saved chat still opens at its latest message after the home screen was scrolled", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 })
  await page.route(`${API}/api/history`, (route) =>
    route.fulfill({
      json: { sessions: [{ id: SESSION, query: "Long chat", created_at: "2026-12-01T00:00:00Z" }] },
      headers: cors(route),
    })
  )
  const messages = Array.from({ length: 12 }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 ? "assistant" : "user",
    content: `Message ${i}. ${"Some text to fill the screen. ".repeat(20)}`,
    created_at: "2026-12-01T00:00:00Z",
  }))
  await page.route(`${API}/api/history/${SESSION}`, (route) => route.fulfill({ json: { messages }, headers: cors(route) }))
  await openApp(page)
  await expect(card(page)).toBeVisible()
  await page.mouse.move(800, 300)
  await page.mouse.wheel(0, 2000)
  await page.waitForTimeout(300)
  await page.mouse.wheel(0, -2000)
  await page.waitForTimeout(300)

  await page.getByText("Long chat").first().click()
  // The last thing in the chat: the message text itself scrolls past on the way there.
  await expect(page.getByRole("button", { name: "Generate Audio" })).toBeInViewport({ ratio: 1 })
})

test("a map built from the chip names each stage as the backend reaches it", async ({ page }) => {
  let stage = "reading"
  let finish: () => void = () => {}
  await openApp(page)
  await page.route(`${API}/api/research/stream`, (route) => {
    const done = {
      session_id: SESSION,
      assistant_message_id: ANSWER,
      citations: [],
      metadata: {},
      evidence_map: { available: true, reason: null, status: null },
    }
    return route.fulfill({
      headers: { "content-type": "text/event-stream", ...cors(route) },
      body: `event: token\ndata: ${JSON.stringify({ text: "RAG retrieves, then generates." })}\n\nevent: done\ndata: ${JSON.stringify(done)}\n\n`,
    })
  })
  let started = false
  await page.route(`${API}/api/evidence-map?*`, (route) =>
    started
      ? route.fulfill({ json: { status: "building", map: null, error: null, stage }, headers: cors(route) })
      : route.fulfill({ status: 404, json: { detail: "Map not found" }, headers: cors(route) })
  )
  await page.route(`${API}/api/evidence-map`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    started = true
    await new Promise<void>((resolve) => (finish = resolve))
    return route.fulfill({ json: { status: "ready", map: example, error: null }, headers: cors(route) })
  })

  await chip(page).click()
  await appInput(page).fill("How do RAG systems work?")
  await page.getByLabel("Submit research query").click()

  const building = page.getByRole("button", { name: "Building map" })
  await expect(building).toHaveAttribute("aria-busy", "true")
  await expect(page.getByText("Reading sources")).toBeVisible()
  stage = "finding"
  await expect(page.getByText("Finding the steps")).toBeVisible()
  stage = "checking"
  await expect(page.getByText("Checking quotes")).toBeVisible()
  finish()
  await expect(page.getByRole("button", { name: "View map", exact: true })).toBeVisible()
  await expect(building).toHaveCount(0)
})
