import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { AxiosError, AxiosHeaders } from "axios"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import rag from "../fixtures/evidence-map/rag.json"

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }),
}))

const authGet = vi.fn()
const authPost = vi.fn()
vi.mock("@/lib/auth-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-fetch")>()),
  authGet: (...args: unknown[]) => authGet(...args),
  authPost: (...args: unknown[]) => authPost(...args),
}))

const refreshHistory = vi.fn()
vi.mock("@/lib/api", () => ({ refreshHistory: () => refreshHistory() }))

const { RateLimitedError, UnauthenticatedError } = await import("@/lib/auth-fetch")
const { MapAction } = await import("@/components/evidence-map/map-action")
const { COPY, POLL_MS, forgetMapViews } = await import("@/components/evidence-map/use-evidence-map")

const SESSION = "33333333-3333-3333-3333-333333333333"
const ANSWER = "55555555-5555-5555-5555-555555555555"
const OPEN = { available: true, reason: null, status: null } as const
const READY = { status: "ready", map: rag, error: null }

function httpError(status: number, data: unknown = {}) {
  const config = { headers: new AxiosHeaders() }
  return new AxiosError("refused", String(status), config, null, {
    status,
    statusText: "",
    data,
    headers: {},
    config,
  })
}

const offlineError = () => new AxiosError("Network Error", "ERR_NETWORK", { headers: new AxiosHeaders() })

const onOpen = vi.fn()

function renderAction(state: object | undefined = OPEN) {
  return render(<MapAction sessionId={SESSION} messageId={ANSWER} state={state as never} onOpen={onOpen} />)
}

const mapButton = () => screen.getByRole("button", { name: "Map the evidence" })
const tryAgain = () => screen.queryByRole("button", { name: "Try again" })
const status = () => screen.getByRole("status")
const buildingButton = () => screen.getByRole("button", { name: "Building map" })
const building = (stage: string) => ({ status: "building", map: null, error: null, stage })

beforeEach(() => {
  forgetMapViews()
  authGet.mockReset()
  authPost.mockReset()
  onOpen.mockReset()
  refreshHistory.mockReset()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe("MapAction visibility", () => {
  it("renders nothing when the backend sends no evidence_map (flag off)", () => {
    const { container } = render(<MapAction sessionId={SESSION} messageId={ANSWER} onOpen={onOpen} />)
    expect(container.innerHTML).toBe("")
  })

  it("renders nothing when the answer can't be mapped", () => {
    for (const reason of ["followup", "no_sources", "not_saved"]) {
      const { container } = renderAction({ available: false, reason, status: null })
      expect(container.innerHTML).toBe("")
      cleanup()
    }
  })

  it("shows the button and what a map costs when one is available", () => {
    renderAction()
    expect(mapButton()).toBeEnabled()
    expect(screen.getByText("Uses 1 extra run")).toBeInTheDocument()
  })

  it("draws the map icon on the button and is 44px tall on phones", () => {
    renderAction()
    expect(mapButton().querySelector("svg")).not.toBeNull()
    expect(mapButton().className).toMatch(/(^| )h-11( |$)/)
    expect(mapButton().className).toContain("lg:h-9")
  })
})

describe("MapAction building", () => {
  it("checks with GET first and builds with POST only when there's no map yet", async () => {
    authGet.mockRejectedValue(httpError(404, { detail: "Map not found" }))
    authPost.mockResolvedValue(READY)
    renderAction()

    fireEvent.click(mapButton())

    await screen.findByRole("button", { name: "View map" })
    expect(authGet).toHaveBeenCalledTimes(1)
    expect(authGet.mock.calls[0][1]).toEqual({ params: { session_id: SESSION, message_id: ANSWER } })
    expect(authPost).toHaveBeenCalledTimes(1)
    expect(authPost.mock.calls[0][1]).toEqual({ session_id: SESSION, message_id: ANSWER })
    expect(authGet.mock.invocationCallOrder[0]).toBeLessThan(authPost.mock.invocationCallOrder[0])
  })

  it("uses an existing map without building again", async () => {
    authGet.mockResolvedValue(READY)
    renderAction()

    fireEvent.click(mapButton())

    await screen.findByRole("button", { name: "View map" })
    expect(authPost).not.toHaveBeenCalled()
  })

  it("builds again when the last try failed", async () => {
    authGet.mockResolvedValue({ status: "failed", map: null, error: "model_error" })
    authPost.mockResolvedValue(READY)
    renderAction()

    fireEvent.click(mapButton())

    await screen.findByRole("button", { name: "View map" })
    expect(authPost).toHaveBeenCalledTimes(1)
  })

  it("shows a busy Building map button with the stage the build is really at", async () => {
    vi.useFakeTimers()
    authGet
      .mockRejectedValueOnce(httpError(404))
      .mockResolvedValueOnce(building("finding"))
      .mockResolvedValueOnce(building("checking"))
    let finish: (value: unknown) => void = () => {}
    authPost.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    renderAction()

    await act(async () => fireEvent.click(mapButton()))
    expect(buildingButton()).toHaveAttribute("aria-busy", "true")
    expect(buildingButton()).toHaveAttribute("aria-disabled", "true")
    expect(status()).toHaveTextContent("Reading sources")
    await act(async () => vi.advanceTimersByTime(POLL_MS))
    expect(status()).toHaveTextContent("Finding the steps")
    await act(async () => vi.advanceTimersByTime(POLL_MS))
    expect(status()).toHaveTextContent("Checking quotes")
    expect(document.body.textContent).not.toMatch(/%|of \d+|seconds/)

    fireEvent.click(buildingButton())
    expect(authPost).toHaveBeenCalledTimes(1)
    await act(async () => finish(READY))
    expect(screen.getByRole("button", { name: "View map" })).toBeInTheDocument()
    expect(status()).not.toHaveTextContent("Checking quotes")
  })

  it.each([
    ["a 404", () => Promise.reject(httpError(404))],
    ["a dropped connection", () => Promise.reject(offlineError())],
    ["a failed status", () => Promise.resolve({ status: "failed", map: null, error: "timeout" })],
  ])("while its own request is running, %s from the stage check changes nothing", async (_, answer) => {
    vi.useFakeTimers()
    authGet.mockRejectedValueOnce(httpError(404)).mockImplementation(answer)
    authPost.mockReturnValue(new Promise(() => {}))
    renderAction()

    await act(async () => fireEvent.click(mapButton()))
    await act(async () => vi.advanceTimersByTime(POLL_MS))

    expect(authGet).toHaveBeenCalledTimes(2)
    expect(buildingButton()).toBeInTheDocument()
    expect(status()).toHaveTextContent("Reading sources")
  })

  it("a stage that arrives after the map is ready can't bring Building map back", async () => {
    vi.useFakeTimers()
    let late: (value: unknown) => void = () => {}
    authGet
      .mockRejectedValueOnce(httpError(404))
      .mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
    let finish: (value: unknown) => void = () => {}
    authPost.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    renderAction()

    await act(async () => fireEvent.click(mapButton()))
    await act(async () => vi.advanceTimersByTime(POLL_MS))
    await act(async () => {
      finish(READY)
      late(building("checking"))
    })

    expect(screen.getByRole("button", { name: "View map" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Building map" })).toBeNull()
  })

  it("after a reload, a slow old reply can't bring Building map back once the map is ready", async () => {
    vi.useFakeTimers()
    let slow: (value: unknown) => void = () => {}
    authGet.mockReturnValueOnce(new Promise((resolve) => (slow = resolve))).mockResolvedValueOnce(READY)
    renderAction({ ...OPEN, status: "building" })
    await act(async () => vi.advanceTimersByTime(POLL_MS))
    await act(async () => vi.advanceTimersByTime(POLL_MS))
    expect(screen.getByRole("button", { name: "View map" })).toBeInTheDocument()

    await act(async () => slow(building("checking")))

    expect(screen.getByRole("button", { name: "View map" })).toBeInTheDocument()
  })

  it("a slow old reply can't move the stage backwards", async () => {
    vi.useFakeTimers()
    let slow: (value: unknown) => void = () => {}
    authGet
      .mockRejectedValueOnce(httpError(404))
      .mockReturnValueOnce(new Promise((resolve) => (slow = resolve)))
      .mockResolvedValueOnce(building("checking"))
    authPost.mockReturnValue(new Promise(() => {}))
    renderAction()
    await act(async () => fireEvent.click(mapButton()))
    await act(async () => vi.advanceTimersByTime(POLL_MS))
    await act(async () => vi.advanceTimersByTime(POLL_MS))
    expect(status()).toHaveTextContent("Checking quotes")

    await act(async () => slow(building("finding")))

    expect(status()).toHaveTextContent("Checking quotes")
  })

  it("names no stage until it knows one", () => {
    renderAction({ ...OPEN, status: "building" })
    expect(buildingButton()).toBeInTheDocument()
    expect(status()).toHaveTextContent(/^Building map\.$/)
  })

  it("after a reload mid-build, checks GET every few seconds until the map is ready", async () => {
    vi.useFakeTimers()
    authGet
      .mockResolvedValueOnce({ status: "building", map: null, error: null })
      .mockResolvedValueOnce(READY)
    renderAction({ ...OPEN, status: "building" })
    expect(status()).toHaveTextContent("Building map")

    await act(async () => vi.advanceTimersByTime(POLL_MS))
    expect(authGet).toHaveBeenCalledTimes(1)
    await act(async () => vi.advanceTimersByTime(POLL_MS))
    expect(authGet).toHaveBeenCalledTimes(2)
    expect(screen.getByRole("button", { name: "View map" })).toBeInTheDocument()

    await act(async () => vi.advanceTimersByTime(POLL_MS * 3))
    expect(authGet).toHaveBeenCalledTimes(2)
    expect(authPost).not.toHaveBeenCalled()
  })

  it("a build already running elsewhere switches to polling", async () => {
    authGet.mockRejectedValueOnce(httpError(404))
    authPost.mockRejectedValue(
      httpError(409, { detail: { code: "in_progress", message: "This map is already being built." } })
    )
    renderAction()

    fireEvent.click(mapButton())

    await waitFor(() => expect(status()).toHaveTextContent("Building map"))
  })

  it("a build already running elsewhere keeps checking until the map is ready", async () => {
    vi.useFakeTimers()
    authGet.mockRejectedValueOnce(httpError(404)).mockResolvedValueOnce(READY)
    let refuse: (error: unknown) => void = () => {}
    authPost.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
    renderAction()

    await act(async () => fireEvent.click(mapButton()))
    expect(status()).toHaveTextContent("Building map")
    await act(async () =>
      refuse(httpError(409, { detail: { code: "in_progress", message: "This map is already being built." } }))
    )
    await act(async () => vi.advanceTimersByTime(POLL_MS))

    expect(authGet).toHaveBeenCalledTimes(2)
    expect(screen.getByRole("button", { name: "View map" })).toBeInTheDocument()
  })

  it("past the time limit, says the build failed only after one more check", async () => {
    vi.useFakeTimers()
    authGet.mockResolvedValue({ status: "building", map: null, error: null })
    renderAction({ ...OPEN, status: "building" })

    await act(async () => vi.advanceTimersByTime(6 * 60 * 1000 + POLL_MS))

    expect(status()).toHaveTextContent(COPY.failed)
    expect(tryAgain()).not.toBeNull()
  })

  it("a tab hidden past the time limit checks again before giving up", async () => {
    vi.useFakeTimers()
    authGet.mockResolvedValue(READY)
    renderAction({ ...OPEN, status: "building" })
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true })
    try {
      await act(async () => vi.advanceTimersByTime(7 * 60 * 1000))
      expect(authGet).not.toHaveBeenCalled()
    } finally {
      delete (document as { hidden?: boolean }).hidden
    }

    await act(async () => vi.advanceTimersByTime(POLL_MS))

    expect(screen.getByRole("button", { name: "View map" })).toBeInTheDocument()
  })

  it("keeps keyboard focus in the control while it builds, then moves it to View map", async () => {
    authGet.mockRejectedValueOnce(httpError(404))
    let finish: (value: unknown) => void = () => {}
    authPost.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    renderAction()
    mapButton().focus()

    fireEvent.click(mapButton())
    await waitFor(() => expect(status()).toHaveTextContent("Building map"))
    expect(buildingButton()).toHaveFocus()

    await act(async () => finish(READY))
    expect(screen.getByRole("button", { name: "View map" })).toHaveFocus()
  })
})

describe("MapAction states", () => {
  async function clickWith(postError: unknown) {
    authGet.mockRejectedValue(httpError(404))
    authPost.mockRejectedValue(postError)
    renderAction()
    fireEvent.click(mapButton())
    await waitFor(() => expect(status().textContent).not.toMatch(/^$|Building/))
  }

  it("failed: says so and offers Try again, which checks GET again", async () => {
    await clickWith(httpError(502, { detail: COPY.failed }))
    expect(status()).toHaveTextContent(COPY.failed)
    expect(status().previousElementSibling?.tagName.toLowerCase()).toBe("svg")
    authGet.mockResolvedValue(READY)

    fireEvent.click(tryAgain()!)

    await screen.findByRole("button", { name: "View map" })
    expect(authGet).toHaveBeenCalledTimes(3)
  })

  it("only the failed state carries the alert icon", async () => {
    await clickWith(new RateLimitedError(COPY.busy, 30, null))
    expect(status()).toHaveTextContent(COPY.busy)
    expect(status().previousElementSibling).toBeNull()
  })

  it("no map: shows the backend's message and no Try again", async () => {
    authGet.mockRejectedValue(httpError(404))
    authPost.mockResolvedValue({ status: "no_map", map: null, error: null, message: "Too little is backed." })
    renderAction()
    fireEvent.click(mapButton())

    await waitFor(() => expect(status()).toHaveTextContent("Too little is backed."))
    expect(tryAgain()).toBeNull()
  })

  it("busy: shows the message and offers Try again", async () => {
    await clickWith(new RateLimitedError(COPY.busy, 30, null))
    expect(status()).toHaveTextContent(COPY.busy)
    expect(tryAgain()).not.toBeNull()
  })

  it("daily limit: shows the reset time and no Try again", async () => {
    const message = "You've reached today's usage limit. It resets in 5 hours."
    await clickWith(new RateLimitedError(message, 30, "user"))
    expect(status()).toHaveTextContent(message)
    expect(tryAgain()).toBeNull()
  })

  it("everyone's budget is spent: unavailable, no Try again", async () => {
    await clickWith(new RateLimitedError("Research is unavailable right now.", 30, "global"))
    expect(status()).toHaveTextContent("Research is unavailable right now.")
    expect(tryAgain()).toBeNull()
  })

  it("maps unavailable (503): no Try again", async () => {
    await clickWith(httpError(503, { detail: "Evidence maps aren't available right now." }))
    expect(status()).toHaveTextContent(COPY.unavailable)
    expect(tryAgain()).toBeNull()
  })

  it("too many tries: shows the backend's message and no Try again", async () => {
    const message = "This map couldn't be built after 3 tries. You can try again in 24 hours."
    await clickWith(httpError(409, { detail: { code: "too_many_attempts", message } }))
    expect(status()).toHaveTextContent(message)
    expect(tryAgain()).toBeNull()
  })

  it("too many tries from history: no button at all", () => {
    renderAction({ ...OPEN, status: "too_many_attempts" })
    expect(status()).toHaveTextContent(COPY.tooManyAttempts)
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("failed from history: offers Try again straight away", () => {
    renderAction({ ...OPEN, status: "failed" })
    expect(status()).toHaveTextContent(COPY.failed)
    expect(tryAgain()).not.toBeNull()
  })

  it("signed out: says so with a sign-in link that comes back here", async () => {
    authGet.mockRejectedValue(new UnauthenticatedError())
    renderAction()
    fireEvent.click(mapButton())

    await waitFor(() => expect(status()).toHaveTextContent(COPY.signedOut))
    const link = screen.getByRole("link", { name: "Sign in" })
    expect(link.getAttribute("href")).toBe(`/sign-in?next=${encodeURIComponent("/")}`)
    expect(tryAgain()).toBeNull()
  })

  it("offline: says so, then checks again when the connection is back", async () => {
    authGet.mockRejectedValueOnce(offlineError())
    renderAction()
    fireEvent.click(mapButton())
    await waitFor(() => expect(status()).toHaveTextContent(COPY.offline))
    expect(tryAgain()).not.toBeNull()
    authGet.mockResolvedValue(READY)

    await act(async () => window.dispatchEvent(new Event("online")))

    await screen.findByRole("button", { name: "View map" })
    expect(authGet).toHaveBeenCalledTimes(2)
  })
})

describe("MapAction view map", () => {
  it("a map ready from history loads with GET and opens", async () => {
    authGet.mockResolvedValue(READY)
    renderAction({ ...OPEN, status: "ready" })

    const view = screen.getByRole("button", { name: "View map" })
    fireEvent.click(view)

    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1))
    expect(onOpen.mock.calls[0][0]).toEqual(rag)
    expect(onOpen.mock.calls[0][1]).toBe(view)
    expect(authPost).not.toHaveBeenCalled()
  })

  it("a map just built opens without another request", async () => {
    authGet.mockResolvedValueOnce(READY)
    renderAction()
    fireEvent.click(mapButton())
    fireEvent.click(await screen.findByRole("button", { name: "View map" }))

    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1))
    expect(authGet).toHaveBeenCalledTimes(1)
  })
})

describe("MapAction started by the chip", () => {
  let n = 0
  const nextAnswer = () => `55555555-5555-5555-5555-${String(++n).padStart(12, "0")}`
  const renderAuto = (messageId: string, props: object = {}) =>
    render(
      <MapAction sessionId={SESSION} messageId={messageId} state={OPEN} onOpen={onOpen} autoStart {...props} />
    )

  beforeEach(() => window.localStorage.clear())

  describe("the notice above the follow-up box", () => {
    let slot: HTMLDivElement
    const notice = () => slot.querySelector("[data-map-notice]")
    beforeEach(() => {
      slot = document.createElement("div")
      slot.id = "map-notice"
      document.body.appendChild(slot)
      Element.prototype.scrollIntoView = vi.fn()
    })
    afterEach(() => slot.remove())

    it("says the map is building, then offers it when ready, and goes away once opened", async () => {
      let finish: (value: unknown) => void = () => {}
      authGet.mockRejectedValue(httpError(404))
      authPost.mockReturnValue(new Promise((resolve) => (finish = resolve)))
      renderAuto(nextAnswer())
      await waitFor(() => expect(notice()).toHaveTextContent("Building map"))
      await act(async () => finish(READY))
      const view = await screen.findByRole("button", { name: "Map ready · View map" })
      expect(slot).toContainElement(view)
      fireEvent.click(view)
      await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1))
      expect(notice()).toBeNull()
    })

    it("after a failure, See why moves focus to the reason and builds nothing", async () => {
      authGet.mockRejectedValue(httpError(404))
      authPost.mockRejectedValue(httpError(502, { detail: COPY.failed }))
      renderAuto(nextAnswer())
      const why = await screen.findByRole("button", { name: "Map not built · See why" })
      fireEvent.click(why)
      expect(status()).toHaveFocus()
      expect(authPost).toHaveBeenCalledTimes(1)
      expect(notice()).toBeNull()
    })

    it("counts the inline control as hidden while the follow-up bar covers it", async () => {
      let margin: string | undefined
      let report: (entries: { isIntersecting: boolean }[]) => void = () => {}
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          constructor(cb: typeof report, options?: { rootMargin?: string }) {
            report = cb
            margin = options?.rootMargin
          }
          observe() {}
          disconnect() {}
        }
      )
      let finish: (value: unknown) => void = () => {}
      authGet.mockRejectedValue(httpError(404))
      authPost.mockReturnValue(new Promise((resolve) => (finish = resolve)))
      renderAuto(nextAnswer())
      await waitFor(() => expect(margin).toBeDefined())
      expect(Number(margin!.split(" ")[2].replace("px", ""))).toBeLessThanOrEqual(-120)
      act(() => report([{ isIntersecting: true }]))
      expect(notice()).toBeNull()
      act(() => report([{ isIntersecting: false }]))
      expect(notice()).toHaveTextContent("Building map")
      await act(async () => finish(READY))
      vi.unstubAllGlobals()
    })

    it("isn't shown for a map the user asked for with a click", async () => {
      authGet.mockRejectedValue(httpError(404))
      authPost.mockResolvedValue(READY)
      renderAction()
      fireEvent.click(mapButton())
      await screen.findByRole("button", { name: "View map" })
      expect(notice()).toBeNull()
    })
  })

  it("builds once with no click: GET, then POST", async () => {
    const id = nextAnswer()
    authGet.mockRejectedValue(httpError(404))
    authPost.mockResolvedValue(READY)
    renderAuto(id)
    await screen.findByRole("button", { name: "View map" })
    expect(authGet).toHaveBeenCalledTimes(1)
    expect(authPost).toHaveBeenCalledTimes(1)
  })

  it("never starts a second build for the same answer, even after re-renders and a remount", async () => {
    const id = nextAnswer()
    authGet.mockRejectedValue(httpError(404))
    authPost.mockResolvedValue(READY)
    const first = renderAuto(id)
    await screen.findByRole("button", { name: "View map" })
    first.rerender(<MapAction sessionId={SESSION} messageId={id} state={OPEN} onOpen={onOpen} autoStart />)
    first.unmount()
    renderAuto(id)
    await act(async () => {})
    expect(authPost).toHaveBeenCalledTimes(1)
    expect(screen.getByRole("button", { name: "View map" })).toBeInTheDocument()
  })

  it("keeps a failed automatic build failed after a remount with the stream's stale state", async () => {
    const id = nextAnswer()
    authGet.mockRejectedValue(httpError(404))
    authPost.mockRejectedValue(httpError(502, { detail: COPY.failed }))
    const first = renderAuto(id)
    await waitFor(() => expect(status()).toHaveTextContent(COPY.failed))
    first.unmount()
    renderAuto(id)
    await act(async () => {})
    expect(status()).toHaveTextContent(COPY.failed)
    expect(screen.queryByText("Uses 1 extra run")).toBeNull()
    expect(authPost).toHaveBeenCalledTimes(1)
  })

  it("the third failure in a row says too many tries, with no Try again", async () => {
    const id = nextAnswer()
    authGet.mockRejectedValueOnce(httpError(404))
    authGet.mockResolvedValue({ status: "too_many_attempts", map: null, error: "model_error" })
    authPost.mockRejectedValue(httpError(502, { detail: COPY.failed }))
    renderAuto(id)
    await waitFor(() => expect(status()).toHaveTextContent(COPY.tooManyAttempts))
    expect(tryAgain()).toBeNull()
    expect(authPost).toHaveBeenCalledTimes(1)
  })

  it("a failed automatic build is never retried: after leaving and coming back, only Try again builds", async () => {
    const id = nextAnswer()
    authGet.mockRejectedValue(httpError(404))
    authPost.mockRejectedValue(httpError(502, { detail: COPY.failed }))
    const first = renderAuto(id)
    await waitFor(() => expect(status()).toHaveTextContent(COPY.failed))
    expect(authPost).toHaveBeenCalledTimes(1)

    first.unmount()
    render(
      <MapAction
        sessionId={SESSION}
        messageId={id}
        state={{ available: true, reason: null, status: "failed" }}
        onOpen={onOpen}
      />
    )
    await act(async () => {})
    expect(status()).toHaveTextContent(COPY.failed)
    expect(authPost).toHaveBeenCalledTimes(1)

    authPost.mockResolvedValue(READY)
    fireEvent.click(tryAgain()!)
    await screen.findByRole("button", { name: "View map" })
    expect(authPost).toHaveBeenCalledTimes(2)
  })

  it("coming back online only checks: GET, never POST", async () => {
    authGet.mockRejectedValueOnce(offlineError())
    renderAction()
    fireEvent.click(mapButton())
    await waitFor(() => expect(status()).toHaveTextContent(COPY.offline))
    authGet.mockRejectedValue(httpError(404))

    await act(async () => window.dispatchEvent(new Event("online")))

    await screen.findByRole("button", { name: "Map the evidence" })
    expect(authPost).not.toHaveBeenCalled()
  })

  it("marks the New tag seen when a map finishes, not when one starts", async () => {
    const id = nextAnswer()
    authGet.mockRejectedValue(httpError(404))
    let finish: (value: unknown) => void = () => {}
    authPost.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    renderAuto(id)
    await waitFor(() => expect(status()).toHaveTextContent("Building map"))
    expect(window.localStorage.getItem("evidenceMapNewSeen")).toBeNull()

    await act(async () => finish(READY))
    await screen.findByRole("button", { name: "View map" })
    expect(window.localStorage.getItem("evidenceMapNewSeen")).toBe("1")
  })

  it("announces Building map and then Map ready without moving focus", async () => {
    const id = nextAnswer()
    const elsewhere = document.createElement("button")
    document.body.appendChild(elsewhere)
    elsewhere.focus()
    authGet.mockRejectedValue(httpError(404))
    let finish: (value: unknown) => void = () => {}
    authPost.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    renderAuto(id)

    await waitFor(() => expect(status()).toHaveTextContent("Building map"))
    expect(status()).toHaveAttribute("aria-live", "polite")
    expect(elsewhere).toHaveFocus()

    await act(async () => finish(READY))
    await waitFor(() => expect(status()).toHaveTextContent("Map ready."))
    expect(elsewhere).toHaveFocus()
    elsewhere.remove()
  })

  it.each([
    ["no_sources", false, "This answer has no saved sources, so it can't be mapped."],
    ["not_saved", false, "This answer wasn't saved, so it can't be mapped."],
    ["not_saved", true, "This answer came from an earlier chat. Open it from History to map it."],
  ])("says why it can't map (%s, cached %s)", (reason, cached, line) => {
    render(
      <MapAction
        sessionId={SESSION}
        messageId={nextAnswer()}
        state={{ available: false, reason: reason as "no_sources", status: null }}
        onOpen={onOpen}
        autoStart
        cached={cached}
      />
    )
    expect(screen.getByText(line)).toBeInTheDocument()
    expect(authGet).not.toHaveBeenCalled()
  })

  it("says nothing about mapping when the chip was off", () => {
    const { container } = render(
      <MapAction
        sessionId={SESSION}
        messageId={nextAnswer()}
        state={{ available: false, reason: "no_sources", status: null }}
        onOpen={onOpen}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })
})

describe("MapAction counts and the History mark", () => {
  const withGaps = (gaps: number, steps = rag.steps) => ({
    ...rag,
    steps,
    things_to_know: [
      { label: "A caveat", kind: "caveat", quotes: [] },
      ...Array.from({ length: gaps }, (_, i) => ({ label: `Gap ${i}`, kind: "gap", quotes: [] })),
    ],
  })

  it("shows a saved map's counts without fetching it", () => {
    renderAction({ ...OPEN, status: "ready", counts: { steps: 6, gaps: 2 } })
    expect(screen.getByText("6 steps · 2 gaps")).toBeInTheDocument()
    expect(authGet).not.toHaveBeenCalled()
  })

  it("leaves gaps out when there are none, and says 1 step and 1 gap", () => {
    renderAction({ ...OPEN, status: "ready", counts: { steps: 6, gaps: 0 } })
    expect(screen.getByText("6 steps")).toBeInTheDocument()
    cleanup()
    renderAction({ ...OPEN, status: "ready", counts: { steps: 1, gaps: 1 } })
    expect(screen.getByText("1 step · 1 gap")).toBeInTheDocument()
  })

  it("shows no counts when the backend sent none", () => {
    renderAction({ ...OPEN, status: "ready" })
    expect(screen.queryByText(/ steps?/)).toBeNull()
  })

  it("counts a map built just now and refreshes History once", async () => {
    authGet.mockRejectedValue(httpError(404))
    authPost.mockResolvedValue({ status: "ready", map: withGaps(1), error: null })
    renderAction()
    fireEvent.click(mapButton())
    expect(await screen.findByText(`${rag.steps.length} steps · 1 gap`)).toBeInTheDocument()
    expect(refreshHistory).toHaveBeenCalledTimes(1)
  })

  it("refreshes History when a build finishes after a reload", async () => {
    vi.useFakeTimers()
    authGet.mockResolvedValue(READY)
    renderAction({ ...OPEN, status: "building" })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS)
    })
    expect(refreshHistory).toHaveBeenCalledTimes(1)
  })

  it("opening a map that was already ready doesn't refresh History", async () => {
    authGet.mockResolvedValue(READY)
    renderAction({ ...OPEN, status: "ready" })
    fireEvent.click(screen.getByRole("button", { name: "View map" }))
    await waitFor(() => expect(onOpen).toHaveBeenCalled())
    expect(refreshHistory).not.toHaveBeenCalled()
  })
})
