import ts from 'typescript'
import { parentPort } from 'node:worker_threads'
import type { Analysis, Observation } from './ast.ts'

// Parse only. No module resolution, eval, transpilation or execution of source text.
function parse(text: string): Analysis {
  const file = ts.createSourceFile('rule.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  if ((file as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length)
    return { observations: [], error: 'syntax' }
  const observations: Observation[] = []
  const bound = new Set<string>()
  let unsafe = false
  const unwrap = (n: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(n) ? unwrap(n.expression) : n
  // The standard ServiceNow wrapper forwards the platform's current unchanged.
  function forwarded(p: ts.ParameterDeclaration) {
    const fn = p.parent
    if (!ts.isFunctionExpression(fn) || fn.parameters[0] !== p || p.initializer || p.dotDotDotToken)
      return false
    let outer: ts.Node = fn
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent
    const call = outer.parent
    return (
      ts.isCallExpression(call) && call.expression === outer && call.arguments[0]?.getText(file) === 'current'
    )
  }
  function binding(n: ts.BindingName) {
    if (ts.isIdentifier(n)) bound.add(n.text)
    else for (const e of n.elements) if (ts.isBindingElement(e)) binding(e.name)
  }
  const assignment = (n: ts.Node) =>
    ts.isBinaryExpression(n) &&
    n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  function inspect(n: ts.Node, depth: number) {
    if (depth > 128 || observations.length > 2048) throw Error()
    if (ts.isVariableDeclaration(n) || ts.isParameter(n)) {
      if (!(ts.isParameter(n) && ts.isIdentifier(n.name) && n.name.text === 'current' && forwarded(n)))
        binding(n.name)
    }
    if (
      (ts.isFunctionDeclaration(n) ||
        ts.isClassDeclaration(n) ||
        ts.isFunctionExpression(n) ||
        ts.isClassExpression(n)) &&
      n.name
    )
      binding(n.name)
    if (
      ts.isWithStatement(n) ||
      ts.isImportDeclaration(n) ||
      ts.isExportDeclaration(n) ||
      (ts.isCallExpression(n) && n.expression.getText(file) === 'eval')
    )
      unsafe = true
    if (ts.isBinaryExpression(n) && assignment(n)) {
      const lhs = unwrap(n.left)
      if (ts.isIdentifier(lhs)) bound.add(lhs.text)
      if (ts.isObjectLiteralExpression(lhs) || ts.isArrayLiteralExpression(lhs)) unsafe = true
    }
    if (ts.isForInStatement(n) || ts.isForOfStatement(n)) {
      if (ts.isIdentifier(n.initializer)) bound.add(n.initializer.text)
      else if (!ts.isVariableDeclarationList(n.initializer)) unsafe = true
    }
    if (ts.isPostfixUnaryExpression(n) || ts.isPrefixUnaryExpression(n)) {
      const x = unwrap(n.operand)
      if (
        ts.isIdentifier(x) &&
        (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
      )
        bound.add(x.text)
    }
    const emit = (relation: Observation['relation'], name = '', receiver?: string) => {
      const { line, character } = file.getLineAndCharacterOfPosition(n.getStart(file))
      observations.push({
        relation,
        receiver,
        name,
        locator: 'script#L' + (line + 1) + ':' + (character + 1) + '@' + n.getStart(file) + '-' + n.end,
      })
    }
    if (ts.isNewExpression(n)) {
      const ctor = n.expression
      const literal = n.arguments?.[0]
      if (ts.isIdentifier(ctor)) {
        const name = ctor.text
        if (['GlideRecord', 'GlideRecordSecure', 'GlideAggregate', 'GlideAjax'].includes(name)) {
          if (literal && ts.isStringLiteral(literal) && /^[a-zA-Z_]\w*(?:\.\w+)?$/.test(literal.text))
            emit(name === 'GlideAjax' ? 'calls' : 'uses_table', literal.text, name)
          else emit('unknown', '', name)
        } else if (!/^(?:Array|Object|Number|String|Date|Error|Map|Set|RegExp|Promise|Glide.*)$/.test(name))
          emit('calls', name, name)
      } else if (ts.isPropertyAccessExpression(ctor) && ts.isIdentifier(ctor.expression)) {
        emit('calls', ctor.expression.text + '.' + ctor.name.text, ctor.expression.text)
      }
    }
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
      const x = unwrap(n.expression)
      if (
        ts.isIdentifier(x) &&
        ['current', 'g_form'].includes(x.text) &&
        ts.isPropertyAccessExpression(n) &&
        ts.isCallExpression(n.parent) &&
        n.parent.expression === n
      ) {
        const method = n.name.text,
          arg = n.parent.arguments[0]
        const read = [
          'getValue',
          'getDisplayValue',
          'getBooleanValue',
          'getReference',
          'getElement',
        ].includes(method)
        const write = ['setValue', 'clearValue', 'setDisplayValue'].includes(method)
        if ((read || write) && arg && ts.isStringLiteral(arg) && /^\w+$/.test(arg.text))
          emit(read ? 'reads' : 'writes', arg.text, x.text)
        else emit('unknown', '', x.text)
      } else if (ts.isIdentifier(x) && x.text === 'current') {
        let outer: ts.Node = n
        while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent
        const parent = outer.parent
        if (
          !ts.isPropertyAccessExpression(n) ||
          ts.isDeleteExpression(parent) ||
          (ts.isCallExpression(parent) && parent.expression === outer) ||
          ts.isShorthandPropertyAssignment(parent)
        )
          emit('unknown')
        else {
          const write = ts.isBinaryExpression(parent) && parent.left === outer && assignment(parent)
          const update =
            ts.isPostfixUnaryExpression(parent) ||
            (ts.isPrefixUnaryExpression(parent) &&
              [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(parent.operator))
          if (!write || parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
            emit('reads', n.name.text, 'current')
          if (write || update) emit('writes', n.name.text, 'current')
        }
      }
    }
    ts.forEachChild(n, (c) => inspect(c, depth + 1))
  }
  inspect(file, 0)
  if (unsafe || bound.has('current')) return { observations: [], error: 'binding' }
  return { observations: observations.filter((o) => !o.receiver || !bound.has(o.receiver)) }
}
parentPort!.on('message', (script: string) => {
  try {
    parentPort!.postMessage(parse(script))
  } catch {
    parentPort!.postMessage({ observations: [], error: 'limit' })
  }
})
