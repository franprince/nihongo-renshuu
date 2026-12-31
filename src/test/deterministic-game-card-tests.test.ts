import path from "node:path"
import { describe, expect, test } from "bun:test"
import ts from "typescript"

export interface DeterministicGameCardDiagnostic {
  code: "random-question-global-answer-exclusion"
  file: string
  line: number
  card: string
  message: string
}

const RANDOM_QUESTION_CARDS = new Set(["NumberGameCard", "DateGameCard"])
const GLOBAL_OR_SHEET_ROOTS = new Set(["screen", "container"])
const UI_STATUS_LABELS = new Set([
  "Incorrect",
  "Incorrecto",
  "不正解",
  "Correct!",
  "¡Correcto!",
  "正解！",
  "Skipped",
  "Saltada",
  "スキップ",
  "Your answer:",
  "Tu respuesta:",
  "あなたの回答:",
  "Correct answer:",
  "Respuesta correcta:",
  "正解:",
])

const slash = (value: string) => value.replaceAll("\\", "/")
const isTestFile = (file: string) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr
  while (
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function tagNameOf(tagName: ts.JsxTagNameExpression): string {
  if (ts.isIdentifier(tagName)) return tagName.text
  if (ts.isPropertyAccessExpression(tagName)) return tagName.name.text
  return tagName.getText()
}

function isFixedLiteralValueExpr(expr: ts.Expression): boolean {
  const unwrapped = unwrapExpression(expr)

  if (
    ts.isNumericLiteral(unwrapped) ||
    ts.isBigIntLiteral(unwrapped) ||
    ts.isStringLiteralLike(unwrapped) ||
    unwrapped.kind === ts.SyntaxKind.TrueKeyword ||
    unwrapped.kind === ts.SyntaxKind.FalseKeyword
  ) {
    return true
  }

  if (ts.isTemplateExpression(unwrapped)) {
    return unwrapped.templateSpans.every((span) => isFixedLiteralValueExpr(span.expression))
  }

  if (ts.isPrefixUnaryExpression(unwrapped)) {
    const allowed =
      unwrapped.operator === ts.SyntaxKind.PlusToken ||
      unwrapped.operator === ts.SyntaxKind.MinusToken ||
      unwrapped.operator === ts.SyntaxKind.ExclamationToken ||
      unwrapped.operator === ts.SyntaxKind.TildeToken
    return allowed && isFixedLiteralValueExpr(unwrapped.operand)
  }

  if (ts.isBinaryExpression(unwrapped)) {
    if (
      unwrapped.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      unwrapped.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      return false
    }
    return isFixedLiteralValueExpr(unwrapped.left) && isFixedLiteralValueExpr(unwrapped.right)
  }

  if (ts.isArrayLiteralExpression(unwrapped)) {
    return unwrapped.elements.every(
      (el) => !ts.isOmittedExpression(el) && !ts.isSpreadElement(el) && isFixedLiteralValueExpr(el),
    )
  }

  if (ts.isObjectLiteralExpression(unwrapped)) {
    return unwrapped.properties.every((prop) => {
      if (ts.isPropertyAssignment(prop)) {
        if (ts.isComputedPropertyName(prop.name) && !isFixedLiteralValueExpr(prop.name.expression)) {
          return false
        }
        return isFixedLiteralValueExpr(prop.initializer)
      }
      return false
    })
  }

  return false
}

function isInlineFixedQuestionListExpr(expr: ts.Expression): boolean {
  const unwrapped = unwrapExpression(expr)
  if (!ts.isArrayLiteralExpression(unwrapped) || unwrapped.elements.length === 0) {
    return false
  }
  return unwrapped.elements.every(
    (el) => !ts.isOmittedExpression(el) && !ts.isSpreadElement(el) && isFixedLiteralValueExpr(el),
  )
}

function hasDeterministicQuestionProp(attributes: ts.JsxAttributes): boolean {
  let deterministic = false
  for (const prop of attributes.properties) {
    if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && prop.name.text === "reviewQuestions") {
      if (prop.initializer && ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
        deterministic = isInlineFixedQuestionListExpr(prop.initializer.expression)
      } else {
        deterministic = false
      }
    } else if (ts.isJsxSpreadAttribute(prop)) {
      deterministic = false
    }
  }
  return deterministic
}

function collectDirectConstDecls(
  statements: ts.NodeArray<ts.Statement>,
  target: Map<string, ts.VariableDeclaration>,
): void {
  for (const stmt of statements) {
    if (!ts.isVariableStatement(stmt)) continue
    const isConst = (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0
    for (const decl of stmt.declarationList.declarations) {
      if (isConst && ts.isIdentifier(decl.name) && decl.initializer) {
        target.set(decl.name.text, decl)
      } else if (ts.isIdentifier(decl.name)) {
        target.delete(decl.name.text)
      }
    }
  }
}

function getTestCallback(call: ts.CallExpression): ts.FunctionLikeDeclarationBase | undefined {
  const callee = call.expression
  let isTestCall = false

  if (ts.isIdentifier(callee) && (callee.text === "it" || callee.text === "test")) {
    isTestCall = true
  } else if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    (callee.expression.text === "it" || callee.expression.text === "test") &&
    ["only", "skip", "concurrent", "todo"].includes(callee.name.text)
  ) {
    isTestCall = true
  } else if (
    ts.isCallExpression(callee) &&
    ts.isPropertyAccessExpression(callee.expression) &&
    ts.isIdentifier(callee.expression.expression) &&
    (callee.expression.expression.text === "it" || callee.expression.expression.text === "test") &&
    callee.expression.name.text === "each"
  ) {
    isTestCall = true
  }

  if (!isTestCall) return undefined
  const fnArg = call.arguments[1]
  if (fnArg && (ts.isArrowFunction(fnArg) || ts.isFunctionExpression(fnArg))) {
    return fnArg
  }
  return undefined
}

function isResultSheetQuery(expr: ts.Expression): boolean {
  const unwrapped = unwrapExpression(expr)
  if (!ts.isCallExpression(unwrapped) || !ts.isPropertyAccessExpression(unwrapped.expression)) {
    return false
  }
  if (unwrapped.expression.name.text !== "querySelector") return false
  const firstArg = unwrapped.arguments[0]
  return Boolean(firstArg && ts.isStringLiteralLike(firstArg) && firstArg.text.includes(".result-sheet"))
}

function isGlobalOrSheetTarget(expr: ts.Expression, sheetVars: ReadonlySet<string>): boolean {
  const unwrapped = unwrapExpression(expr)
  if (ts.isIdentifier(unwrapped)) {
    return GLOBAL_OR_SHEET_ROOTS.has(unwrapped.text) || sheetVars.has(unwrapped.text)
  }
  if (ts.isPropertyAccessExpression(unwrapped)) {
    if (
      ts.isIdentifier(unwrapped.expression) &&
      unwrapped.expression.text === "document" &&
      (unwrapped.name.text === "body" || unwrapped.name.text === "documentElement")
    ) {
      return true
    }
  }
  return isResultSheetQuery(unwrapped)
}

function isKnownStatusLabelArg(arg: ts.Expression | undefined): boolean {
  if (!arg) return false
  const unwrapped = unwrapExpression(arg)
  return ts.isStringLiteralLike(unwrapped) && UI_STATUS_LABELS.has(unwrapped.text)
}

function getExpectChain(call: ts.CallExpression): {
  expectArg: ts.Expression
  matcherName: string
  negated: boolean
  matcherArgs: ts.NodeArray<ts.Expression>
} | undefined {
  if (!ts.isPropertyAccessExpression(call.expression)) return undefined
  const matcherName = call.expression.name.text
  let target: ts.Expression = call.expression.expression
  let negated = false

  if (ts.isPropertyAccessExpression(target) && target.name.text === "not") {
    negated = true
    target = target.expression
  }

  if (
    !ts.isCallExpression(target) ||
    !ts.isIdentifier(target.expression) ||
    target.expression.text !== "expect" ||
    target.arguments.length === 0
  ) {
    return undefined
  }

  return {
    expectArg: unwrapExpression(target.arguments[0]!),
    matcherName,
    negated,
    matcherArgs: call.arguments,
  }
}

function isGlobalAnswerExclusionAssertion(
  call: ts.CallExpression,
  sheetVars: ReadonlySet<string>,
  renderQueryVars: ReadonlySet<string>,
): boolean {
  const chain = getExpectChain(call)
  if (!chain) return false
  const { expectArg, matcherName, negated, matcherArgs } = chain

  // Case A: expect(within(sheet|container).queryByText(x)).toBeNull() / .not.toBeInTheDocument()
  //         expect(screen.queryByText(x)).toBeNull() / .not.toBeInTheDocument()
  //         expect(queryByText(x)).toBeNull()
  if (ts.isCallExpression(expectArg)) {
    const queryCallee = expectArg.expression
    let queryName: string | undefined
    let onGlobalOrSheet = false

    if (ts.isIdentifier(queryCallee) && renderQueryVars.has(queryCallee.text)) {
      queryName = queryCallee.text
      onGlobalOrSheet = true
    } else if (ts.isPropertyAccessExpression(queryCallee)) {
      queryName = queryCallee.name.text
      const receiver = unwrapExpression(queryCallee.expression)
      if (isGlobalOrSheetTarget(receiver, sheetVars)) {
        onGlobalOrSheet = true
      } else if (
        ts.isCallExpression(receiver) &&
        ts.isIdentifier(receiver.expression) &&
        receiver.expression.text === "within" &&
        receiver.arguments[0] &&
        isGlobalOrSheetTarget(receiver.arguments[0], sheetVars)
      ) {
        onGlobalOrSheet = true
      }
    }

    if (onGlobalOrSheet && queryName === "queryByText") {
      const isNegativePresence =
        (!negated && (matcherName === "toBeNull" || matcherName === "toBeFalsy")) ||
        (negated && (matcherName === "toBeInTheDocument" || matcherName === "toBeTruthy"))
      if (isNegativePresence && !isKnownStatusLabelArg(expectArg.arguments[0])) {
        return true
      }
    }

    if (onGlobalOrSheet && queryName === "queryAllByText") {
      const firstMatcherArg = matcherArgs[0]
      const isEmptyResult =
        !negated &&
        ((matcherName === "toHaveLength" &&
          firstMatcherArg &&
          ts.isNumericLiteral(firstMatcherArg) &&
          firstMatcherArg.text === "0") ||
          (matcherName === "toEqual" &&
            firstMatcherArg &&
            ts.isArrayLiteralExpression(firstMatcherArg) &&
            firstMatcherArg.elements.length === 0))
      if (isEmptyResult && !isKnownStatusLabelArg(expectArg.arguments[0])) {
        return true
      }
    }
  }

  // Case B: expect(sheet|container).not.toHaveTextContent(x)
  if (negated && matcherName === "toHaveTextContent" && isGlobalOrSheetTarget(expectArg, sheetVars)) {
    if (!isKnownStatusLabelArg(matcherArgs[0])) {
      return true
    }
  }

  // Case C: expect(sheet.textContent).not.toContain(x)
  if (
    negated &&
    matcherName === "toContain" &&
    ts.isPropertyAccessExpression(expectArg) &&
    expectArg.name.text === "textContent" &&
    isGlobalOrSheetTarget(expectArg.expression, sheetVars)
  ) {
    if (!isKnownStatusLabelArg(matcherArgs[0])) {
      return true
    }
  }

  return false
}

/**
 * Analyze test files for tests that render a random-question game card
 * (NumberGameCard or DateGameCard without an inline non-empty fixed-literal
 * reviewQuestions list after all spreads) while asserting a global or
 * result-sheet text exclusion of an answer value.
 */
export function analyzeDeterministicGameCardTests(
  files: Readonly<Record<string, string>>,
): DeterministicGameCardDiagnostic[] {
  const diagnostics: DeterministicGameCardDiagnostic[] = []

  for (const [rawFile, text] of Object.entries(files)) {
    const file = slash(rawFile)
    if (!isTestFile(file)) continue

    const scriptKind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind)
    const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1

    const analyzeTestBody = (
      fn: ts.FunctionLikeDeclarationBase,
      outerDecls: ReadonlyMap<string, ts.VariableDeclaration>,
    ) => {
      if (!fn.body) return

      const randomCards: Array<{ card: string; line: number }> = []
      const sheetVars = new Set<string>()
      const renderQueryVars = new Set<string>()
      const exclusionLines: number[] = []
      const visitedExternalDecls = new Set<ts.VariableDeclaration>()

      const collectCardsAndVars = (node: ts.Node) => {
        if (ts.isCallExpression(node) && getTestCallback(node)) return

        if (ts.isVariableDeclaration(node) && node.initializer) {
          if (ts.isIdentifier(node.name) && isResultSheetQuery(node.initializer)) {
            sheetVars.add(node.name.text)
          } else if (
            ts.isObjectBindingPattern(node.name) &&
            ts.isCallExpression(unwrapExpression(node.initializer))
          ) {
            const initCall = unwrapExpression(node.initializer) as ts.CallExpression
            if (ts.isIdentifier(initCall.expression) && initCall.expression.text === "render") {
              for (const el of node.name.elements) {
                const propName =
                  el.propertyName && ts.isIdentifier(el.propertyName)
                    ? el.propertyName.text
                    : ts.isIdentifier(el.name)
                      ? el.name.text
                      : undefined
                if ((propName === "queryByText" || propName === "queryAllByText") && ts.isIdentifier(el.name)) {
                  renderQueryVars.add(el.name.text)
                }
              }
            }
          }
        }

        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
          const card = tagNameOf(node.tagName)
          if (RANDOM_QUESTION_CARDS.has(card) && !hasDeterministicQuestionProp(node.attributes)) {
            randomCards.push({ card, line: lineOf(node) })
          }
        }

        if (ts.isCallExpression(node)) {
          const callee = unwrapExpression(node.expression)
          if (
            ts.isIdentifier(callee) &&
            (callee.text === "render" || callee.text === "rerender") &&
            node.arguments[0]
          ) {
            const arg = unwrapExpression(node.arguments[0])
            if (ts.isIdentifier(arg)) {
              const decl = outerDecls.get(arg.text)
              if (decl?.initializer && !visitedExternalDecls.has(decl)) {
                visitedExternalDecls.add(decl)
                collectCardsAndVars(decl.initializer)
              }
            }
          }
        }

        ts.forEachChild(node, collectCardsAndVars)
      }

      collectCardsAndVars(fn.body)
      if (randomCards.length === 0) return

      const collectExclusions = (node: ts.Node) => {
        if (ts.isCallExpression(node) && getTestCallback(node)) return
        if (ts.isCallExpression(node) && isGlobalAnswerExclusionAssertion(node, sheetVars, renderQueryVars)) {
          exclusionLines.push(lineOf(node))
        }
        ts.forEachChild(node, collectExclusions)
      }

      collectExclusions(fn.body)

      if (exclusionLines.length > 0) {
        for (const { card, line } of randomCards) {
          diagnostics.push({
            code: "random-question-global-answer-exclusion",
            file,
            line,
            card,
            message: `<${card}> renders a random question without an inline fixed reviewQuestions literal after spreads while the test excludes answer text globally or across .result-sheet (line ${exclusionLines[0]}). Pass an inline non-empty fixed-literal reviewQuestions list after any prop spreads so the revealed correct answer cannot collide with the excluded input.`,
          })
        }
      }
    }

    const walk = (node: ts.Node, outerDecls: ReadonlyMap<string, ts.VariableDeclaration>) => {
      let scopedDecls = outerDecls
      if (ts.isSourceFile(node) || ts.isBlock(node)) {
        const nextDecls = new Map(outerDecls)
        collectDirectConstDecls(node.statements, nextDecls)
        scopedDecls = nextDecls
      }

      if (ts.isCallExpression(node)) {
        const callback = getTestCallback(node)
        if (callback) {
          analyzeTestBody(callback, scopedDecls)
        }
      }
      ts.forEachChild(node, (child) => walk(child, scopedDecls))
    }

    walk(source, new Map())
  }

  return diagnostics.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.card.localeCompare(b.card),
  )
}

export function checkDeterministicGameCardTests(rootDir = process.cwd()): DeterministicGameCardDiagnostic[] {
  const root = path.resolve(rootDir)
  const srcDir = path.join(root, "src")
  const files: Record<string, string> = {}
  const selfFile = "src/test/deterministic-game-card-tests.test.ts"

  if (ts.sys.directoryExists(srcDir)) {
    for (const file of ts.sys.readDirectory(srcDir, [".ts", ".tsx"], ["**/node_modules/**", "**/.next/**"])) {
      const rel = slash(path.relative(root, file))
      if (rel === selfFile || !isTestFile(rel)) continue
      files[rel] = ts.sys.readFile(file) ?? ""
    }
  }

  return analyzeDeterministicGameCardTests(files)
}

describe("Deterministic game-card test static guard", () => {
  test("fails when NumberGameCard omits reviewQuestions and excludes typed answer across .result-sheet", () => {
    const result = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("Numbers: clears partial keypad input", () => {
          const { container } = render(
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              sessionId={1}
              onSessionEvent={mock()}
            />,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("78")).toBeNull()
        })
      `,
    })

    expect(result).toContainEqual(
      expect.objectContaining({
        code: "random-question-global-answer-exclusion",
        file: "src/components/game/primitives/__tests__/skipped-feedback.test.tsx",
        card: "NumberGameCard",
      }),
    )
  })

  test("fails when NumberGameCard or DateGameCard omits reviewQuestions and excludes answer text via screen or textContent", () => {
    const result = analyzeDeterministicGameCardTests({
      "src/components/numbers/flaky.test.tsx": `
        test("screen exclusion", () => {
          render(<NumberGameCard difficulty="medium" mode="kanjiToArabic" sessionId={1} onSessionEvent={mock()} />)
          expect(screen.queryByText("78")).not.toBeInTheDocument()
        })
        test("sheet textContent exclusion", () => {
          const { container } = render(<DateGameCard mode="months" sessionId={1} onSessionEvent={mock()} />)
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(sheet.textContent).not.toContain("part")
        })
      `,
    })

    expect(result).toHaveLength(2)
    expect(result.map((d) => d.card)).toEqual(["NumberGameCard", "DateGameCard"])
  })

  test("passes when reviewQuestions fixes the question with an inline fixed literal", () => {
    const result = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("Numbers: deterministic question", () => {
          const { container } = render(
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              reviewQuestions={[7]}
              sessionId={1}
              onSessionEvent={mock()}
            />,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("78")).toBeNull()
        })
        it("Dates: deterministic inline literal question", () => {
          const { container } = render(
            <DateGameCard
              mode="months"
              reviewQuestions={[
                {
                  display: "April",
                  displayName: "April",
                  displayNumber: "4",
                  answer: "しがつ",
                  romaji: "shigatsu",
                  kanji: "四月",
                },
              ]}
              sessionId={1}
              onSessionEvent={mock()}
            />,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("part")).toBeNull()
        })
      `,
    })

    expect(result).toEqual([])
  })

  test("fails when spreading props without a following inline fixed reviewQuestions literal, and passes once an inline fixed literal follows all spreads", () => {
    const rejectedSpreadCases = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("Numbers: spread render-prop sessionProps without reviewQuestions", () => {
          const { container } = render(
            <SingleQuestionSession>
              {(sessionProps) => (
                <NumberGameCard
                  difficulty="easy"
                  mode="kanjiToArabic"
                  {...sessionProps}
                />
              )}
            </SingleQuestionSession>,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("78")).toBeNull()
        })
        it("Date: spread local object containing reviewQuestions", () => {
          const deterministicProps = {
            sessionId: 1,
            onSessionEvent: mock(),
            reviewQuestions: [{ display: "April", answer: "しがつ", romaji: "shigatsu", kanji: "四月" }],
          }
          const { container } = render(
            <DateGameCard
              mode="months"
              {...deterministicProps}
            />,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("part")).toBeNull()
        })
        it("Numbers: spread after inline reviewQuestions can override it", () => {
          const { container } = render(
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              reviewQuestions={[7]}
              {...sessionProps}
            />,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("78")).toBeNull()
        })
      `,
    })

    expect(rejectedSpreadCases).toHaveLength(3)
    expect(rejectedSpreadCases.every((d) => d.code === "random-question-global-answer-exclusion")).toBe(true)

    const acceptedAfterSpreads = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("Numbers: spread sessionProps followed by inline fixed reviewQuestions", () => {
          const { container } = render(
            <SingleQuestionSession>
              {(sessionProps) => (
                <NumberGameCard
                  difficulty="easy"
                  mode="kanjiToArabic"
                  {...sessionProps}
                  reviewQuestions={[7]}
                />
              )}
            </SingleQuestionSession>,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("78")).toBeNull()
        })
        it("Dates: spread sessionProps followed by inline fixed reviewQuestions", () => {
          const { container } = render(
            <SingleQuestionSession>
              {(sessionProps) => (
                <DateGameCard
                  mode="months"
                  {...sessionProps}
                  reviewQuestions={[
                    {
                      display: "April",
                      displayName: "April",
                      displayNumber: "4",
                      answer: "しがつ",
                      romaji: "shigatsu",
                      kanji: "四月",
                    },
                  ]}
                />
              )}
            </SingleQuestionSession>,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("part")).toBeNull()
        })
      `,
    })

    expect(acceptedAfterSpreads).toEqual([])
  })

  test("fails when reviewQuestions is empty, undefined, uses variables or calls, or is mutated by a helper or before deferred render, and passes with an inline fixed literal", () => {
    const rejectedCases = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("empty reviewQuestions array", () => {
          render(
            <NumberGameCard difficulty="easy" mode="kanjiToArabic" reviewQuestions={[]} sessionId={1} onSessionEvent={mock()} />,
          )
          expect(screen.queryByText("78")).toBeNull()
        })
        it("undefined reviewQuestions", () => {
          render(
            <NumberGameCard difficulty="easy" mode="kanjiToArabic" reviewQuestions={undefined} sessionId={1} onSessionEvent={mock()} />,
          )
          expect(screen.queryByText("78")).toBeNull()
        })
        it("random call expression in reviewQuestions", () => {
          render(
            <SingleQuestionSession>
              {(sessionProps) => (
                <NumberGameCard
                  difficulty="easy"
                  mode="kanjiToArabic"
                  {...sessionProps}
                  reviewQuestions={[Math.floor(Math.random() * 10) + 1]}
                />
              )}
            </SingleQuestionSession>,
          )
          expect(screen.queryByText("78")).toBeNull()
        })
        it("reviewQuestions mutated by helper function receiving it as argument", () => {
          const reviewQuestions = [7]
          mutateQuestions(reviewQuestions)
          render(
            <SingleQuestionSession>
              {(sessionProps) => (
                <NumberGameCard
                  difficulty="easy"
                  mode="kanjiToArabic"
                  {...sessionProps}
                  reviewQuestions={reviewQuestions}
                />
              )}
            </SingleQuestionSession>,
          )
          expect(screen.queryByText("78")).toBeNull()
        })
        it("props spread from a call expression after inline reviewQuestions", () => {
          render(
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              reviewQuestions={[7]}
              {...getExtraProps()}
            />,
          )
          expect(screen.queryByText("78")).toBeNull()
        })
        it("props spread from a call expression without inline reviewQuestions", () => {
          render(
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              {...getSessionProps()}
            />,
          )
          expect(screen.queryByText("78")).not.toBeInTheDocument()
        })
        it("saved JSX card with reviewQuestions mutated before deferred render", () => {
          const reviewQuestions = [7]
          const card = (
            <SingleQuestionSession>
              {(sessionProps) => (
                <NumberGameCard
                  difficulty="easy"
                  mode="kanjiToArabic"
                  {...sessionProps}
                  reviewQuestions={reviewQuestions}
                />
              )}
            </SingleQuestionSession>
          )
          reviewQuestions[0] = Math.floor(Math.random() * 10) + 1
          render(card)
          expect(screen.queryByText("78")).toBeNull()
        })
        it("variable element inside inline reviewQuestions", () => {
          const aprilMonth = { display: "April", answer: "しがつ", romaji: "shigatsu", kanji: "四月" }
          render(
            <DateGameCard
              mode="months"
              reviewQuestions={[aprilMonth]}
              sessionId={1}
              onSessionEvent={mock()}
            />,
          )
          expect(screen.queryByText("part")).toBeNull()
        })
      `,
    })

    expect(rejectedCases).toHaveLength(8)
    expect(rejectedCases.every((d) => d.code === "random-question-global-answer-exclusion")).toBe(true)

    const acceptedDeferredInlineLiteral = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("saved JSX card with inline fixed literal reviewQuestions after spreads", () => {
          const card = (
            <SingleQuestionSession>
              {(sessionProps) => (
                <NumberGameCard
                  difficulty="easy"
                  mode="kanjiToArabic"
                  {...sessionProps}
                  reviewQuestions={[7]}
                />
              )}
            </SingleQuestionSession>
          )
          render(card)
          expect(screen.queryByText("78")).toBeNull()
        })
      `,
    })

    expect(acceptedDeferredInlineLiteral).toEqual([])
  })

  test("passes when random-question cards only check non-answer UI chrome or status labels", () => {
    const result = analyzeDeterministicGameCardTests({
      "src/components/numbers/chrome.test.tsx": `
        it("checks keypad announcements and status labels only", () => {
          const { container } = render(
            <NumberGameCard difficulty="easy" mode="kanjiToArabic" sessionId={1} onSessionEvent={mock()} />,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("Incorrect")).toBeNull()
          expect(screen.queryByRole("button", { name: "Show Number" })).toBeNull()
        })
      `,
    })

    expect(result).toEqual([])
  })

  test("real test suite has zero random-question + global answer exclusion anti-patterns", () => {
    const repository = path.resolve(import.meta.dir, "../..")
    expect(checkDeterministicGameCardTests(repository)).toEqual([])
  })
})
