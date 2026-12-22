// Voice mode's mic would hear a report still playing and send it as a question.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

vi.mock("@/lib/auth-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-fetch")>()),
  authPost: vi.fn(async () => ({ audio: btoa("mp3"), cost: 0 })),
}))
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }))

const { AudioPlayer, PAUSE_REPORT_AUDIO } = await import("@/components/research/audio-player")

let pause: ReturnType<typeof vi.fn>

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:report")
  pause = vi.fn()
  HTMLMediaElement.prototype.pause = pause as unknown as HTMLMediaElement["pause"]
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it("pauses the report's audio when voice mode opens", async () => {
  render(<AudioPlayer text="Fusion power joins light atoms." />)
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Generate Audio/ }))
  })
  expect(pause).not.toHaveBeenCalled()
  act(() => {
    window.dispatchEvent(new Event(PAUSE_REPORT_AUDIO))
  })
  expect(pause).toHaveBeenCalledTimes(1)
})
