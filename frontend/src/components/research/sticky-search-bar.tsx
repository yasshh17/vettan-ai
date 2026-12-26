"use client"

import { useState, useRef, useEffect } from "react"
import { ArrowUp, Square, Mic, AudioWaveform } from "lucide-react"
import { refreshHistory, confirmSessionSaved } from "@/lib/api"
import { authPost, ContentBlockedError, limitTitle, RateLimitedError } from "@/lib/auth-fetch"
import { streamResearch, type QuestionSource, type StreamError, type StreamEvent } from "@/lib/research-stream"
import { SUGGESTED_QUESTIONS } from "@/lib/suggested-questions"
import { useToast } from "@/hooks/use-toast"
import { isSupportMessage } from "@/components/research/refusal-banner"

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message
    ? err.message
    : "Could not reach the research service. Check your connection and try again."
}

declare global {
  interface Window {
    SpeechRecognition: any
    webkitSpeechRecognition: any
  }
}

export interface StreamContext {
  query: string
  isFollowUp: boolean
  mapAfter?: boolean
}

interface StickySearchBarProps {
  onResultsUpdate: (result: any) => void
  isLoading: boolean
  setIsLoading: (loading: boolean) => void
  hasResults: boolean
  onVoiceModeToggle?: () => void
  currentSessionId?: string | null
  onStreamEvent?: (event: StreamEvent, context: StreamContext) => void
  mapAfterAnswer?: boolean
  placeholder?: string
  /** Owned by the page: this component unmounts mid-stream (hero bar swaps to docked). */
  abortRef?: React.MutableRefObject<AbortController | null>
  /**
   * Hands a rejected query to the next mounted instance. A first query that fails
   * remounts the hero bar, so setQuery() on the old instance would be lost.
   */
  pendingQueryRef?: React.MutableRefObject<string | null>
  /**
   * A rejected query re-delivered by the page to whichever instance is mounted now: a
   * first query's hero bar is replaced by the docked bar before the refusal arrives.
   */
  restoredQuery?: { text: string; id: number; pendingId?: string; ifEmpty?: boolean } | null
  onRestoreQuery?: (text: string) => void
  /**
   * For a restore with a pendingId: "applied" once the input shows the text, "declined"
   * when ifEmpty was set and the input already held something.
   */
  onRestoredQueryApplied?: (pendingId: string, outcome: "applied" | "declined") => void
}

export function StickySearchBar({
  onResultsUpdate,
  isLoading,
  setIsLoading,
  hasResults,
  onVoiceModeToggle,
  currentSessionId,
  onStreamEvent,
  abortRef,
  pendingQueryRef,
  restoredQuery,
  onRestoreQuery,
  onRestoredQueryApplied,
  mapAfterAnswer = false,
  placeholder
}: StickySearchBarProps) {
  const { toast } = useToast()
  // Read only; clearing here would break under StrictMode's double-invoked initializer.
  const [query, setQuery] = useState(() => pendingQueryRef?.current ?? "")
  // How the text in the box got there. Any keyboard edit makes it "typed".
  const sourceRef = useRef<QuestionSource>("typed")
  const [isFocused, setIsFocused] = useState(false)
  const [isListening, setIsListening] = useState(false)
  const [showMicTooltip, setShowMicTooltip] = useState(false)
  const [showVoiceModeTooltip, setShowVoiceModeTooltip] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const recognitionRef = useRef<any>(null)
  const localAbortRef = useRef<AbortController | null>(null)
  const activeAbortRef = abortRef ?? localAbortRef
  const micTooltipTimer = useRef<number | null>(null)
  const voiceModeTooltipTimer = useRef<number | null>(null)

  useEffect(() => {
    if (pendingQueryRef) pendingQueryRef.current = null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Read inside the restore effect without re-running it on every keystroke.
  const queryRef = useRef(query)
  queryRef.current = query
  const ackedRestoreRef = useRef<number | null>(null)

  useEffect(() => {
    if (!restoredQuery) return
    if (restoredQuery.ifEmpty && queryRef.current.trim()) {
      // Never overwrite what's already typed.
      ackedRestoreRef.current = restoredQuery.id
      if (restoredQuery.pendingId) onRestoredQueryApplied?.(restoredQuery.pendingId, "declined")
      return
    }
    setQuery(restoredQuery.text)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoredQuery])

  // Confirmed against the rendered input, so the caller only forgets its copy once it's here.
  useEffect(() => {
    if (!restoredQuery?.pendingId || ackedRestoreRef.current === restoredQuery.id) return
    if (inputRef.current?.value !== restoredQuery.text) return
    ackedRestoreRef.current = restoredQuery.id
    onRestoredQueryApplied?.(restoredQuery.pendingId, "applied")
  }, [query, restoredQuery, onRestoredQueryApplied])

  // Puts a rejected query back so it can be edited and resent.
  const restoreQuery = (text: string, isFollowUp: boolean) => {
    setQuery(text)
    // Only a first query remounts; follow-ups keep this instance.
    if (!isFollowUp && pendingQueryRef) pendingQueryRef.current = text
    onRestoreQuery?.(text)
  }

  useEffect(() => {
    if (typeof window !== "undefined") {
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition
      if (SpeechRecognition) {
        recognitionRef.current = new SpeechRecognition()
        recognitionRef.current.continuous = false
        recognitionRef.current.interimResults = true
        recognitionRef.current.lang = "en-US"

        recognitionRef.current.onresult = (event: any) => {
          const transcript = Array.from(event.results)
            .map((result: any) => result[0].transcript)
            .join("")
          sourceRef.current = "voice"
          setQuery(transcript)
        }

        recognitionRef.current.onend = () => setIsListening(false)
        recognitionRef.current.onerror = (event: any) => {
          console.error("Speech recognition error:", event.error)
          setIsListening(false)
        }
      }
    }

    return () => {
      if (recognitionRef.current) {
        recognitionRef.current.stop()
      }
    }
  }, [])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault()
        inputRef.current?.focus()
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [])

  const handleStop = () => {
    const controller = activeAbortRef.current
    if (!controller) {
      console.warn("Stop was clicked but no stream controller is registered")
      return
    }
    controller.abort()
  }

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!query.trim() || isLoading) return

    const submitted = query
    const isFollowUp = Boolean(currentSessionId && hasResults)
    const payload = {
      query: submitted,
      use_cache: true,
      source: sourceRef.current,
      ...(isFollowUp ? { session_id: currentSessionId!, is_followup: true } : {})
    }
    const context: StreamContext = {
      query: submitted,
      isFollowUp,
      ...(mapAfterAnswer && !isFollowUp ? { mapAfter: true } : {})
    }

    setIsLoading(true)
    setQuery("")

    onStreamEvent?.({ type: "submitted" }, context)

    const controller = new AbortController()
    activeAbortRef.current = controller

    try {
      let sawDone = false
      let newSessionId: string | null = null

      for await (const event of streamResearch(payload, controller.signal)) {
        // Reported once, from the catch below, the same way as a blocked query.
        if (event.type === "blocked") throw new ContentBlockedError(event.message, "output")
        onStreamEvent?.(event, context)

        if (event.type === "done") {
          sawDone = true
          if (!isFollowUp) newSessionId = event.session_id
          // Same shape as the non-streaming response.
          onResultsUpdate({
            output: null,
            citations: event.citations,
            metadata: event.metadata,
            session_id: isFollowUp ? currentSessionId : event.session_id,
            streamed: true
          })
        } else if (event.type === "error") {
          throw new Error(event.message)
        }
      }

      if (!sawDone) throw new Error("The answer ended before it was complete.")

      // The save runs after the stream closes, so it can only be checked now.
      if (newSessionId) {
        if (!(await confirmSessionSaved(newSessionId))) {
          onStreamEvent?.({ type: "not_saved" }, context)
        }
      } else {
        refreshHistory()
      }
    } catch (err) {
      if (controller.signal.aborted) {
        onStreamEvent?.({ type: "aborted" }, context)
      } else if (err instanceof ContentBlockedError) {
        // No fallback: /api/research would refuse it too, after paying for the answer again.
        onStreamEvent?.({ type: "blocked", message: err.message }, context)
        // Don't put self-harm messages back in the box.
        if (!isSupportMessage(err.message)) restoreQuery(submitted, isFollowUp)
      } else if (err instanceof RateLimitedError) {
        // No fallback to /api/research: same bucket, and it would spend a second request.
        onStreamEvent?.({ type: "error", message: err.message }, context)
        toast({ title: limitTitle(err), description: err.message, variant: "destructive" })
        restoreQuery(submitted, isFollowUp)
      } else if ((err as StreamError)?.beforeOpen) {
        console.error("Streaming unavailable, falling back to /api/research:", err)
        await runWithoutStreaming(payload, context, err, controller.signal)
      } else {
        // The server already ran this question and charged for it; a retry would pay twice.
        console.error("Stream failed after it started:", err)
        onStreamEvent?.({ type: "error", message: errorMessage(err) }, context)
        restoreQuery(submitted, isFollowUp)
      }
    } finally {
      // Don't clear a newer stream's controller.
      if (activeAbortRef.current === controller) activeAbortRef.current = null
      setIsLoading(false)
    }
  }

  /**
   * Non-streaming fallback when the stream fails. Takes the same AbortSignal as the stream
   * attempt, so Stop cancels this request too: aborting the browser request stops it from
   * updating the UI with a late response and lets the question be retried, but it only reaches
   * as far as the browser — it doesn't confirm whether the backend's run (or its charge) stopped.
   */
  const runWithoutStreaming = async (
    payload: Record<string, any>,
    context: StreamContext,
    streamError: unknown,
    signal?: AbortSignal
  ) => {
    try {
      const data = await authPost<any>(`${API_URL}/api/research`, payload, { signal })
      if (context.isFollowUp) data.session_id = currentSessionId
      if (context.mapAfter && Array.isArray(data.messages)) {
        const answer = [...data.messages].reverse().find((m: any) => m.role === "assistant")
        if (answer) answer.autoMap = true
      }
      onStreamEvent?.({ type: "token", text: data.output }, context)
      onStreamEvent?.(
        {
          type: "done",
          session_id: data.session_id,
          citations: data.citations ?? [],
          metadata: data.metadata ?? {}
        },
        context
      )
      onResultsUpdate(data)
      refreshHistory()
    } catch (err) {
      // An aborted request isn't a refusal; check it before those branches.
      if (signal?.aborted) {
        onStreamEvent?.({ type: "aborted" }, context)
        return
      }
      console.error("Research failed:", err)
      // A refusal is the clearer message; otherwise report the original stream error.
      if (err instanceof ContentBlockedError) {
        onStreamEvent?.({ type: "blocked", message: err.message }, context)
        if (!isSupportMessage(err.message)) restoreQuery(context.query, context.isFollowUp)
      } else if (err instanceof RateLimitedError) {
        onStreamEvent?.({ type: "error", message: err.message }, context)
        toast({ title: limitTitle(err), description: err.message, variant: "destructive" })
        restoreQuery(context.query, context.isFollowUp)
      } else {
        onStreamEvent?.({ type: "error", message: errorMessage(streamError) }, context)
      }
    }
  }

  const handleDictate = () => {
    if (!recognitionRef.current) {
      alert("Speech recognition not supported. Use Chrome, Edge, or Safari.")
      return
    }

    if (isListening) {
      recognitionRef.current.stop()
      setIsListening(false)
    } else {
      recognitionRef.current.start()
      setIsListening(true)
    }
  }

  const handleMicMouseEnter = () => {
    if (micTooltipTimer.current) window.clearTimeout(micTooltipTimer.current)
    micTooltipTimer.current = window.setTimeout(() => setShowMicTooltip(true), 200)
  }

  const handleMicMouseLeave = () => {
    if (micTooltipTimer.current) window.clearTimeout(micTooltipTimer.current)
    setShowMicTooltip(false)
  }

  const handleVoiceModeMouseEnter = () => {
    if (voiceModeTooltipTimer.current) window.clearTimeout(voiceModeTooltipTimer.current)
    voiceModeTooltipTimer.current = window.setTimeout(() => setShowVoiceModeTooltip(true), 200)
  }

  const handleVoiceModeMouseLeave = () => {
    if (voiceModeTooltipTimer.current) window.clearTimeout(voiceModeTooltipTimer.current)
    setShowVoiceModeTooltip(false)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      handleSubmit()
    }
  }

  const hasQuery = query.trim().length > 0

  return (
    <div className="w-full">
      <div
        className={`
          sticky-search-bar-container
          relative
          flex
          items-center
          bg-[#1E1E1E]
          rounded-xl
          transition-all duration-200 ease-out
          
          ${isFocused
            ? "shadow-[0_0_0_1px_#A855F7,0_0_0_4px_rgba(168,85,247,0.12),0_4px_12px_rgba(0,0,0,0.4)]"
            : "shadow-[0_2px_8px_rgba(0,0,0,0.4),0_1px_3px_rgba(0,0,0,0.5)] border border-white/[0.08]"}
          
          ${!isFocused && !isLoading && "hover:bg-[#222222] hover:border-white/[0.12]"}
        `}
        style={{
          height: '64px',
          minHeight: '64px'
        }}
      >
        <div className="absolute inset-0 rounded-xl bg-gradient-to-b from-white/[0.03] to-transparent pointer-events-none" />

        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            // The suggestion chips fill the box through this same event.
            sourceRef.current = SUGGESTED_QUESTIONS.includes(e.target.value) ? "suggested" : "typed"
            setQuery(e.target.value)
          }}
          onKeyDown={handleKeyDown}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setIsFocused(false)}
          placeholder={placeholder ?? (hasResults ? "Ask a follow-up question..." : "Ask anything...")}
          disabled={isLoading}
          aria-label="Enter your research question"
          className="
            flex-1
            h-full
            pl-5 pr-36 py-0
            bg-transparent 
            border-0 
            focus:ring-0 
            focus:outline-none 
            placeholder:text-[#666666]
            text-[#E5E5E5]
            disabled:opacity-50
          "
          style={{
            fontSize: '16px',
            lineHeight: '1.5',
            WebkitFontSmoothing: 'antialiased',
            MozOsxFontSmoothing: 'grayscale'
          }}
        />

        <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
          <div className="relative">
            <button
              type="button"
              onClick={handleDictate}
              onMouseEnter={handleMicMouseEnter}
              onMouseLeave={handleMicMouseLeave}
              disabled={isLoading}
              style={{ width: '40px', height: '40px' }}
              className={`
                rounded-lg flex items-center justify-center
                transition-all duration-200
                ${isListening
                  ? "bg-red-500 text-white animate-pulse"
                  : "bg-[#2A2A2A] hover:bg-[#333333] text-neutral-400 hover:text-neutral-200"}
                ${isLoading ? "opacity-50 cursor-not-allowed" : "active:scale-95"}
              `}
              aria-label={isListening ? "Stop dictation" : "Start dictation"}
            >
              <Mic className="w-5 h-5" strokeWidth={2.5} />
            </button>

            {showMicTooltip && !isListening && !isLoading && (
              <div className="absolute bottom-full mb-2.5 left-1/2 -translate-x-1/2 px-3.5 py-2 bg-black/95 text-white text-[13px] font-medium rounded-lg whitespace-nowrap pointer-events-none shadow-[0_4px_16px_rgba(0,0,0,0.5)] z-[10000] animate-in fade-in duration-150">
                Dictate
                <div className="absolute top-full left-1/2 -translate-x-1/2 w-0 h-0 border-l-[5px] border-r-[5px] border-t-[5px] border-transparent border-t-black/95"></div>
              </div>
            )}
          </div>

          {onVoiceModeToggle && (
            <div className="relative">
              <button
                type="button"
                onClick={onVoiceModeToggle}
                onMouseEnter={handleVoiceModeMouseEnter}
                onMouseLeave={handleVoiceModeMouseLeave}
                disabled={isLoading}
                style={{ width: '40px', height: '40px' }}
                className={`
                  rounded-lg flex items-center justify-center
                  transition-all duration-200
                  bg-[#2A2A2A] hover:bg-[#333333] text-neutral-400 hover:text-neutral-200
                  ${isLoading ? "opacity-50 cursor-not-allowed" : "active:scale-95"}
                `}
                aria-label="Enter voice mode"
              >
                <AudioWaveform className="w-5 h-5" strokeWidth={2.5} />
              </button>

              {showVoiceModeTooltip && !isLoading && (
                <div className="absolute bottom-full mb-2.5 left-1/2 -translate-x-1/2 px-3.5 py-2 bg-black/95 text-white text-[13px] font-medium rounded-lg whitespace-nowrap pointer-events-none shadow-[0_4px_16px_rgba(0,0,0,0.5)] z-[10000] animate-in fade-in duration-150">
                  Use voice mode
                  <div className="absolute top-full left-1/2 -translate-x-1/2 w-0 h-0 border-l-[5px] border-r-[5px] border-t-[5px] border-transparent border-t-black/95"></div>
                </div>
              )}
            </div>
          )}

          <button
            type={isLoading ? "button" : "submit"}
            onClick={isLoading ? handleStop : handleSubmit}
            disabled={!hasQuery && !isLoading}
            aria-label={isLoading ? "Stop generating" : "Submit research query"}
            style={{ width: '40px', height: '40px' }}
            className={`
              rounded-lg
              flex items-center justify-center
              transition-all duration-200 ease-out
              shadow-sm

              ${isLoading
                ? "bg-[#2A2A2A] hover:bg-[#333333] text-neutral-300 active:scale-95"
                : hasQuery
                  ? "bg-purple-600 hover:bg-purple-700 active:bg-purple-800 text-white shadow-purple-500/20 hover:scale-[1.02] active:scale-95"
                  : "bg-[#2A2A2A] text-[#666666] cursor-not-allowed opacity-60"}
            `}
          >
            {isLoading ? (
              <Square className="h-4 w-4 fill-current" strokeWidth={2.5} />
            ) : (
              <ArrowUp className="h-5 w-5" strokeWidth={2.5} />
            )}
          </button>
        </div>
      </div>

      {isListening && (
        <div className="mt-2 text-center animate-in fade-in duration-200">
          <span className="inline-flex items-center gap-2 px-3 py-1 bg-red-500/20 text-red-400 text-xs rounded-full">
            <span className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
            Listening...
          </span>
        </div>
      )}
    </div>
  )
}