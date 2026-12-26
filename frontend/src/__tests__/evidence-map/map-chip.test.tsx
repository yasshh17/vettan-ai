import { useState } from "react"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }),
}))
vi.mock("@/lib/api", () => ({ refreshHistory: vi.fn(), confirmSessionSaved: vi.fn(async () => true) }))
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }))

const authGet = vi.fn()
vi.mock("@/lib/auth-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-fetch")>()),
  authGet: (...args: unknown[]) => authGet(...args),
}))

const streamResearch = vi.fn()
vi.mock("@/lib/research-stream", () => ({
  streamResearch: (...args: unknown[]) => streamResearch(...args),
}))

const { MapChip, CHIP_HINT, useMapPlaceholder } = await import("@/components/evidence-map/map-chip")
const { useMapsEnabled } = await import("@/components/evidence-map/use-maps-enabled")
const { NEW_SEEN_KEY } = await import("@/components/evidence-map/use-evidence-map")
const { StickySearchBar } = await import("@/components/research/sticky-search-bar")

function Home() {
  const enabled = useMapsEnabled()
  const [on, setOn] = useState(false)
  return enabled ? <MapChip on={on} onChange={setOn} explain={false} /> : <p>no chip</p>
}

const chip = () => screen.getByRole("switch", { name: /Evidence map/ })

beforeEach(() => {
  authGet.mockReset()
  streamResearch.mockReset()
  window.localStorage.clear()
})

afterEach(cleanup)

describe("Evidence map chip: when it shows", () => {
  it("shows when the backend says maps are on", async () => {
    authGet.mockResolvedValue({ enabled: true })
    render(<Home />)
    expect(await screen.findByRole("switch")).toBeInTheDocument()
    expect(authGet).toHaveBeenCalledWith(expect.stringMatching(/\/api\/evidence-map\/enabled$/))
  })

  it("stays hidden when the backend says maps are off", async () => {
    authGet.mockResolvedValue({ enabled: false })
    render(<Home />)
    await waitFor(() => expect(authGet).toHaveBeenCalled())
    expect(screen.queryByRole("switch")).toBeNull()
  })

  it("stays hidden when the check fails", async () => {
    authGet.mockRejectedValue(new Error("offline"))
    render(<Home />)
    await waitFor(() => expect(authGet).toHaveBeenCalled())
    expect(screen.queryByRole("switch")).toBeNull()
  })
})

describe("Evidence map chip: the switch", () => {
  beforeEach(() => authGet.mockResolvedValue({ enabled: true }))

  it("starts off and flips with a click", async () => {
    render(<Home />)
    expect(await screen.findByRole("switch")).toHaveAttribute("aria-checked", "false")
    fireEvent.click(chip())
    expect(chip()).toHaveAttribute("aria-checked", "true")
    fireEvent.click(chip())
    expect(chip()).toHaveAttribute("aria-checked", "false")
  })

  it("is a real button, so Space and Enter work from the keyboard", async () => {
    render(<Home />)
    expect((await screen.findByRole("switch")).tagName).toBe("BUTTON")
    expect(chip()).toHaveAttribute("type", "button")
  })

  it("is off again on every new page load and saves nothing about on or off", async () => {
    const first = render(<Home />)
    fireEvent.click(await screen.findByRole("switch"))
    expect(chip()).toHaveAttribute("aria-checked", "true")
    first.unmount()
    render(<Home />)
    expect(await screen.findByRole("switch")).toHaveAttribute("aria-checked", "false")
    expect(Object.keys(window.localStorage)).toEqual([])
  })

  it("shows the exact hint only when on, linked for screen readers", async () => {
    render(<Home />)
    await screen.findByRole("switch")
    expect(screen.queryByText(CHIP_HINT)).toBeNull()
    fireEvent.click(chip())
    const hint = screen.getByText("You'll get your answer first, then the map. Uses 1 extra run.")
    expect(chip()).toHaveAttribute("aria-describedby", hint.id)
  })

  it("keeps the New tag until a first map has finished", async () => {
    const first = render(<Home />)
    expect(await screen.findByText("New")).toBeInTheDocument()
    first.unmount()
    window.localStorage.setItem(NEW_SEEN_KEY, "1")
    render(<Home />)
    await screen.findByRole("switch")
    expect(screen.queryByText("New")).toBeNull()
  })
})

describe("Evidence map chip: the explainer", () => {
  function Chip({ explain = true }: { explain?: boolean }) {
    const [on, setOn] = useState(false)
    return <MapChip on={on} onChange={setOn} explain={explain} />
  }
  const explainer = () => screen.queryByRole("tooltip")
  const hover = () => fireEvent.pointerEnter(chip().parentElement!, { pointerType: "mouse" })
  const tabTo = () => {
    fireEvent.keyDown(document.body, { key: "Tab" })
    act(() => chip().focus())
    fireEvent.keyUp(chip(), { key: "Tab" })
  }

  it("opens on mouse hover, stays while the pointer is over it, and closes when the pointer leaves", () => {
    render(<Chip />)
    expect(explainer()).toBeNull()
    hover()
    expect(explainer()).toHaveTextContent("Map the evidence")
    expect(explainer()).toHaveTextContent("Uses 1 extra run.")
    expect(chip().parentElement).toContainElement(explainer())
    fireEvent.pointerLeave(chip().parentElement!, { pointerType: "mouse" })
    expect(explainer()).toBeNull()
  })

  it("stays open for a keyboard user when the mouse passes over and leaves", () => {
    render(<Chip />)
    tabTo()
    hover()
    fireEvent.pointerLeave(chip().parentElement!, { pointerType: "mouse" })
    expect(explainer()).not.toBeNull()
  })

  it("opens on keyboard focus, describes the chip, and closes on blur", () => {
    render(<Chip />)
    tabTo()
    expect(explainer()).not.toBeNull()
    expect(chip()).toHaveAttribute("aria-describedby", explainer()!.id)
    act(() => chip().blur())
    expect(explainer()).toBeNull()
  })

  it("closes with Esc whether it was opened by hover or by focus", () => {
    render(<Chip />)
    hover()
    fireEvent.keyDown(window, { key: "Escape" })
    expect(explainer()).toBeNull()
    tabTo()
    expect(explainer()).not.toBeNull()
    fireEvent.keyDown(chip(), { key: "Escape" })
    expect(explainer()).toBeNull()
    expect(chip()).toHaveFocus()
  })

  it("stays away while the intro card is showing", () => {
    render(<Chip explain={false} />)
    hover()
    tabTo()
    expect(explainer()).toBeNull()
  })

  it("gives way to the hint when the switch is turned on, and doesn't pop back when it's turned off", () => {
    render(<Chip />)
    hover()
    fireEvent.click(chip())
    expect(explainer()).toBeNull()
    expect(screen.getByText(CHIP_HINT)).toBeInTheDocument()
    fireEvent.click(chip())
    expect(explainer()).toBeNull()
  })

  it("ignores touch, where a tap turns the switch on", () => {
    render(<Chip />)
    fireEvent.pointerEnter(chip().parentElement!, { pointerType: "touch" })
    expect(explainer()).toBeNull()
  })
})

describe("Evidence map chip: each question keeps its own choice", () => {
  function Bar({ onStreamEvent }: { onStreamEvent: (...args: unknown[]) => void }) {
    const [on, setOn] = useState(false)
    return (
      <>
        <MapChip on={on} onChange={setOn} explain={false} />
        <StickySearchBar
          onResultsUpdate={vi.fn()}
          isLoading={false}
          setIsLoading={vi.fn()}
          hasResults={false}
          onStreamEvent={(event, context) => {
            if (event.type === "submitted") setOn(false)
            onStreamEvent(event, context)
          }}
          mapAfterAnswer={on}
        />
      </>
    )
  }

  const ask = (text: string) => {
    fireEvent.change(screen.getByLabelText("Enter your research question"), { target: { value: text } })
    fireEvent.click(screen.getByLabelText("Submit research query"))
  }

  it("records the chip at send time, turns it off, and a second question can't overwrite the first", async () => {
    const finish: Array<() => void> = []
    streamResearch.mockImplementation(async function* () {
      await new Promise<void>((resolve) => finish.push(resolve))
      yield { type: "token", text: "answer" }
      yield { type: "done", session_id: "s", citations: [], metadata: {} }
    })
    const onStreamEvent = vi.fn()
    render(<Bar onStreamEvent={onStreamEvent} />)

    fireEvent.click(chip())
    ask("first question")
    expect(chip()).toHaveAttribute("aria-checked", "false")
    ask("second question")

    await waitFor(() => expect(finish).toHaveLength(2))
    finish[1]()
    finish[0]()
    await waitFor(() => expect(onStreamEvent.mock.calls.filter(([e]) => e.type === "done")).toHaveLength(2))
    const done = onStreamEvent.mock.calls.filter(([e]) => e.type === "done").map(([, c]) => c)
    expect(done.find((c) => c.query === "first question")?.mapAfter).toBe(true)
    expect(done.find((c) => c.query === "second question")?.mapAfter).toBeUndefined()
  })

  it("a Try asking suggestion that fills the box carries the chip too", async () => {
    streamResearch.mockImplementation(async function* () {})
    const onStreamEvent = vi.fn()
    render(<Bar onStreamEvent={onStreamEvent} />)
    fireEvent.click(chip())

    const input = screen.getByLabelText("Enter your research question") as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!
    setter.call(input, "How do RAG systems work?")
    input.dispatchEvent(new Event("input", { bubbles: true }))
    fireEvent.click(screen.getByLabelText("Submit research query"))

    const [, context] = onStreamEvent.mock.calls.find(([e]) => e.type === "submitted")!
    expect(context).toMatchObject({ query: "How do RAG systems work?", mapAfter: true })
  })
})

describe("Evidence map chip: the question box placeholder", () => {
  function setScreen(desktop: boolean) {
    window.matchMedia = ((query: string) => ({
      matches: desktop && query.includes("min-width"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia
  }
  function Placeholder({ on }: { on: boolean }) {
    return <p>{useMapPlaceholder(on) ?? "default"}</p>
  }

  it("keeps the usual placeholder while the chip is off", () => {
    setScreen(true)
    render(<Placeholder on={false} />)
    expect(screen.getByText("default")).toBeInTheDocument()
  })

  it("uses the full wording on desktop", () => {
    setScreen(true)
    render(<Placeholder on />)
    expect(screen.getByText("Ask a question to map its evidence...")).toBeInTheDocument()
  })

  it("uses a shorter wording on phones, so it isn't cut off", () => {
    setScreen(false)
    render(<Placeholder on />)
    expect(screen.getByText("Ask to map the evidence...")).toBeInTheDocument()
  })
})
