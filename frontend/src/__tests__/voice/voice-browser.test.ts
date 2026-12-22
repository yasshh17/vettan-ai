import { afterEach, describe, expect, it, vi } from "vitest"

const authPost = vi.fn(async () => ({ audio: btoa("mp3") }))
vi.mock("@/lib/auth-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-fetch")>()),
  authPost: (...a: unknown[]) => authPost(...(a as [])),
}))
vi.mock("@/lib/api", () => ({ refreshHistory: vi.fn(), confirmSessionSaved: vi.fn(async () => true) }))

const { browserVoiceDeps, primeVoiceAudio } = await import("@/lib/voice/voice-browser")

afterEach(() => vi.clearAllMocks())

describe("voice mode in the browser", () => {
  it("asks /api/audio to leave out the report intro, which it would repeat before every chunk", async () => {
    URL.createObjectURL = vi.fn(() => "blob:chunk")
    await browserVoiceDeps().fetchSpeech("Fusion joins nuclei.", new AbortController().signal)
    expect(authPost).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/audio$/),
      { text: "Fusion joins nuclei.", voice: "nova", intro: false },
      expect.anything()
    )
  })

  it("unlocks audio with a blob URL, which the CSP's media-src allows (data: is blocked)", async () => {
    URL.createObjectURL = vi.fn(() => "blob:silence")
    URL.revokeObjectURL = vi.fn()
    const play = vi.fn(async () => {})
    HTMLMediaElement.prototype.play = play as unknown as HTMLMediaElement["play"]
    primeVoiceAudio()
    expect(play).toHaveBeenCalled()
    expect(browserVoiceDeps().player.src).toBe("blob:silence")
    await Promise.resolve()
    await Promise.resolve()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:silence")
  })
})

describe("fix 3: the debug log", () => {
  const voiceLog = () => (window as unknown as { __voiceLog?: string[] }).__voiceLog

  afterEach(() => {
    localStorage.clear()
    delete (window as unknown as { __voiceLog?: string[] }).__voiceLog
    vi.restoreAllMocks()
  })

  it("is off by default: nothing logged or kept", () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {})
    browserVoiceDeps().log("result", { text: "hello" })
    expect(debug).not.toHaveBeenCalled()
    expect(voiceLog()).toBeUndefined()
  })

  it("when turned on, keeps at most 2,000 JSON entries in memory, sends and stores nothing, and endLog deletes them", () => {
    localStorage.setItem("voiceDebug", "1")
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {})
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    const setItem = vi.spyOn(Storage.prototype, "setItem")
    const sendBeacon = vi.fn()
    Object.defineProperty(navigator, "sendBeacon", { value: sendBeacon, configurable: true })
    const deps = browserVoiceDeps()
    for (let i = 0; i < 2500; i++) deps.log("result", { i, text: "words you said" })
    const log = voiceLog()!
    expect(log).toHaveLength(2000)
    expect(JSON.parse(log[0])).toMatchObject({ kind: "result", i: 500 })
    expect(JSON.parse(log[1999])).toMatchObject({ kind: "result", i: 2499 })
    expect(typeof debug.mock.calls[0][1]).toBe("string")
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    expect(sendBeacon).not.toHaveBeenCalled()
    deps.endLog!()
    expect(voiceLog()).toBeUndefined()
  })
})
