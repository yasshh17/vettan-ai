import { cleanup, render } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

import { AnswerBody } from "@/components/research/answer-body"

const CITATIONS = [{ domain: "cdc.gov", url: "https://www.cdc.gov/rsv/older-adults" }]

const TABLE = `## How they differ

| Property    | TCP        | UDP         |
|-------------|------------|-------------|
| Connection  | Handshake  | None        |
| Reliability | Guaranteed | Best effort |
`

afterEach(cleanup)

describe("answer structure", () => {
  it("renders a GFM table instead of literal pipes", () => {
    const { container } = render(<AnswerBody content={TABLE} citations={CITATIONS} />)

    expect(container.querySelector("table")).not.toBeNull()
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2)
    expect(container.textContent).not.toContain("|---")
  })

  it("puts the table in a horizontal scroller so it cannot overflow a phone", () => {
    const { container } = render(<AnswerBody content={TABLE} citations={CITATIONS} />)

    const wrapper = container.querySelector("table")?.parentElement
    expect(wrapper?.className).toContain("overflow-x-auto")
  })

  it("renders ## as a real heading element", () => {
    const { container } = render(<AnswerBody content={TABLE} citations={CITATIONS} />)

    expect(container.querySelector("h2")?.textContent).toBe("How they differ")
  })

  it("keeps a column's alignment from the delimiter row", () => {
    const { container } = render(
      <AnswerBody content={"| Name | Rate |\n|:--|--:|\n| A | 5% |\n"} citations={CITATIONS} />
    )

    const rate = container.querySelectorAll("tbody td")[1] as HTMLElement
    expect(rate.style.textAlign).toBe("right")
    expect((container.querySelectorAll("th")[1] as HTMLElement).style.textAlign).toBe("right")
  })

  it("keeps column headers as th cells", () => {
    const { container } = render(<AnswerBody content={TABLE} citations={CITATIONS} />)

    expect(Array.from(container.querySelectorAll("th")).map((t) => t.textContent)).toEqual([
      "Property",
      "TCP",
      "UDP",
    ])
  })
})
