export type MapStatus = "building" | "ready" | "failed" | "no_map" | "too_many_attempts"

export type MapStage = "reading" | "finding" | "checking"

export interface EvidenceMapState {
  available: boolean
  reason: "followup" | "no_sources" | "not_saved" | null
  status: MapStatus | null
  counts?: { steps: number; gaps: number }
}

export type StepStatus = "supported" | "partial" | "contradicted" | "conflicting" | "insufficient"

export interface Quote {
  source_id: string
  text: string
  heading?: string | null
  figure?: string | null
  columns?: string | null
  units?: string[]
  support?: number[]
}

export interface Group {
  id: string
  title: string
}

export interface Step {
  id: string
  group_id: string
  label: string
  status: StepStatus
  reason: string
  quotes: Quote[]
}

export interface ThingToKnow {
  label: string
  kind: "caveat" | "dispute" | "gap"
  quotes: Quote[]
  sides?: { claim: string; quotes: Quote[] }[]
}

export interface MapSource {
  id: string
  url: string
  title: string
  read_as: "full_text" | "abstract" | "excerpt"
  kind?: "case_report" | "paper" | "web_page"
  published?: string | null
  links?: string[]
  retracted?: boolean
}

export interface EvidenceMap {
  title: string
  group_order: "ordered" | "unordered"
  groups: Group[]
  steps: Step[]
  things_to_know: ThingToKnow[]
  sources: MapSource[]
}

export interface MapResponse {
  status: "building" | "ready" | "failed" | "no_map" | "too_many_attempts"
  map: EvidenceMap | null
  error: string | null
  stage?: MapStage
  message?: string
}
