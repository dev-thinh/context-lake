import ts from 'typescript'

// Locate boundaries only. No source evaluation, file resolution or imports.
export function scriptRanges(text: string) {
  if (Buffer.byteLength(text) > 256 * 1024) return
  try {
    const file = ts.createSourceFile('rule.js', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
    if ((file as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length) return
    const breaks = new Set<number>([0, text.length])
    const statements: number[] = []
    function visit(node: ts.Node) {
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
        // Attach the class prefix/suffix to its first/last member.
        for (const member of node.members.slice(1)) breaks.add(member.getFullStart())
      }
      if (ts.isStatement(node)) {
        if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
          breaks.add(node.getFullStart())
          breaks.add(node.end)
        }
        statements.push(node.end)
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
    statements.sort((a, b) => a - b)
    const edges = Array.from(breaks).sort((a, b) => a - b)
    return edges.slice(1).map((end, i) => ({ start: edges[i], end, statements }))
  } catch {
    // The graph parser reports incomplete syntax coverage separately.
    return
  }
}
