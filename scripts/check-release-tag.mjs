import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const raw = (process.argv[2] ?? process.env.GITHUB_REF_NAME ?? '').trim()
const tag = raw.replace(/^v/, '')
if (tag.length === 0) {
  console.error('Usage: node scripts/check-release-tag.mjs vX.Y.Z (or GITHUB_REF_NAME=vX.Y.Z)')
  process.exit(1)
}
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
  console.error(`Refusing non-semver tag: ${raw}`)
  process.exit(1)
}
if (tag !== pkg.version) {
  console.error(`Tag v${tag} does not match package.json version ${pkg.version}`)
  process.exit(1)
}
console.log(`Tag v${tag} matches package.json version ${pkg.version}`)
