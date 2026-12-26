import { useRef, useState } from "react"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MapChip } from "@/components/evidence-map/map-chip"
import { INTRO_CLOSED_KEY, MapIntroCard, useIntroCard } from "@/components/evidence-map/map-intro-card"
import { NEW_SEEN_KEY } from "@/components/evidence-map/use-evidence-map"

const onExample = vi.fn()

function Home() {
  const [on, setOn] = useState(false)
  const chipRef = useRef<HTMLButtonElement>(null)
  const [introOpen, closeIntro] = useIntroCard()
  return (
    <>
      <MapChip ref={chipRef} on={on} onChange={setOn} explain={!introOpen} />
      {introOpen && (
        <MapIntroCard
          onExample={onExample}
          onClose={() => {
            closeIntro()
            chipRef.current?.focus()
          }}
        />
      )}
    </>
  )
}

const card = () => screen.queryByRole("region", { name: "About evidence maps" })
const closeButton = () => screen.getByRole("button", { name: "Close evidence map intro" })
const tryExample = () => screen.getByRole("button", { name: "Try an example" })
const chip = () => screen.getByRole("switch", { name: /Evidence map/ })

beforeEach(() => {
  window.localStorage.clear()
  onExample.mockReset()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("Evidence map intro card", () => {
  it("shows on a first visit and stays when the chip is turned on", () => {
    render(<Home />)
    expect(card()).toHaveTextContent(
      "See which source passage backs each step of an answer, and where the sources fall short."
    )
    fireEvent.click(chip())
    expect(card()).not.toBeNull()
  })

  it("once closed, stays closed after a reload", () => {
    const first = render(<Home />)
    fireEvent.click(closeButton())
    expect(card()).toBeNull()
    first.unmount()
    render(<Home />)
    expect(card()).toBeNull()
    expect(window.localStorage.getItem(INTRO_CLOSED_KEY)).toBe("1")
  })

  it("moves focus to the chip when closed, without opening the explainer it just replaced", () => {
    render(<Home />)
    fireEvent.keyDown(document.body, { key: "Tab" })
    act(() => closeButton().focus())
    fireEvent.click(closeButton())
    expect(chip()).toHaveFocus()
    expect(screen.queryByRole("tooltip")).toBeNull()
    act(() => chip().blur())
    fireEvent.keyDown(document.body, { key: "Tab" })
    act(() => chip().focus())
    expect(screen.getByRole("tooltip")).toBeInTheDocument()
  })

  it("opens the example from its own button and keeps the card and the New tag", async () => {
    render(<Home />)
    fireEvent.click(tryExample())
    await waitFor(() => expect(onExample).toHaveBeenCalledTimes(1))
    const [map, trigger] = onExample.mock.calls[0]
    expect(map.steps).toHaveLength(6)
    expect(trigger).toBe(tryExample())
    expect(card()).not.toBeNull()
    expect(screen.getByText("New")).toBeInTheDocument()
    expect(window.localStorage.getItem(NEW_SEEN_KEY)).toBeNull()
  })

  it("doesn't open the example over something else when the person has already left the home screen", async () => {
    const home = render(<Home />)
    fireEvent.click(tryExample())
    home.unmount()
    await act(async () => {
      await import("@/content/evidence-map-example.json")
    })
    expect(onExample).not.toHaveBeenCalled()
  })

  it("stays hidden when the browser can't remember that it was closed", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    render(<Home />)
    expect(card()).toBeNull()
  })
})
