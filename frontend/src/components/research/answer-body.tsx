"use client"

import { Children, cloneElement, isValidElement, useMemo, type ReactNode } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"

import { citationKey } from "@/lib/citation-url"

interface Citation {
  domain: string
  url: string
}

interface AnswerBodyProps {
  content: string
  citations: Citation[]
}

const FOOTNOTE_HREF = /^#user-content-fn(ref)?-/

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

// Formatting inside the brackets splits one citation across sibling nodes: "[Source ", <strong>, "]".
function closingBracket(nodes: ReactNode[], from: number): number {
  for (let j = from + 1; j < nodes.length; j++) {
    const node = nodes[j]
    if (typeof node === "string") {
      if (node.includes("]")) return j
    } else if (isValidElement(node) && (node.props as { href?: unknown })?.href != null) {
      return -1
    }
  }
  return -1
}

function markBareCitations(children: ReactNode): ReactNode {
  const nodes = Children.toArray(children)
  const out: ReactNode[] = []
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (typeof node === "string") {
      const open = node.lastIndexOf("[Source")
      const close = open === -1 || node.includes("]", open) ? -1 : closingBracket(nodes, i)
      if (close === -1) {
        out.push(markString(node))
        continue
      }
      const tail = nodes[close] as string
      const end = tail.indexOf("]") + 1
      out.push(markString(node.slice(0, open)))
      out.push(
        <UnverifiedCitation key={`split-${i}`}>
          {[node.slice(open), ...nodes.slice(i + 1, close), tail.slice(0, end)]}
        </UnverifiedCitation>
      )
      nodes[close] = tail.slice(end)
      i = close - 1
      continue
    }
    if (!isValidElement(node)) {
      out.push(node)
      continue
    }
    // Can't match on type: react-markdown renders links through the component map.
    const props = node.props as { children?: ReactNode; href?: unknown }
    if (props?.href != null || node.type === UnverifiedCitation || props?.children == null) {
      out.push(node)
      continue
    }
    out.push(cloneElement(node, undefined, markBareCitations(props.children)))
  }
  return out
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
        // Only GFM's own footnote links make no provenance claim; any other anchor could pose as a citation.
        if (href && FOOTNOTE_HREF.test(href)) {
          return (
            <a href={href} {...rest}>
              {children}
            </a>
          )
        }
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
      // min-w forces the wrapper to scroll rather than letting cells squash on a phone.
      table: ({ children }) => (
        <div className="my-6 overflow-x-auto rounded-[14px] border border-neutral-800">
          <table className="w-full min-w-[560px] border-collapse text-[0.95rem] leading-[1.55] [&_tr:last-child_td]:border-b-0">
            {children}
          </table>
        </div>
      ),
      th: ({ children, style }) => (
        <th
          scope="col"
          style={style}
          className="border-b border-neutral-800 bg-neutral-800/40 px-4 py-3 text-left text-[0.8rem] font-semibold uppercase tracking-[0.08em] !text-gray-300"
        >
          {markBareCitations(children)}
        </th>
      ),
      td: ({ children, style }) => (
        <td
          style={style}
          className="border-b border-neutral-800/70 px-4 py-3 align-top !text-gray-200 first:!text-white">
          {markBareCitations(children)}
        </td>
      ),
    }),
    [byUrl]
  )

  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
      {content}
    </ReactMarkdown>
  )
}
