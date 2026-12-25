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
  type Alias = { receiver: string; table?: string; scope: ts.Node; end: number }
  type Binding = { alias?: Alias; empty?: ts.VariableDeclaration; invalid?: boolean }
  const scopes = new Map<ts.Node, Map<string, Binding>>()
  const mutations: Array<{ node: ts.Identifier; value?: ts.Expression }> = []
  let shadowed = false
  function scopeOf(n: ts.Node, block: boolean): ts.Node {
    for (let p = n.parent; p; p = p.parent) {
      if (
        ts.isFunctionLike(p) ||
        ts.isSourceFile(p) ||
        (block &&
          (ts.isBlock(p) ||
            ts.isCatchClause(p) ||
            ts.isCaseBlock(p) ||
            ts.isForStatement(p) ||
            ts.isForOfStatement(p) ||
            ts.isForInStatement(p)))
      )
        return p
    }
    return file
  }
  function lookup(n: ts.Node, name: string) {
    for (let p: ts.Node | undefined = n; p; p = p.parent) {
      const found = scopes.get(p)?.get(name)
      if (found) return found
    }
  }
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
  function bind(scope: ts.Node, name: ts.BindingName, entry: Binding = {}) {
    if (!ts.isIdentifier(name)) {
      for (const e of name.elements) if (ts.isBindingElement(e)) bind(scope, e.name)
      return
    }
    if (!scopes.has(scope)) scopes.set(scope, new Map())
    const names = scopes.get(scope)!
    names.set(name.text, names.has(name.text) ? { invalid: true } : entry)
    if (name.text === 'current') shadowed = true
  }
  function aliasFor(expr: ts.Expression, scope: ts.Node, end: number): Alias | undefined {
    const init = unwrap(expr)
    if (ts.isIdentifier(init) && ['current', 'previous'].includes(init.text))
      return { receiver: init.text, scope, end }
    if (
      !ts.isNewExpression(init) ||
      !ts.isIdentifier(init.expression) ||
      !['GlideRecord', 'GlideRecordSecure', 'GlideAggregate'].includes(init.expression.text)
    )
      return
    const table = init.arguments?.[0]
    if (table && ts.isStringLiteral(table) && /^[a-z_]\w*$/.test(table.text))
      return { receiver: init.expression.text, table: table.text, scope, end }
  }
  const assignment = (n: ts.Node) =>
    ts.isBinaryExpression(n) &&
    n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  function collect(n: ts.Node, depth: number) {
    if (depth > 128) throw Error()
    if (ts.isVariableDeclaration(n)) {
      const list = n.parent
      const scope = scopeOf(
        n,
        !ts.isVariableDeclarationList(list) || !!(list.flags & ts.NodeFlags.BlockScoped),
      )
      const statement =
        ts.isVariableDeclarationList(list) && ts.isVariableStatement(list.parent) && list.parent
      const simple =
        statement && ts.isIdentifier(n.name) && !['current', 'previous', 'gs', 'g_form'].includes(n.name.text)
      bind(
        scope,
        n.name,
        simple && statement
          ? n.initializer
            ? { alias: aliasFor(n.initializer, statement.parent, n.end) }
            : { empty: n }
          : {},
      )
    } else if (ts.isParameter(n)) {
      if (!(ts.isIdentifier(n.name) && ['current', 'previous'].includes(n.name.text) && forwarded(n)))
        bind(n.parent, n.name)
    } else if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name)
      bind(scopeOf(n, true), n.name)
    else if ((ts.isFunctionExpression(n) || ts.isClassExpression(n)) && n.name) bind(n, n.name)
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
        mutations.push({
          node: lhs,
          value: n.operatorToken.kind === ts.SyntaxKind.EqualsToken ? n.right : undefined,
        })
      }
      if (ts.isObjectLiteralExpression(lhs) || ts.isArrayLiteralExpression(lhs)) unsafe = true
    }
    if (ts.isForInStatement(n) || ts.isForOfStatement(n)) {
      if (ts.isIdentifier(n.initializer)) mutations.push({ node: n.initializer })
      else if (!ts.isVariableDeclarationList(n.initializer)) unsafe = true
    }
    if (ts.isPostfixUnaryExpression(n) || ts.isPrefixUnaryExpression(n)) {
      const x = unwrap(n.operand)
      if (
        ts.isIdentifier(x) &&
        (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
      )
        mutations.push({ node: x })
    }
    ts.forEachChild(n, (c) => collect(c, depth + 1))
  }
  collect(file, 0)
  for (const { node, value } of mutations) {
    const entry = lookup(node, node.text)
    if (!entry) {
      bind(file, node, { invalid: true })
      continue
    }
    const decl = entry.empty
    const stmt = node.parent.parent
    if (
      decl &&
      value &&
      ts.isExpressionStatement(stmt) &&
      stmt.parent === decl.parent.parent.parent &&
      decl.end <= node.pos &&
      !entry.invalid
    ) {
      entry.alias = aliasFor(value, stmt.parent, stmt.end)
      entry.empty = undefined
    } else entry.invalid = true
  }
  if (unsafe || scopes.get(file)?.has('current')) return { observations: [], error: 'binding' }
  function inspect(n: ts.Node, depth: number) {
    if (observations.length > 2048) throw Error()
    let alias: string | undefined
    let resolved: Alias | undefined
    const emit = (
      relation: Observation['relation'],
      name = '',
      receiver?: string,
      end = n.end,
      purpose?: string,
    ) => {
      if (receiver && !alias && lookup(n, receiver)) return
      const { line, character } = file.getLineAndCharacterOfPosition(n.getStart(file))
      observations.push({
        relation,
        receiver: alias ?? receiver,
        ...(resolved?.table ? { table: resolved.table } : {}),
        ...(purpose ? { purpose } : {}),
        name,
        locator: 'script#L' + (line + 1) + ':' + (character + 1) + '@' + n.getStart(file) + '-' + end,
      })
    }
    // Static calls are candidates only. The pinned projection must resolve a
    // unique, readable include name or API name before an edge can appear.
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const owner = n.expression.expression
      const scoped = ts.isPropertyAccessExpression(owner) && ts.isIdentifier(owner.expression)
      const name = ts.isIdentifier(owner) ? owner.text : scoped ? owner.name.text : ''
      if (
        /^[A-Z]\w*$/.test(name) &&
        !/^(Glide.*|Array|Object|String|Number|Boolean|JSON|Math|Date|RegExp|Promise|Map|Set|Error|Class|Reflect|Symbol|Intl)$/.test(
          name,
        )
      ) {
        if (ts.isIdentifier(owner)) emit('calls', name, name)
        else if (
          ts.isPropertyAccessExpression(owner) &&
          ts.isIdentifier(owner.expression) &&
          !['current', 'previous', 'gs', 'g_form'].includes(owner.expression.text)
        )
          emit('calls', owner.expression.text + '.' + name, owner.expression.text)
      }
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
      const entry = lookup(n, key)
      const a = entry?.alias
      if (a && entry?.invalid) {
        emit('unknown')
        return
      }
      if (
        a &&
        n.pos >= a.end &&
        inside(n, a.scope) &&
        !lookup(n, a.receiver) &&
        !lookup(a.scope, a.receiver)
      ) {
        resolved = a
        alias = key
      }
      const receiver = alias ? a!.receiver : key
      const record = !!alias && !!a?.table
      const methodName = ts.isPropertyAccessExpression(n) ? n.name.text : ''
      if (
        key === 'gs' &&
        ['eventQueue', 'eventQueueScheduled', 'include'].includes(methodName) &&
        ts.isCallExpression(n.parent) &&
        n.parent.expression === n
      ) {
        const event = n.parent.arguments[0]
        if (event && ts.isStringLiteral(event) && /^[\w.-]{1,150}$/.test(event.text))
          emit(methodName === 'include' ? 'calls' : 'emits', event.text, 'gs', n.parent.end)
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
        } else if (
          [
            'update',
            'insert',
            'deleteRecord',
            'setAbortAction',
            'updateMultiple',
            'deleteMultiple',
            'setWorkflow',
            'autoSysFields',
          ].includes(method)
        ) {
          const flag = arg && [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(arg.kind)
          emit('effect', method + (flag ? '(' + arg.getText(file) + ')' : ''), key, n.parent.end)
        } else if (record && method === 'addActiveQuery') emit('reads', 'active', key, n.parent.end, method)
        else if (record && method === 'get' && n.parent.arguments.length === 1)
          emit('reads', 'sys_id', key, n.parent.end, method)
        else if (
          [
            'isNewRecord',
            'operation',
            'getUniqueValue',
            'getTableName',
            'getRowCount',
            'setLimit',
            'addInfoMessage',
            'addErrorMessage',
          ].includes(method) ||
          (method === 'getDisplayValue' && !arg)
        ) {
          // No literal field argument.
        } else if (record && ['query', 'next', 'hasNext', 'initialize'].includes(method)) {
        } else if (
          (read ||
            write ||
            (record &&
              ['get', 'orderBy', 'orderByDesc', 'addQuery', 'addNullQuery', 'addNotNullQuery'].includes(
                method,
              )) ||
            [
              'showFieldMsg',
              'hideFieldMsg',
              'setReadOnly',
              'setVisible',
              'setMandatory',
              'setDisplay',
            ].includes(method)) &&
          arg &&
          ts.isStringLiteral(arg) &&
          /^[a-zA-Z_]\w*(?:\.\w+)*$/.test(arg.text)
        )
          emit(
            write && !arg.text.includes('.') ? 'writes' : 'reads',
            arg.text.split('.')[0],
            x.text,
            n.parent.end,
            method,
          )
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
  if (observations.length > 2048) throw Error()
  return { observations, ...(shadowed ? { error: 'binding' as const } : {}) }
}
parentPort!.on('message', (script: string) => {
  try {
    parentPort!.postMessage(parse(script))
  } catch {
    parentPort!.postMessage({ observations: [], error: 'limit' })
  }
})
