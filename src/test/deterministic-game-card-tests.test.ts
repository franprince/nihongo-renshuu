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

type SpreadReviewQuestionsStatus = "deterministic" | "non-deterministic" | "absent"

interface ConstBinding {
  decl: ts.VariableDeclaration
  init: ts.Expression
}

const MUTATING_ARRAY_METHODS = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
])

const MUTATING_OBJECT_STATIC_METHODS = new Set([
  "assign",
  "defineProperty",
  "defineProperties",
  "setPrototypeOf",
])

const MUTATING_REFLECT_STATIC_METHODS = new Set([
  "set",
  "deleteProperty",
  "defineProperty",
  "setPrototypeOf",
])

function propertyNameText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name)) return name.text
  if (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text
  if (ts.isComputedPropertyName(name)) {
    const expr = unwrapExpression(name.expression)
    if (ts.isStringLiteralLike(expr)) return expr.text
  }
  return undefined
}

function removeBindingName(name: ts.BindingName, target: Map<string, ConstBinding>): void {
  if (ts.isIdentifier(name)) {
    target.delete(name.text)
  } else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const el of name.elements) {
      if (ts.isBindingElement(el)) {
        removeBindingName(el.name, target)
      }
    }
  }
}

function collectDirectConstBindings(
  statements: ts.NodeArray<ts.Statement>,
  target: Map<string, ConstBinding>,
): void {
  for (const stmt of statements) {
    if (ts.isVariableStatement(stmt)) {
      const isConst = (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0
      for (const decl of stmt.declarationList.declarations) {
        if (isConst && ts.isIdentifier(decl.name) && decl.initializer) {
          target.set(decl.name.text, { decl, init: decl.initializer })
        } else {
          removeBindingName(decl.name, target)
        }
      }
    }
  }
}

function removeShadowedParamBindings(
  params: ts.NodeArray<ts.ParameterDeclaration>,
  target: Map<string, ConstBinding>,
): void {
  for (const param of params) {
    removeBindingName(param.name, target)
  }
}

function isReferenceExpr(expr: ts.Expression): boolean {
  const unwrapped = unwrapExpression(expr)
  return (
    ts.isIdentifier(unwrapped) ||
    ts.isPropertyAccessExpression(unwrapped) ||
    ts.isElementAccessExpression(unwrapped)
  )
}

function markExprMutated(
  expr: ts.Expression,
  bindings: ReadonlyMap<string, ConstBinding>,
  mutatedDecls: Set<ts.VariableDeclaration>,
  seen = new Set<ts.VariableDeclaration>(),
): void {
  const unwrapped = unwrapExpression(expr)

  if (ts.isIdentifier(unwrapped)) {
    const binding = bindings.get(unwrapped.text)
    if (!binding || seen.has(binding.decl)) return
    seen.add(binding.decl)
    mutatedDecls.add(binding.decl)
    if (isReferenceExpr(binding.init)) {
      markExprMutated(binding.init, bindings, mutatedDecls, seen)
    }
    return
  }

  if (ts.isPropertyAccessExpression(unwrapped)) {
    const receiver = unwrapExpression(unwrapped.expression)
    markExprMutated(receiver, bindings, mutatedDecls, seen)
    if (ts.isIdentifier(receiver)) {
      const receiverBinding = bindings.get(receiver.text)
      if (receiverBinding) {
        const init = unwrapExpression(receiverBinding.init)
        if (ts.isObjectLiteralExpression(init)) {
          for (const prop of init.properties) {
            if (ts.isPropertyAssignment(prop) && propertyNameText(prop.name) === unwrapped.name.text) {
              if (isReferenceExpr(prop.initializer)) {
                markExprMutated(prop.initializer, bindings, mutatedDecls, seen)
              }
            } else if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === unwrapped.name.text) {
              markExprMutated(prop.name, bindings, mutatedDecls, seen)
            }
          }
        }
      }
    }
    return
  }

  if (ts.isElementAccessExpression(unwrapped)) {
    markExprMutated(unwrapped.expression, bindings, mutatedDecls, seen)
  }
}

function markAssignmentTargetMutated(
  target: ts.Expression,
  bindings: ReadonlyMap<string, ConstBinding>,
  mutatedDecls: Set<ts.VariableDeclaration>,
): void {
  const unwrapped = unwrapExpression(target)
  if (ts.isPropertyAccessExpression(unwrapped) || ts.isElementAccessExpression(unwrapped)) {
    markExprMutated(unwrapped, bindings, mutatedDecls)
    return
  }
  if (ts.isArrayLiteralExpression(unwrapped)) {
    for (const el of unwrapped.elements) {
      if (ts.isOmittedExpression(el)) continue
      if (ts.isSpreadElement(el)) {
        markAssignmentTargetMutated(el.expression, bindings, mutatedDecls)
      } else if (ts.isBinaryExpression(el) && el.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        markAssignmentTargetMutated(el.left, bindings, mutatedDecls)
      } else {
        markAssignmentTargetMutated(el, bindings, mutatedDecls)
      }
    }
    return
  }
  if (ts.isObjectLiteralExpression(unwrapped)) {
    for (const prop of unwrapped.properties) {
      if (ts.isPropertyAssignment(prop)) {
        markAssignmentTargetMutated(prop.initializer, bindings, mutatedDecls)
      } else if (ts.isSpreadAssignment(prop)) {
        markAssignmentTargetMutated(prop.expression, bindings, mutatedDecls)
      }
    }
  }
}

function recordNodeMutations(
  node: ts.Node,
  bindings: ReadonlyMap<string, ConstBinding>,
  mutatedDecls: Set<ts.VariableDeclaration>,
): void {
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  ) {
    markAssignmentTargetMutated(node.left, bindings, mutatedDecls)
    return
  }

  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    markAssignmentTargetMutated(node.operand, bindings, mutatedDecls)
    return
  }

  if (ts.isDeleteExpression(node)) {
    markAssignmentTargetMutated(node.expression, bindings, mutatedDecls)
    return
  }

  if (ts.isCallExpression(node)) {
    const callee = unwrapExpression(node.expression)
    let methodName: string | undefined
    let receiver: ts.Expression | undefined

    if (ts.isPropertyAccessExpression(callee)) {
      methodName = callee.name.text
      receiver = unwrapExpression(callee.expression)
    } else if (ts.isElementAccessExpression(callee)) {
      const arg = unwrapExpression(callee.argumentExpression)
      if (ts.isStringLiteralLike(arg)) {
        methodName = arg.text
        receiver = unwrapExpression(callee.expression)
      }
    }

    if (methodName && receiver) {
      if (MUTATING_ARRAY_METHODS.has(methodName)) {
        markExprMutated(receiver, bindings, mutatedDecls)
      } else if (
        ts.isIdentifier(receiver) &&
        receiver.text === "Object" &&
        MUTATING_OBJECT_STATIC_METHODS.has(methodName) &&
        node.arguments[0]
      ) {
        markExprMutated(node.arguments[0], bindings, mutatedDecls)
      } else if (
        ts.isIdentifier(receiver) &&
        receiver.text === "Reflect" &&
        MUTATING_REFLECT_STATIC_METHODS.has(methodName) &&
        node.arguments[0]
      ) {
        markExprMutated(node.arguments[0], bindings, mutatedDecls)
      }
    }
  }
}

function isDeterministicValueExpr(
  expr: ts.Expression,
  bindings: ReadonlyMap<string, ConstBinding>,
  mutatedDecls: ReadonlySet<ts.VariableDeclaration>,
  seen = new Set<string>(),
): boolean {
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
    return unwrapped.templateSpans.every((span) =>
      isDeterministicValueExpr(span.expression, bindings, mutatedDecls, seen),
    )
  }

  if (ts.isPrefixUnaryExpression(unwrapped)) {
    const allowed =
      unwrapped.operator === ts.SyntaxKind.PlusToken ||
      unwrapped.operator === ts.SyntaxKind.MinusToken ||
      unwrapped.operator === ts.SyntaxKind.ExclamationToken ||
      unwrapped.operator === ts.SyntaxKind.TildeToken
    return allowed && isDeterministicValueExpr(unwrapped.operand, bindings, mutatedDecls, seen)
  }

  if (ts.isBinaryExpression(unwrapped)) {
    if (
      unwrapped.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      unwrapped.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      return false
    }
    return (
      isDeterministicValueExpr(unwrapped.left, bindings, mutatedDecls, seen) &&
      isDeterministicValueExpr(unwrapped.right, bindings, mutatedDecls, seen)
    )
  }

  if (ts.isConditionalExpression(unwrapped)) {
    return (
      isDeterministicValueExpr(unwrapped.condition, bindings, mutatedDecls, seen) &&
      isDeterministicValueExpr(unwrapped.whenTrue, bindings, mutatedDecls, seen) &&
      isDeterministicValueExpr(unwrapped.whenFalse, bindings, mutatedDecls, seen)
    )
  }

  if (ts.isArrayLiteralExpression(unwrapped)) {
    return analyzeDeterministicArrayExpr(unwrapped, bindings, mutatedDecls, seen).deterministic
  }

  if (ts.isObjectLiteralExpression(unwrapped)) {
    return unwrapped.properties.every((prop) => {
      if (ts.isPropertyAssignment(prop)) {
        if (
          ts.isComputedPropertyName(prop.name) &&
          !isDeterministicValueExpr(prop.name.expression, bindings, mutatedDecls, seen)
        ) {
          return false
        }
        return isDeterministicValueExpr(prop.initializer, bindings, mutatedDecls, seen)
      }
      if (ts.isShorthandPropertyAssignment(prop)) {
        return isDeterministicValueExpr(prop.name, bindings, mutatedDecls, seen)
      }
      if (ts.isSpreadAssignment(prop)) {
        return isDeterministicValueExpr(prop.expression, bindings, mutatedDecls, seen)
      }
      return false
    })
  }

  if (ts.isPropertyAccessExpression(unwrapped)) {
    return isDeterministicValueExpr(unwrapped.expression, bindings, mutatedDecls, seen)
  }

  if (ts.isElementAccessExpression(unwrapped)) {
    return (
      isDeterministicValueExpr(unwrapped.expression, bindings, mutatedDecls, seen) &&
      isDeterministicValueExpr(unwrapped.argumentExpression, bindings, mutatedDecls, seen)
    )
  }

  if (ts.isIdentifier(unwrapped)) {
    if (seen.has(unwrapped.text)) return false
    const bound = bindings.get(unwrapped.text)
    if (!bound || mutatedDecls.has(bound.decl)) return false
    const nextSeen = new Set(seen)
    nextSeen.add(unwrapped.text)
    return isDeterministicValueExpr(bound.init, bindings, mutatedDecls, nextSeen)
  }

  return false
}

function analyzeDeterministicArrayExpr(
  expr: ts.Expression,
  bindings: ReadonlyMap<string, ConstBinding>,
  mutatedDecls: ReadonlySet<ts.VariableDeclaration>,
  seen = new Set<string>(),
): { deterministic: boolean; nonEmpty: boolean } {
  const unwrapped = unwrapExpression(expr)
  if (ts.isArrayLiteralExpression(unwrapped)) {
    let nonEmpty = false
    for (const el of unwrapped.elements) {
      if (ts.isOmittedExpression(el)) {
        return { deterministic: false, nonEmpty: false }
      }
      if (ts.isSpreadElement(el)) {
        const spread = analyzeDeterministicArrayExpr(el.expression, bindings, mutatedDecls, seen)
        if (!spread.deterministic) {
          return { deterministic: false, nonEmpty: false }
        }
        if (spread.nonEmpty) {
          nonEmpty = true
        }
      } else {
        if (!isDeterministicValueExpr(el, bindings, mutatedDecls, seen)) {
          return { deterministic: false, nonEmpty: false }
        }
        nonEmpty = true
      }
    }
    return { deterministic: true, nonEmpty }
  }
  if (ts.isIdentifier(unwrapped)) {
    if (seen.has(unwrapped.text)) return { deterministic: false, nonEmpty: false }
    const bound = bindings.get(unwrapped.text)
    if (!bound || mutatedDecls.has(bound.decl)) return { deterministic: false, nonEmpty: false }
    const nextSeen = new Set(seen)
    nextSeen.add(unwrapped.text)
    return analyzeDeterministicArrayExpr(bound.init, bindings, mutatedDecls, nextSeen)
  }
  return { deterministic: false, nonEmpty: false }
}

function isDeterministicQuestionListExpr(
  expr: ts.Expression,
  bindings: ReadonlyMap<string, ConstBinding>,
  mutatedDecls: ReadonlySet<ts.VariableDeclaration>,
  seen = new Set<string>(),
): boolean {
  const result = analyzeDeterministicArrayExpr(expr, bindings, mutatedDecls, seen)
  return result.deterministic && result.nonEmpty
}

function getSpreadReviewQuestionsStatus(
  expr: ts.Expression,
  bindings: ReadonlyMap<string, ConstBinding>,
  mutatedDecls: ReadonlySet<ts.VariableDeclaration>,
  seen = new Set<string>(),
): SpreadReviewQuestionsStatus {
  const unwrapped = unwrapExpression(expr)
  if (ts.isObjectLiteralExpression(unwrapped)) {
    let status: SpreadReviewQuestionsStatus = "absent"
    for (const prop of unwrapped.properties) {
      if (ts.isPropertyAssignment(prop) && propertyNameText(prop.name) === "reviewQuestions") {
        status = isDeterministicQuestionListExpr(prop.initializer, bindings, mutatedDecls, seen)
          ? "deterministic"
          : "non-deterministic"
      } else if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === "reviewQuestions") {
        status = isDeterministicQuestionListExpr(prop.name, bindings, mutatedDecls, seen)
          ? "deterministic"
          : "non-deterministic"
      } else if (ts.isSpreadAssignment(prop)) {
        const nested = getSpreadReviewQuestionsStatus(prop.expression, bindings, mutatedDecls, seen)
        if (nested !== "absent") {
          status = nested
        }
      }
    }
    return status
  }
  if (ts.isIdentifier(unwrapped)) {
    if (seen.has(unwrapped.text)) return "absent"
    const bound = bindings.get(unwrapped.text)
    if (!bound) return "absent"
    if (mutatedDecls.has(bound.decl)) return "non-deterministic"
    const nextSeen = new Set(seen)
    nextSeen.add(unwrapped.text)
    return getSpreadReviewQuestionsStatus(bound.init, bindings, mutatedDecls, nextSeen)
  }
  return "absent"
}

function hasDeterministicQuestionProp(
  attributes: ts.JsxAttributes,
  bindings: ReadonlyMap<string, ConstBinding>,
  mutatedDecls: ReadonlySet<ts.VariableDeclaration>,
): boolean {
  let deterministic = false
  for (const prop of attributes.properties) {
    if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && prop.name.text === "reviewQuestions") {
      if (prop.initializer && ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
        deterministic = isDeterministicQuestionListExpr(prop.initializer.expression, bindings, mutatedDecls)
      } else {
        deterministic = false
      }
    } else if (ts.isJsxSpreadAttribute(prop)) {
      const spreadStatus = getSpreadReviewQuestionsStatus(prop.expression, bindings, mutatedDecls)
      if (spreadStatus === "deterministic") {
        deterministic = true
      } else if (spreadStatus === "non-deterministic") {
        deterministic = false
      }
    }
  }
  return deterministic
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
 * (NumberGameCard or DateGameCard without reviewQuestions) while asserting
 * a global or result-sheet text exclusion of an answer value.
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

    const outerMutatedDecls = new Set<ts.VariableDeclaration>()

    const collectOuterMutations = (node: ts.Node, currentBindings: ReadonlyMap<string, ConstBinding>) => {
      if (ts.isCallExpression(node) && getTestCallback(node)) return

      let scopedBindings = currentBindings
      if (ts.isSourceFile(node) || ts.isBlock(node)) {
        const nextBindings = new Map(currentBindings)
        collectDirectConstBindings(node.statements, nextBindings)
        scopedBindings = nextBindings
      } else if (ts.isFunctionLike(node)) {
        const nextBindings = new Map(currentBindings)
        removeShadowedParamBindings(node.parameters, nextBindings)
        scopedBindings = nextBindings
      }

      recordNodeMutations(node, scopedBindings, outerMutatedDecls)
      ts.forEachChild(node, (child) => collectOuterMutations(child, scopedBindings))
    }

    collectOuterMutations(source, new Map())

    const analyzeTestBody = (
      fn: ts.FunctionLikeDeclarationBase,
      outerBindings: ReadonlyMap<string, ConstBinding>,
    ) => {
      const candidateCards: Array<{
        card: string
        line: number
        attributes: ts.JsxAttributes
        bindings: ReadonlyMap<string, ConstBinding>
      }> = []
      const sheetVars = new Set<string>()
      const renderQueryVars = new Set<string>()
      const exclusionLines: number[] = []
      const mutatedDecls = new Set<ts.VariableDeclaration>(outerMutatedDecls)
      const visitedExternalDecls = new Set<ts.VariableDeclaration>()

      const collectBindingsAndCards = (
        node: ts.Node,
        currentBindings: ReadonlyMap<string, ConstBinding>,
      ) => {
        if (ts.isCallExpression(node) && getTestCallback(node)) return

        let scopedBindings = currentBindings
        if (ts.isBlock(node)) {
          const nextBindings = new Map(currentBindings)
          collectDirectConstBindings(node.statements, nextBindings)
          scopedBindings = nextBindings
        } else if (ts.isFunctionLike(node) && node !== fn) {
          const nextBindings = new Map(currentBindings)
          removeShadowedParamBindings(node.parameters, nextBindings)
          scopedBindings = nextBindings
        }

        recordNodeMutations(node, scopedBindings, mutatedDecls)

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
          if (RANDOM_QUESTION_CARDS.has(card)) {
            candidateCards.push({
              card,
              line: lineOf(node),
              attributes: node.attributes,
              bindings: scopedBindings,
            })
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
              const bound = scopedBindings.get(arg.text)
              if (
                bound &&
                fn.body &&
                (bound.decl.pos < fn.body.pos || bound.decl.end > fn.body.end) &&
                !visitedExternalDecls.has(bound.decl)
              ) {
                visitedExternalDecls.add(bound.decl)
                collectBindingsAndCards(bound.init, outerBindings)
              }
            }
          }
        }

        ts.forEachChild(node, (child) => collectBindingsAndCards(child, scopedBindings))
      }

      if (fn.body) {
        const testBindings = new Map(outerBindings)
        removeShadowedParamBindings(fn.parameters, testBindings)
        collectBindingsAndCards(fn.body, testBindings)
      }

      const randomCards = candidateCards
        .filter(
          (candidate) =>
            !hasDeterministicQuestionProp(candidate.attributes, candidate.bindings, mutatedDecls),
        )
        .map(({ card, line }) => ({ card, line }))

      if (randomCards.length === 0 || !fn.body) return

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
            message: `<${card}> renders a random question without reviewQuestions while the test excludes answer text globally or across .result-sheet (line ${exclusionLines[0]}). Pass deterministic reviewQuestions so the revealed correct answer cannot collide with the excluded input.`,
          })
        }
      }
    }

    const walk = (node: ts.Node, outerBindings: ReadonlyMap<string, ConstBinding>) => {
      let scopedBindings = outerBindings
      if (ts.isSourceFile(node) || ts.isBlock(node)) {
        const nextBindings = new Map(outerBindings)
        collectDirectConstBindings(node.statements, nextBindings)
        scopedBindings = nextBindings
      } else if (ts.isFunctionLike(node)) {
        const nextBindings = new Map(outerBindings)
        removeShadowedParamBindings(node.parameters, nextBindings)
        scopedBindings = nextBindings
      }

      if (ts.isCallExpression(node)) {
        const callback = getTestCallback(node)
        if (callback) {
          analyzeTestBody(callback, scopedBindings)
        }
      }
      ts.forEachChild(node, (child) => walk(child, scopedBindings))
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

  test("passes when reviewQuestions fixes the question deterministically", () => {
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
      `,
    })

    expect(result).toEqual([])
  })

  test("fails when spreading session-only props without fixing the question, and passes once reviewQuestions is fixed", () => {
    const withSpreadSessionPropsOnly = analyzeDeterministicGameCardTests({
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
        it("Date: spread local session object without reviewQuestions", () => {
          const sessionProps = { sessionId: 1, onSessionEvent: mock(), isFinalQuestion: true }
          const { container } = render(
            <DateGameCard
              mode="months"
              {...sessionProps}
            />,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("part")).toBeNull()
        })
      `,
    })

    expect(withSpreadSessionPropsOnly).toHaveLength(2)
    expect(withSpreadSessionPropsOnly).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "random-question-global-answer-exclusion",
          card: "NumberGameCard",
        }),
        expect.objectContaining({
          code: "random-question-global-answer-exclusion",
          card: "DateGameCard",
        }),
      ]),
    )

    const withSpreadSessionPropsAndFixedQuestion = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("Numbers: spread sessionProps with explicit reviewQuestions", () => {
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
        it("Date: spread object containing provably non-empty reviewQuestions", () => {
          const aprilMonth = {
            display: "April",
            answer: "しがつ",
            romaji: "shigatsu",
            kanji: "四月",
          }
          const deterministicProps = {
            sessionId: 1,
            onSessionEvent: mock(),
            reviewQuestions: [aprilMonth],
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
      `,
    })

    expect(withSpreadSessionPropsAndFixedQuestion).toEqual([])
  })

  test("fails when reviewQuestions is empty, undefined, or overridden to non-deterministic", () => {
    const result = analyzeDeterministicGameCardTests({
      "src/components/numbers/non-deterministic-review.test.tsx": `
        it("empty reviewQuestions array", () => {
          const { container } = render(
            <NumberGameCard difficulty="easy" mode="kanjiToArabic" reviewQuestions={[]} sessionId={1} onSessionEvent={mock()} />,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("78")).toBeNull()
        })
        it("undefined reviewQuestions", () => {
          const { container } = render(
            <NumberGameCard difficulty="easy" mode="kanjiToArabic" reviewQuestions={undefined} sessionId={1} onSessionEvent={mock()} />,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("78")).toBeNull()
        })
        it("spread overrides reviewQuestions to empty", () => {
          const override = { reviewQuestions: [] }
          const { container } = render(
            <NumberGameCard difficulty="easy" mode="kanjiToArabic" reviewQuestions={[7]} {...override} sessionId={1} onSessionEvent={mock()} />,
          )
          const sheet = container.querySelector(".result-sheet") as HTMLElement
          expect(within(sheet).queryByText("78")).toBeNull()
        })
      `,
    })

    expect(result).toHaveLength(3)
    expect(result.every((d) => d.code === "random-question-global-answer-exclusion")).toBe(true)
  })

  test("fails when spread session props include a random question in reviewQuestions with global exclusion, and passes with a fixed question", () => {
    const withRandomQuestionAndGlobalExclusion = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("Numbers: spread sessionProps with Math.random() reviewQuestions and global exclusion", () => {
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
        it("Numbers: spread sessionProps with helper-generated random question bound to const", () => {
          const randomQuestion = generateRandomNumber("easy")
          const sessionProps = { sessionId: 1, onSessionEvent: mock(), reviewQuestions: [randomQuestion] }
          render(
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              {...sessionProps}
            />,
          )
          expect(screen.queryByText("78")).not.toBeInTheDocument()
        })
        it("Numbers: mixed fixed and random reviewQuestions with spread sessionProps", () => {
          render(
            <SingleQuestionSession>
              {(sessionProps) => (
                <NumberGameCard
                  difficulty="easy"
                  mode="kanjiToArabic"
                  {...sessionProps}
                  reviewQuestions={[7, Math.floor(Math.random() * 10)]}
                />
              )}
            </SingleQuestionSession>,
          )
          expect(screen.queryByText("78")).toBeNull()
        })
      `,
    })

    expect(withRandomQuestionAndGlobalExclusion).toHaveLength(3)
    expect(withRandomQuestionAndGlobalExclusion.every((d) => d.code === "random-question-global-answer-exclusion")).toBe(true)
    expect(withRandomQuestionAndGlobalExclusion.every((d) => d.card === "NumberGameCard")).toBe(true)

    const withFixedQuestionAndGlobalExclusion = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("Numbers: spread sessionProps with fixed numeric reviewQuestions and global exclusion", () => {
          render(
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
          expect(screen.queryByText("78")).toBeNull()
        })
        it("Numbers: spread sessionProps with fixed const question and global exclusion", () => {
          const fixedQuestion = 7
          const sessionProps = { sessionId: 1, onSessionEvent: mock(), reviewQuestions: [fixedQuestion] }
          render(
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              {...sessionProps}
            />,
          )
          expect(screen.queryByText("78")).not.toBeInTheDocument()
        })
      `,
    })

    expect(withFixedQuestionAndGlobalExclusion).toEqual([])
  })

  test("fails when a const reviewQuestions list is mutated before render with spread session props and global exclusion, and passes when unmodified", () => {
    const withMutatedConstList = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("Numbers: const reviewQuestions element replaced with random number before render", () => {
          const reviewQuestions = [7]
          reviewQuestions[0] = Math.floor(Math.random() * 10) + 1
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
        it("Numbers: const reviewQuestions mutated via splice before render", () => {
          const reviewQuestions = [7]
          reviewQuestions.splice(0, 1, Math.floor(Math.random() * 10) + 1)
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
          expect(screen.queryByText("78")).not.toBeInTheDocument()
        })
        it("Numbers: const sessionProps reviewQuestions mutated before render", () => {
          const sessionProps = { sessionId: 1, onSessionEvent: mock(), reviewQuestions: [7] }
          sessionProps.reviewQuestions[0] = Math.floor(Math.random() * 10) + 1
          render(
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              {...sessionProps}
            />,
          )
          expect(screen.queryByText("78")).toBeNull()
        })
      `,
    })

    expect(withMutatedConstList).toHaveLength(3)
    expect(withMutatedConstList.every((d) => d.code === "random-question-global-answer-exclusion")).toBe(true)
    expect(withMutatedConstList.every((d) => d.card === "NumberGameCard")).toBe(true)

    const withUnmodifiedConstList = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("Numbers: unmodified const reviewQuestions with spread sessionProps and global exclusion", () => {
          const reviewQuestions = [7]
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
        it("Numbers: unmodified const sessionProps with fixed reviewQuestions and global exclusion", () => {
          const sessionProps = { sessionId: 1, onSessionEvent: mock(), reviewQuestions: [7] }
          render(
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              {...sessionProps}
            />,
          )
          expect(screen.queryByText("78")).not.toBeInTheDocument()
        })
      `,
    })

    expect(withUnmodifiedConstList).toEqual([])
  })

  test("fails when a card is saved in a variable and reviewQuestions is mutated to a random value before render with spread session props and global exclusion, and passes with a fixed list", () => {
    const withDeferredRenderMutation = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("Numbers: saved JSX card with render-prop spread sessionProps mutated before render", () => {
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
        it("Numbers: saved JSX card with spread sessionProps object mutated before render", () => {
          const reviewQuestions = [7]
          const sessionProps = { sessionId: 1, onSessionEvent: mock(), reviewQuestions }
          const card = (
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              {...sessionProps}
            />
          )
          reviewQuestions[0] = Math.floor(Math.random() * 10) + 1
          render(card)
          expect(screen.queryByText("78")).not.toBeInTheDocument()
        })
        it("Numbers: saved JSX card with sessionProps.reviewQuestions mutated before render", () => {
          const sessionProps = { sessionId: 1, onSessionEvent: mock(), reviewQuestions: [7] }
          const card = (
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              {...sessionProps}
            />
          )
          sessionProps.reviewQuestions[0] = Math.floor(Math.random() * 10) + 1
          render(card)
          expect(screen.queryByText("78")).toBeNull()
        })
      `,
    })

    expect(withDeferredRenderMutation).toHaveLength(3)
    expect(withDeferredRenderMutation.every((d) => d.code === "random-question-global-answer-exclusion")).toBe(true)
    expect(withDeferredRenderMutation.every((d) => d.card === "NumberGameCard")).toBe(true)

    const withDeferredRenderFixedList = analyzeDeterministicGameCardTests({
      "src/components/game/primitives/__tests__/skipped-feedback.test.tsx": `
        it("Numbers: saved JSX card with unmodified reviewQuestions and spread sessionProps", () => {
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
          render(card)
          expect(screen.queryByText("78")).toBeNull()
        })
        it("Numbers: saved JSX card with unmodified spread sessionProps object", () => {
          const reviewQuestions = [7]
          const sessionProps = { sessionId: 1, onSessionEvent: mock(), reviewQuestions }
          const card = (
            <NumberGameCard
              difficulty="easy"
              mode="kanjiToArabic"
              {...sessionProps}
            />
          )
          render(card)
          expect(screen.queryByText("78")).not.toBeInTheDocument()
        })
      `,
    })

    expect(withDeferredRenderFixedList).toEqual([])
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
