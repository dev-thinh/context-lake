import ts from 'typescript'
import { parentPort } from 'node:worker_threads'
import { encoded } from './encoded.ts'
import type { Analysis, Observation } from './ast.ts'

// Parse only. No module resolution, eval, transpilation or execution of source text.
function parse(text: string): Analysis {
  const file = ts.createSourceFile('rule.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  if ((file as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length)
    return { observations: [], error: 'syntax' }
  const observations: Observation[] = []
  const bound = new Set<string>()
  const aliases = new Map<string, { receiver: string; table?: string; scope: ts.Node; end: number }>()
  const rejected = new Set<string>()
  const inside = (n: ts.Node, scope: ts.Node) => {
    for (let p: ts.Node | undefined = n; p; p = p.parent) if (p === scope) return true
    return false
  }
  let unsafe = false
  const unwrap = (n: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(n) ? unwrap(n.expression) : n
  // The standard ServiceNow wrapper forwards the platform's current unchanged.
  function forwarded(p: ts.ParameterDeclaration) {
    const fn = p.parent
    const index = p.name.getText(file) === 'previous' ? 1 : 0
    if (!ts.isFunctionExpression(fn) || fn.parameters[index] !== p || p.initializer || p.dotDotDotToken)
      return false
    let outer: ts.Node = fn
    while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent
    const call = outer.parent
    return (
      ts.isCallExpression(call) &&
      call.expression === outer &&
      call.arguments[index]?.getText(file) === p.name.getText(file)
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
      if (
        !(
          ts.isParameter(n) &&
          ts.isIdentifier(n.name) &&
          ['current', 'previous'].includes(n.name.text) &&
          forwarded(n)
        )
      ) {
        if (
          ts.isVariableDeclaration(n) &&
          ts.isIdentifier(n.name) &&
          n.initializer &&
          ts.isVariableDeclarationList(n.parent) &&
          ts.isVariableStatement(n.parent.parent)
        ) {
          const key = n.name.text,
            init = unwrap(n.initializer)
          const scope = n.parent.parent.parent
          const table =
            ts.isNewExpression(init) &&
            ts.isIdentifier(init.expression) &&
            ['GlideRecord', 'GlideRecordSecure', 'GlideAggregate'].includes(init.expression.text)
              ? init.arguments?.[0]
              : undefined
          if (aliases.has(key)) rejected.add(key)
          if (!bound.has(key) && !['current', 'previous', 'gs', 'g_form'].includes(key)) {
            if (
              table &&
              ts.isNewExpression(init) &&
              ts.isStringLiteral(table) &&
              /^[a-z_]\w*$/.test(table.text)
            )
              aliases.set(key, {
                receiver: init.expression.getText(file),
                table: table.text,
                scope,
                end: n.end,
              })
            else if (ts.isIdentifier(init) && ['current', 'previous'].includes(init.text))
              aliases.set(key, { receiver: init.text, scope, end: n.end })
          }
        }
        if (ts.isIdentifier(n.name) && bound.has(n.name.text)) rejected.add(n.name.text)
        binding(n.name)
      }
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
      if (ts.isIdentifier(lhs)) {
        bound.add(lhs.text)
        rejected.add(lhs.text)
      }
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
    let alias: string | undefined
    const emit = (
      relation: Observation['relation'],
      name = '',
      receiver?: string,
      end = n.end,
      purpose?: string,
    ) => {
      const { line, character } = file.getLineAndCharacterOfPosition(n.getStart(file))
      observations.push({
        relation,
        receiver: alias ?? receiver,
        ...(alias && aliases.get(alias)?.table ? { table: aliases.get(alias)!.table } : {}),
        ...(purpose ? { purpose } : {}),
        name,
        locator: 'script#L' + (line + 1) + ':' + (character + 1) + '@' + n.getStart(file) + '-' + end,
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
      const key = ts.isIdentifier(x) ? x.text : ''
      const a = aliases.get(key)
      if (a && n.pos >= a.end && inside(n, a.scope)) alias = key
      const receiver = alias ? a!.receiver : key
      const record = !!alias && !!a?.table
      const methodName = ts.isPropertyAccessExpression(n) ? n.name.text : ''
      if (
        key === 'gs' &&
        methodName === 'eventQueue' &&
        ts.isCallExpression(n.parent) &&
        n.parent.expression === n
      ) {
        const event = n.parent.arguments[0]
        if (event && ts.isStringLiteral(event) && /^[\w.-]{1,150}$/.test(event.text))
          emit('emits', event.text, 'gs', n.parent.end)
        else emit('unknown', '', 'gs')
      } else if (
        ts.isIdentifier(x) &&
        (record || ['current', 'previous', 'g_form'].includes(receiver)) &&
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
        if (record && method === 'addEncodedQuery' && arg && ts.isStringLiteral(arg)) {
          const q = encoded(arg.text)
          for (const c of q.clauses) emit('reads', c.field.split('.')[0], key, n.parent.end, 'filter')
          if (q.incomplete) emit('unknown', '', key)
        } else if (['update', 'insert', 'deleteRecord', 'setAbortAction'].includes(method))
          emit('effect', method, key, n.parent.end)
        else if (record && ['query', 'next', 'hasNext', 'initialize'].includes(method)) {
        } else if (
          (read ||
            write ||
            (record && ['addQuery', 'addNullQuery', 'addNotNullQuery'].includes(method)) ||
            ['setReadOnly', 'setVisible', 'setMandatory', 'setDisplay'].includes(method)) &&
          arg &&
          ts.isStringLiteral(arg) &&
          /^[a-zA-Z_]\w*$/.test(arg.text)
        )
          emit(write ? 'writes' : 'reads', arg.text, x.text, n.parent.end, method)
        else emit('unknown', '', x.text)
      } else if (ts.isIdentifier(x) && (record || ['current', 'previous'].includes(receiver))) {
        const field = ts.isPropertyAccessExpression(n)
          ? n.name.text
          : ts.isStringLiteral(n.argumentExpression)
            ? n.argumentExpression.text
            : ''
        let outer: ts.Node = n
        while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent
        const parent = outer.parent
        if (
          !/^[a-zA-Z_]\w*$/.test(field) ||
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
          const check =
            ts.isPropertyAccessExpression(parent) &&
            ['changes', 'changesFrom', 'changesTo', 'nil'].includes(parent.name.text)
              ? parent.name.text
              : undefined
          if (!write || parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
            emit('reads', field, receiver, n.end, receiver === 'previous' ? 'previous' : check)
          if ((write || update) && receiver !== 'previous')
            emit('writes', field, receiver, n.end, update ? 'increment' : undefined)
        }
      }
    }
    ts.forEachChild(n, (c) => inspect(c, depth + 1))
  }
  inspect(file, 0)
  if (unsafe || bound.has('current')) return { observations: [], error: 'binding' }
  return {
    observations: observations.filter((o) => {
      if (!o.receiver) return true
      const a = aliases.get(o.receiver)
      if (a) return !rejected.has(o.receiver) && !bound.has(a.receiver)
      return !bound.has(o.receiver)
    }),
  }
}
parentPort!.on('message', (script: string) => {
  try {
    parentPort!.postMessage(parse(script))
  } catch {
    parentPort!.postMessage({ observations: [], error: 'limit' })
  }
})
