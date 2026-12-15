import { appInput, createConfirmedUser, expect, signIn, test, uniqueEmail } from "./helpers"

const PASSWORD = "e2e-Password-123456"

const LONG_COMMAND = `awk '{count[$0]++} END {for (line in count) print count[line], line}' filename.txt | sort -rn | head -n 20 | cut -c1-200`

test("a long line in a code block scrolls inside the answer instead of running off the screen", async ({ page }) => {
  const email = uniqueEmail("code")
  await createConfirmedUser(email, PASSWORD)

  await page.route("http://127.0.0.1:9/api/research/stream", (route) => {
    const answer = `## Counting lines\n\nRun this:\n\n\`\`\`sh\n${LONG_COMMAND}\n\`\`\`\n\nThat prints the twenty most common lines.`
    const done = { session_id: "e2e-code", citations: [], metadata: {} }
    return route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "access-control-allow-origin": route.request().headers()["origin"] ?? "*",
        "access-control-allow-credentials": "true",
      },
      body: `event: token\ndata: ${JSON.stringify({ text: answer })}\n\nevent: done\ndata: ${JSON.stringify(done)}\n\n`,
    })
  })

  await page.setViewportSize({ width: 500, height: 800 })
  await page.goto("/sign-in")
  await signIn(page, email, PASSWORD)
  await expect(page).toHaveURL(/\/app$/)

  await appInput(page).fill("How do I count the most common lines in a file?")
  await page.getByLabel("Submit research query").click()

  const block = page.locator(".prose pre").first()
  await expect(block).toBeVisible()

  const layout = await block.evaluate((pre) => {
    const prose = pre.closest(".prose") as HTMLElement
    pre.scrollLeft = 120
    return {
      overflowX: getComputedStyle(pre).overflowX,
      contentWiderThanBox: pre.scrollWidth > pre.clientWidth,
      scrolledPx: pre.scrollLeft,
      boxRight: Math.round(pre.getBoundingClientRect().right),
      proseRight: Math.round(prose.getBoundingClientRect().right),
    }
  })

  expect(layout.contentWiderThanBox).toBe(true)
  expect(layout.overflowX).toMatch(/auto|scroll/)
  expect(layout.scrolledPx).toBeGreaterThan(0)
  expect(layout.boxRight).toBeLessThanOrEqual(layout.proseRight + 1)
})
