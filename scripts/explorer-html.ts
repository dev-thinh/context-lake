import { mkdir, readFile, writeFile } from 'node:fs/promises'

export async function explorerHtml() {
  const [html, css, graph, app] = await Promise.all(
    ['index.html', 'style.css', 'graph.js', 'app.js'].map((file) =>
      readFile(new URL('../explorer/' + file, import.meta.url), 'utf8'),
    ),
  )
  return html
    .replace('<link rel="stylesheet" href="style.css" />', () => '<style>' + css + '</style>')
    .replace('<script src="graph.js"></script>', () => '<script>' + graph + '</script>')
    .replace('<script src="app.js"></script>', () => '<script>' + app + '</script>')
}

if (import.meta.main) {
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/Graph-Explorer.html', await explorerHtml())
}
