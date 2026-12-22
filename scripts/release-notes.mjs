import { readFileSync } from 'node:fs'

const raw = (process.argv[2] ?? '').trim().replace(/^v/, '')
if (raw.length === 0) {
  console.error('Usage: node scripts/release-notes.mjs <version>')
  process.exit(1)
}

const lines = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n').split('\n')
const start = lines.findIndex(line => /^## \[/.test(line) && line.includes(`[${raw}]`))
if (start < 0) {
  console.error(`No CHANGELOG.md section found for version ${raw}`)
  process.exit(1)
}
let end = lines.findIndex((line, index) => index > start && /^## \[/.test(line))
if (end < 0) end = lines.length
let section = lines.slice(start, end).join('\n').trim()
// Drop the "## [version] - date" heading line: the GitHub release title covers it.
section = section.replace(/^## \[[^\]]+\][^\n]*\n+/, '')
// Link to the comparison with the previous CHANGELOG section when available.
const previousHeading = lines.slice(0, start).reverse().find(line => /^## \[/.test(line))
const previous = previousHeading === undefined ? undefined : /\[([^\]]+)\]/.exec(previousHeading)?.[1]
if (raw !== '0.1.0' && previous !== undefined) {
  section += `\n\n---\n\n完整变更对比：https://github.com/lanbohello163/dsh-agent-delegation/compare/v${previous}...v${raw}`
} else if (raw === '0.1.0') {
  section += `\n\n---\n\n首个版本。`
}
process.stdout.write(`${section}\n`)
