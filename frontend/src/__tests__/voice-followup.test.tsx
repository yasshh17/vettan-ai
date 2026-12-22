// A voice question belongs to the chat that's open, and its answer shows up in that chat.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { blockNetwork } from "./block-network"

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  }),
}))
vi.mock("swr", () => ({ mutate: vi.fn(async () => {}) }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock("@/lib/api", () => ({ refreshHistory: vi.fn(), confirmSessionSaved: vi.fn(async () => true) }))
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }))

const msg = (id: string, role: string, content: string) => ({ id, role, content, created_at: "" })
let HISTORY: Record<string, { messages: unknown[] }> = {}
const authGet = vi.fn(async (url: string) => {
  const match = url.match(/\/api\/history\/([^/?]+)$/)
  return match ? HISTORY[match[1]] : { ratings: {} }
})
vi.mock("@/lib/auth-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-fetch")>()),
  authPost: vi.fn(),
  authGet: (url: string) => authGet(url),
  withAuthRedirect: (fn: () => Promise<unknown>) => fn(),
}))
vi.mock("@/lib/research-stream", () => ({ streamResearch: vi.fn() }))

let openSession: ((query: string, sessionId?: string) => void) | null = null
vi.mock("@/components/layout/sidebar", () => ({
  default: ({ onSelectQuery }: { onSelectQuery: (q: string, id?: string) => void }) => {
    openSession = onSelectQuery
    return null
  },
}))
type VoiceProps = { chatId: string | null; onAnswered: (chatId: string, question: string) => void }
let voice: VoiceProps | null = null
vi.mock("@/components/research/voice-mode", () => ({
  VoiceMode: (props: VoiceProps) => {
    voice = props
    return null
  },
}))
vi.mock("@/components/research/audio-player", () => ({ AudioPlayer: () => null }))
const primeVoiceAudio = vi.fn()
vi.mock("@/lib/voice/voice-browser", () => ({ primeVoiceAudio: () => primeVoiceAudio() }))

const { default: AppPage } = await import("@/app/app/page")

let network: string[] = []

beforeEach(() => {
  network = blockNetwork()
  localStorage.clear()
  openSession = null
  voice = null
  HISTORY = {
    "chat-a": { messages: [msg("a1", "user", "what is fusion power"), msg("a2", "assistant", "fusion answer")] },
  }
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0))
})
afterEach(() => {
  expect(network).toEqual([])
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe("voice follow-ups on the page", () => {
  it("opening voice mode again while it's open doesn't prime the shared audio again", async () => {
    render(<AppPage />)
    const button = screen.getByRole("button", { name: "Enter voice mode" })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(primeVoiceAudio).toHaveBeenCalledTimes(1)
  })

  it("voice mode gets the open chat's id, and none on an empty page", async () => {
    render(<AppPage />)
    expect(voice?.chatId).toBeNull()
    await act(async () => openSession?.("what is fusion power", "chat-a"))
    await waitFor(() => expect(screen.getByText("fusion answer")).toBeInTheDocument())
    expect(voice?.chatId).toBe("chat-a")
  })

  it("a voice answer in the open chat is shown in that chat", async () => {
    render(<AppPage />)
    await act(async () => openSession?.("what is fusion power", "chat-a"))
    await waitFor(() => expect(screen.getByText("fusion answer")).toBeInTheDocument())
    HISTORY["chat-a"].messages.push(msg("a3", "user", "is it safer than fission"), msg("a4", "assistant", "safety answer"))
    await act(async () => voice?.onAnswered("chat-a", "is it safer than fission"))
    await waitFor(() => expect(screen.getByText("safety answer")).toBeInTheDocument())
    expect(screen.getByText("fusion answer")).toBeInTheDocument()
  })

  it("a voice question from an empty page opens the chat it started", async () => {
    render(<AppPage />)
    HISTORY["chat-new"] = { messages: [msg("n1", "user", "what is solar power"), msg("n2", "assistant", "solar answer")] }
    await act(async () => voice?.onAnswered("chat-new", "what is solar power"))
    await waitFor(() => expect(screen.getByText("solar answer")).toBeInTheDocument())
    expect(voice?.chatId).toBe("chat-new")
  })
})
