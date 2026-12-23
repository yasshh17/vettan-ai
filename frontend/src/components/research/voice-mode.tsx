"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { X, Mic, MicOff, Square } from 'lucide-react'
import { useReducedMotion } from '@/components/landing-v2/use-reduced-motion'
import { PAUSE_REPORT_AUDIO } from '@/components/research/audio-player'
import { follow } from '@/lib/voice/orb'
import { browserVoiceDeps } from '@/lib/voice/voice-browser'
import { VoiceSession, type Phase } from '@/lib/voice/voice-session'

interface VoiceModeProps {
  isOpen: boolean
  onClose: () => void
  /** The open chat, if any: voice questions are follow-ups there. */
  chatId: string | null
  onAnswered: (chatId: string, question: string) => void
}

export function VoiceMode({ isOpen, onClose, chatId, onAnswered }: VoiceModeProps) {
  const [session, setSession] = useState<VoiceSession | null>(null)
  // Read through refs so a page re-render doesn't restart the session mid-conversation.
  const chatIdRef = useRef(chatId)
  const onAnsweredRef = useRef(onAnswered)
  chatIdRef.current = chatId
  onAnsweredRef.current = onAnswered

  useEffect(() => {
    if (!isOpen) return
    // The mic would hear a report still playing and take it for a question.
    window.dispatchEvent(new Event(PAUSE_REPORT_AUDIO))
    const created = new VoiceSession({
      ...browserVoiceDeps(),
      chatId: chatIdRef.current,
      onAnswered: (id, question) => onAnsweredRef.current(id, question),
    })
    setSession(created)
    void created.start()
    return () => {
      created.dispose()
      setSession(null)
    }
  }, [isOpen])

  if (!isOpen || !session) return null
  return <VoiceScreen session={session} onClose={onClose} />
}

type Visual = 'idle' | 'listening' | 'speaking'

const visualFor = (phase: Phase, micLive: boolean): Visual =>
  phase === 'speaking' ? 'speaking' : micLive && phase !== 'processing' ? 'listening' : 'idle'

const STATUS: Record<Phase, string> = {
  listening: 'Say something...',
  finalizing: 'Listening...',
  committing: 'Listening...',
  processing: 'Researching...',
  speaking: 'Speaking. Talk or tap Stop to interrupt.',
  paused: 'Paused. Listening...',
}

function VoiceScreen({ session, onClose }: { session: VoiceSession; onClose: () => void }) {
  const s = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot)
  const dialogRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const animationFrameRef = useRef<number>(0)
  const visual = visualFor(s.phase, s.micLive)
  const interruptible = s.phase === 'speaking' || s.phase === 'paused'
  const reducedMotion = useReducedMotion()
  const visualRef = useRef(visual)
  const reducedMotionRef = useRef(reducedMotion)
  visualRef.current = visual
  reducedMotionRef.current = reducedMotion

  // Left on the page's open button, focus would turn Space into a click that resets the shared audio.
  useEffect(() => dialogRef.current?.focus(), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      const target = e.target instanceof Element ? e.target : null
      if (e.code === 'Space' && !target?.closest('button, input, textarea')) {
        e.preventDefault()
        session.interrupt()
      }
      if (e.code === 'KeyM' && !e.metaKey && !e.ctrlKey && !target?.closest('input, textarea')) session.mark()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [session, onClose])

  // Built once per open: the mic restarts on every turn, and rebuilding then made the orb jump.
  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    canvas.width = 400
    canvas.height = 400

    const particles: Array<{ x: number; y: number; vx: number; vy: number; radius: number }> = []
    const centerX = canvas.width / 2
    const centerY = canvas.height / 2
    let level = 0

    for (let i = 0; i < 800; i++) {
      const angle = Math.random() * Math.PI * 2
      const distance = Math.random() * 150
      particles.push({
        x: centerX + Math.cos(angle) * distance,
        y: centerY + Math.sin(angle) * distance,
        vx: (Math.random() - 0.5) * 0.5,
        vy: (Math.random() - 0.5) * 0.5,
        radius: Math.random() * 1.5 + 0.5
      })
    }

    const animate = () => {
      const visual = visualRef.current
      const reduced = reducedMotionRef.current
      level = follow(level, session.level())
      const energy = reduced ? 0.15 : 0.15 + 0.85 * level
      // Applied when drawing, not to the physics, so the swell tracks each syllable instead of the
      // velocities' ~1.7 s decay.
      const swell = reduced ? 1 : 1 + 0.18 * level
      const shown = visual === 'listening' ? 800 : 500

      ctx.fillStyle = 'rgba(0, 0, 0, 0.05)'
      ctx.fillRect(0, 0, canvas.width, canvas.height)

      particles.forEach((particle, i) => {
        particle.x += particle.vx
        particle.y += particle.vy

        const dx = centerX - particle.x
        const dy = centerY - particle.y
        const distance = Math.sqrt(dx * dx + dy * dy)

        if (distance > 150) {
          particle.vx += dx * 0.0001
          particle.vy += dy * 0.0001
        }

        if (visual !== 'idle') {
          particle.vx += (Math.random() - 0.5) * 0.1 * energy
          particle.vy += (Math.random() - 0.5) * 0.1 * energy
        }

        particle.vx *= 0.99
        particle.vy *= 0.99
        if (i >= shown) return

        const alpha = visual === 'listening' ? 0.8 : visual === 'speaking' ? 0.6 : 0.4
        ctx.fillStyle = visual === 'listening'
          ? `rgba(168, 85, 247, ${alpha})`
          : visual === 'speaking'
          ? `rgba(99, 102, 241, ${alpha})`
          : `rgba(100, 116, 139, ${alpha})`

        ctx.beginPath()
        ctx.arc(centerX + (particle.x - centerX) * swell, centerY + (particle.y - centerY) * swell, particle.radius, 0, Math.PI * 2)
        ctx.fill()
      })

      animationFrameRef.current = requestAnimationFrame(animate)
    }

    animate()

    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current)
      }
    }
  }, [session])

  const micOff = s.muted || s.micDenied
  const status = s.micDenied
    ? 'Microphone access denied'
    : s.muted && s.phase === 'listening'
    ? 'Microphone muted'
    : s.phase === 'processing' && s.sources > 0
    ? `Researching... (${s.sources} sources)`
    : STATUS[s.phase]
  const shownText = s.phase === 'processing' ? s.question : s.phase === 'speaking' ? '' : s.heard

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Voice mode"
      tabIndex={-1}
      className="fixed inset-0 bg-black z-50 flex items-center justify-center animate-in fade-in duration-300 outline-none"
    >
      <button
        type="button"
        onClick={() => session.interrupt()}
        disabled={!interruptible}
        className="relative rounded-full disabled:cursor-default"
        aria-label="Interrupt by tapping the orb"
        tabIndex={-1}
      >
        <canvas ref={canvasRef} width={400} height={400} className="opacity-90" />
      </button>

      {shownText && (
        <div className="absolute top-20 left-1/2 -translate-x-1/2 max-w-2xl px-6 py-3 bg-neutral-900/90 rounded-lg backdrop-blur-sm border border-neutral-700 animate-in fade-in duration-200">
          <p className="text-neutral-300 text-sm italic">&ldquo;{shownText}&rdquo;</p>
        </div>
      )}

      <div className="absolute bottom-24 left-1/2 -translate-x-1/2 w-full max-w-xl px-6 text-center">
        <p className="text-teal-400 text-lg mb-2" role="status">{status}</p>
        {s.notice && <p className="text-neutral-400 text-sm mb-3">{s.notice}</p>}

        {s.phase === 'processing' && (
          <div className="mb-4">
            <button
              type="button"
              onClick={() => session.cancel()}
              className="px-4 py-1.5 rounded-full bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-sm"
            >
              Cancel
            </button>
            <p className="text-neutral-500 text-xs mt-2">Cancel: anything already finished stays in history.</p>
          </div>
        )}

        {s.askInstead && (
          <div className="mb-4 text-sm text-neutral-300">
            <p className="mb-2">{s.heardMore ? 'Heard more' : 'Heard'}: &ldquo;{s.askInstead}&rdquo;</p>
            <button type="button" onClick={() => session.askInstead()} className="px-4 py-1.5 rounded-full bg-purple-500 hover:bg-purple-600 text-white mr-2">
              Ask instead
            </button>
            <button type="button" onClick={() => session.dismissAskInstead()} className="px-4 py-1.5 rounded-full bg-neutral-800 hover:bg-neutral-700 text-neutral-200">
              Dismiss
            </button>
            <p className="text-neutral-500 text-xs mt-2">Asking instead uses another research request.</p>
          </div>
        )}

        {s.uncertain !== null && (
          <div className="mb-4 text-sm text-neutral-300">
            <p className="mb-2">Heard: &ldquo;{s.uncertain}&rdquo;</p>
            <button type="button" onClick={() => session.askUncertain()} className="px-4 py-1.5 rounded-full bg-purple-500 hover:bg-purple-600 text-white mr-2">
              Ask this
            </button>
            <button type="button" onClick={() => session.dismissUncertain()} className="px-4 py-1.5 rounded-full bg-neutral-800 hover:bg-neutral-700 text-neutral-200">
              Dismiss
            </button>
          </div>
        )}

        {s.ambiguous !== null && (
          <div className="mb-4 text-sm text-neutral-300">
            {s.ambiguous && <p className="mb-2">Didn&apos;t catch that clearly. Say it again, or tap Ask this.</p>}
            {s.ambiguous && <p className="mb-2">Heard: &ldquo;{s.ambiguous}&rdquo;</p>}
            {s.ambiguous && (
              <button type="button" onClick={() => session.askThis()} className="px-4 py-1.5 rounded-full bg-purple-500 hover:bg-purple-600 text-white mr-2">
                Ask this
              </button>
            )}
            <button type="button" onClick={() => session.resume()} className="px-4 py-1.5 rounded-full bg-neutral-800 hover:bg-neutral-700 text-neutral-200">
              Resume
            </button>
          </div>
        )}

        {s.canResume && s.phase !== 'paused' && (
          <button type="button" onClick={() => session.resume()} className="mb-4 px-4 py-1.5 rounded-full bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-sm">
            Resume answer
          </button>
        )}

        {s.showAnswer && s.phase !== 'processing' && (
          <p className="max-h-40 overflow-y-auto text-left text-neutral-300 text-sm mb-4 whitespace-pre-wrap">{s.answer}</p>
        )}

        <div className="flex items-center justify-center gap-4 mt-4">
          <button
            onClick={onClose}
            className="w-14 h-14 rounded-full bg-neutral-800 hover:bg-neutral-700 flex items-center justify-center transition-all duration-200 active:scale-95"
            aria-label="Close voice mode"
          >
            <X className="w-6 h-6 text-neutral-300" />
          </button>

          {interruptible && (
            <button
              onClick={() => session.interrupt()}
              className="w-14 h-14 rounded-full bg-neutral-800 hover:bg-neutral-700 flex items-center justify-center transition-all duration-200 active:scale-95"
              aria-label="Stop speaking"
            >
              <Square className="w-5 h-5 text-neutral-200" />
            </button>
          )}

          <button
            onClick={() => session.toggleMute()}
            disabled={s.micDenied}
            className={`
              w-14 h-14 rounded-full flex items-center justify-center
              transition-all duration-200 active:scale-95 relative
              ${!micOff ? 'bg-purple-500 hover:bg-purple-600 text-white' : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-300'}
              ${s.micDenied ? 'opacity-50 cursor-not-allowed' : ''}
            `}
            aria-label={s.muted ? 'Unmute microphone' : 'Mute microphone'}
          >
            {micOff ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
            {!micOff && s.micLive && (
              <span className="absolute inset-0 rounded-full border-2 border-purple-400 animate-ping opacity-75"></span>
            )}
          </button>

          {s.micError && (
            <button type="button" onClick={() => session.retryMic()} className="px-4 py-1.5 rounded-full bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-sm">
              Retry
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
