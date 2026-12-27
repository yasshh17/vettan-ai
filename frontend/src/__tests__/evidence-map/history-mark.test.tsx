import { act, cleanup, render, screen } from "@testing-library/react"
import { SWRConfig } from "swr"
import { afterEach, expect, it, vi } from "vitest"

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "alice" } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}))
vi.mock("@/components/auth/user-menu", () => ({ UserMenu: () => null }))

const chat = (id: string, query: string, extra = {}) => ({ id, query, created_at: "2026-12-01T00:00:00Z", ...extra })
const authGet = vi.fn()
vi.mock("@/lib/auth-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-fetch")>()),
  authGet: (...args: unknown[]) => authGet(...args),
}))

const { default: Sidebar } = await import("@/components/layout/sidebar")
const { refreshHistory } = await import("@/lib/api")

afterEach(cleanup)

it("marks only the chats that have a map", async () => {
  authGet.mockResolvedValue({
    sessions: [chat("a", "Mapped chat", { has_map: true }), chat("b", "Plain chat", { has_map: false }), chat("c", "Old reply")],
  })
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Sidebar isExpanded setIsExpanded={() => {}} />
    </SWRConfig>
  )
  await screen.findAllByText("Mapped chat")
  const marks = screen.getAllByRole("img", { name: "Has an evidence map" })
  expect(marks.length).toBe(screen.getAllByText("Mapped chat").length)
  for (const mark of marks) expect(mark.parentElement?.parentElement).toHaveTextContent("Mapped chat")
})

it("shows the mark when History refreshes, without a reload", async () => {
  authGet.mockResolvedValue({ sessions: [chat("a", "My chat", { has_map: false })] })
  render(<Sidebar isExpanded setIsExpanded={() => {}} />)
  await screen.findAllByText("My chat")
  expect(screen.queryByRole("img", { name: "Has an evidence map" })).toBeNull()

  authGet.mockResolvedValue({ sessions: [chat("a", "My chat", { has_map: true })] })
  await act(() => refreshHistory())
  expect(screen.getAllByRole("img", { name: "Has an evidence map" }).length).toBeGreaterThan(0)
})
