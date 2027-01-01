import { describe, expect, it } from "bun:test"
import { render, screen } from "@testing-library/react"
import { QuestionDisplay } from "./question-display"

describe("QuestionDisplay", () => {
  it("renders 5 to 6 character Japanese prompts with aspect-square, width-only sizing, and fluid typography", () => {
    render(<QuestionDisplay value="おいしかった" lang="ja" />)

    const display = screen.getByTestId("question-display")
    expect(display).toHaveClass("question-cells", "flex", "items-center", "justify-center")

    const cells = Array.from(display.querySelectorAll(".genko-cell"))
    expect(cells).toHaveLength(6)
    expect(cells.map(cell => cell.textContent)).toEqual(["お", "い", "し", "か", "っ", "た"])

    for (const [index, cell] of cells.entries()) {
      expect(cell).toHaveClass(
        "genko-cell",
        "flex",
        "aspect-square",
        "min-w-0",
        "items-center",
        "justify-center",
        "w-14",
        "sm:w-20",
        "text-[clamp(1.375rem,7vw,1.875rem)]",
        "leading-none",
        "sm:text-5xl",
      )
      expect(cell).not.toHaveClass("size-14")
      expect(cell).not.toHaveClass("sm:size-20")
      if (index > 0) {
        expect(cell).toHaveClass("-ml-0.5")
      } else {
        expect(cell).not.toHaveClass("-ml-0.5")
      }
    }
  })

  it("renders 1 to 4 character Japanese prompts with aspect-square, width-only sizing, and fluid typography", () => {
    render(<QuestionDisplay value="にほんご" lang="ja" />)

    const display = screen.getByTestId("question-display")
    expect(display).toHaveClass("question-cells", "flex", "items-center", "justify-center")

    const cells = Array.from(display.querySelectorAll(".genko-cell"))
    expect(cells).toHaveLength(4)

    for (const cell of cells) {
      expect(cell).toHaveClass(
        "genko-cell",
        "flex",
        "aspect-square",
        "min-w-0",
        "items-center",
        "justify-center",
        "w-18",
        "sm:w-24",
        "text-[clamp(1.75rem,9vw,2.25rem)]",
        "leading-none",
        "sm:text-6xl",
      )
      expect(cell).not.toHaveClass("size-18")
      expect(cell).not.toHaveClass("sm:size-24")
    }
  })

  it("renders plain text without genko cells for prompts longer than 6 characters or non-Japanese prompts", () => {
    const { rerender } = render(<QuestionDisplay value="ありがとうござい" lang="ja" />)
    expect(screen.getByTestId("question-display").querySelectorAll(".genko-cell")).toHaveLength(0)

    rerender(<QuestionDisplay value="1234" lang="en" />)
    expect(screen.getByTestId("question-display").querySelectorAll(".genko-cell")).toHaveLength(0)
  })
})
