import { confirmSessionSaved, refreshHistory } from "@/lib/api"
import { API_BASE_URL, authPost } from "@/lib/auth-fetch"
import { streamResearch } from "@/lib/research-stream"
import { DEFAULT_VOICE } from "@/lib/voices"
import { curveAt, loudnessCurve } from "./orb"
import type { RecognitionLike, Tuning, VoiceDeps } from "./voice-session"

// 44 bytes of silent WAV: playing it inside the opening click unlocks later play() calls on Safari.
// Served as a blob URL because the CSP's media-src allows blob: but not data:.
const SILENCE = "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA="

let audio: HTMLAudioElement | null = null

function voiceAudio(): HTMLAudioElement {
  audio ??= new Audio()
  return audio
}

/** Call from the click that opens voice mode. */
export function primeVoiceAudio(): void {
  const element = voiceAudio()
  const bytes = Uint8Array.from(atob(SILENCE), (c) => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }))
  element.src = url
  element.play().catch(() => {}).finally(() => URL.revokeObjectURL(url))
}

function debugEnabled(): boolean {
  try {
    return window.localStorage.getItem("voiceDebug") === "1"
  } catch {
    return false
  }
}

const LOG_LIMIT = 2000

type LogWindow = Window & { __voiceLog?: string[] }

/** Opt-in only. Kept in memory for this voice session, never stored or sent; it holds what you said. */
function debugLogger() {
  const entries: string[] = []
  ;(window as LogWindow).__voiceLog = entries
  return {
    log(kind: string, data?: Record<string, unknown>) {
      const entry = JSON.stringify({ t: Math.round(performance.now()), kind, ...data })
      entries.push(entry)
      if (entries.length > LOG_LIMIT) entries.splice(0, entries.length - LOG_LIMIT)
      console.debug("[voice]", entry)
    },
    end() {
      entries.length = 0
      delete (window as LogWindow).__voiceLog
    },
  }
}

function tuningOverrides(): Partial<Tuning> | undefined {
  try {
    const raw = window.localStorage.getItem("voiceTuning")
    return raw ? (JSON.parse(raw) as Partial<Tuning>) : undefined
  } catch {
    return undefined
  }
}

function recognitionLang(): string {
  const lang = navigator.language || "en-US"
  return lang.toLowerCase().startsWith("en") ? lang : "en-US"
}

async function startMeter(onFrame: (t: number, db: number) => void) {
  if (!navigator.mediaDevices?.getUserMedia) return null
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    const context = new AudioContext()
    const analyser = context.createAnalyser()
    analyser.fftSize = 1024
    context.createMediaStreamSource(stream).connect(analyser)
    const buffer = new Float32Array(analyser.fftSize)
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buffer)
      let sum = 0
      for (const v of buffer) sum += v * v
      onFrame(performance.now(), 20 * Math.log10(Math.sqrt(sum / buffer.length) + 1e-9))
    }, 20)
    return {
      stop() {
        clearInterval(timer)
        for (const track of stream.getTracks()) track.stop()
        context.close().catch(() => {})
      },
    }
  } catch {
    return null
  }
}

async function fetchSpeech(text: string, signal: AbortSignal): Promise<string> {
  const response = await authPost<{ audio: string }>(
    `${API_BASE_URL}/api/audio`,
    { text, voice: DEFAULT_VOICE, intro: false },
    { signal }
  )
  const bytes = Uint8Array.from(atob(response.audio), (c) => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }))
  // Only the orb needs the measurement; a browser that refuses the decoder must still play the answer.
  try {
    measure(url, bytes)
  } catch {}
  return url
}

// Loudness per answer chunk, keyed by its blob URL. null: still decoding.
const curves = new Map<string, Float32Array | null>()

// Off the play path: the orb reads the curve at the playhead, so playback never waits on it.
function measure(url: string, bytes: Uint8Array) {
  if (typeof OfflineAudioContext === "undefined") return
  curves.set(url, null)
  // The Blob already copied the bytes, so decodeAudioData may detach this buffer.
  new OfflineAudioContext(1, 1, 22050)
    .decodeAudioData(bytes.buffer as ArrayBuffer)
    .then((audio) => {
      if (curves.has(url)) curves.set(url, loudnessCurve(audio.getChannelData(0), audio.sampleRate))
    })
    .catch(() => curves.delete(url))
}

function playbackLevel(): number | null {
  const element = voiceAudio()
  if (element.paused || element.ended) return 0
  const curve = curves.get(element.src)
  return curve ? curveAt(curve, element.currentTime) : null
}

export function browserVoiceDeps(): VoiceDeps {
  const logger = debugEnabled() ? debugLogger() : null
  return {
    createRecognition: () => {
      const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
      return Recognition ? (new Recognition() as RecognitionLike) : null
    },
    startMeter,
    player: voiceAudio(),
    streamResearch,
    fetchSpeech,
    playbackLevel,
    revokeUrl: (url) => {
      curves.delete(url)
      URL.revokeObjectURL(url)
    },
    refreshHistory: () => {
      refreshHistory()
    },
    confirmSaved: confirmSessionSaved,
    now: () => performance.now(),
    lang: recognitionLang(),
    version: process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA || "dev",
    log: logger ? logger.log : () => {},
    endLog: logger ? logger.end : undefined,
    tuning: tuningOverrides(),
  }
}
