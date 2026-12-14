"use client"

import { Children, cloneElement, isValidElement, useMemo, type ReactNode } from "react"
import ReactMarkdown, { type Components } from "react-markdown"

import { citationKey } from "@/lib/citation-url"

interface Citation {
  domain: string
  url: string
}

interface AnswerBodyProps {
  content: string
  citations: Citation[]
}

// A citation written without its URL stays plain text and never reaches the `a` override.
const BARE_CITATION = /\[Source\b[^\]]*\]/g

function UnverifiedCitation({ children }: { children: ReactNode }) {
  return (
    <span data-unverified-citation className="!text-gray-400">
      {children}{" "}
      <span className="text-[0.85em] whitespace-nowrap text-amber-400/90">[unverified source]</span>
    </span>
  )
}

function markString(text: string): ReactNode {
  const parts: ReactNode[] = []
  let cursor = 0
  for (const match of text.matchAll(BARE_CITATION)) {
    const start = match.index ?? 0
    if (start > cursor) parts.push(text.slice(cursor, start))
    parts.push(<UnverifiedCitation key={start}>{match[0]}</UnverifiedCitation>)
    cursor = start + match[0].length
  }
  if (parts.length === 0) return text
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

function markBareCitations(children: ReactNode): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child === "string") return markString(child)
    if (!isValidElement(child)) return child
    // Can't match on type: react-markdown renders links through the component map.
    const props = child.props as { children?: ReactNode; href?: unknown }
    if (props?.href != null || child.type === UnverifiedCitation) return child
    const nested = props?.children
    if (nested == null) return child
    return cloneElement(child, undefined, markBareCitations(nested))
  })
}

/** A citation the model wrote is a claim about provenance, not proof of it. */
export function AnswerBody({ content, citations }: AnswerBodyProps) {
  const byUrl = useMemo(() => {
    const map = new Map<string, Citation>()
    for (const citation of citations) {
      const key = citationKey(citation.url)
      if (key) map.set(key, citation)
    }
    return map
  }, [citations])

  const components = useMemo<Components>(
    () => ({
      a({ href, children, node: _node, ...rest }) {
        const record = href ? byUrl.get(citationKey(href) ?? "") : undefined
        if (!record) return <UnverifiedCitation>{children}</UnverifiedCitation>
        // Never the model's own href or text: only the record was verified.
        return (
          <a href={record.url} {...rest}>
            Source: {record.domain}
          </a>
        )
      },
      p: ({ children, node: _node, ...rest }) => <p {...rest}>{markBareCitations(children)}</p>,
      li: ({ children, node: _node, ...rest }) => <li {...rest}>{markBareCitations(children)}</li>,
      h1: ({ children, node: _node, ...rest }) => <h1 {...rest}>{markBareCitations(children)}</h1>,
      h2: ({ children, node: _node, ...rest }) => <h2 {...rest}>{markBareCitations(children)}</h2>,
      h3: ({ children, node: _node, ...rest }) => <h3 {...rest}>{markBareCitations(children)}</h3>,
      h4: ({ children, node: _node, ...rest }) => <h4 {...rest}>{markBareCitations(children)}</h4>,
      h5: ({ children, node: _node, ...rest }) => <h5 {...rest}>{markBareCitations(children)}</h5>,
      h6: ({ children, node: _node, ...rest }) => <h6 {...rest}>{markBareCitations(children)}</h6>,
    }),
    [byUrl]
  )

  return <ReactMarkdown components={components}>{content}</ReactMarkdown>
}
