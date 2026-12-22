#!/usr/bin/env node
// Local release driver: validate CHANGELOG, bump package.json, test/build,
// commit, tag v<version>, push main + tag (GitHub Actions then creates the
// GitHub Release from CHANGELOG), and publish to npm.
//
// Usage: node scripts/release.mjs <version> [--skip-tests] [--skip-publish] [--dry-run]
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const version = (args.find(arg => !arg.startsWith('--')) ?? '').replace(/^v/, '')
const skipTests = args.includes('--skip-tests')
const skipPublish = args.includes('--skip-publish')
const dryRun = args.includes('--dry-run')
const root = fileURLToPath(new URL('..', import.meta.url))

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`Usage: node scripts/release.mjs <semver> [--skip-tests] [--skip-publish] [--dry-run]\nGot: ${version || '(empty)'}`)
  process.exit(1)
}

const changelog = readFileSync(`${root}CHANGELOG.md`, 'utf8').replace(/\r\n/g, '\n')
if (!changelog.split('\n').some(line => /^## \[/.test(line) && line.includes(`[${version}]`))) {
  console.error(`CHANGELOG.md has no '## [${version}]' section; write release notes first.`)
  process.exit(1)
}

const pkgPath = `${root}package.json`
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
const previousVersion = pkg.version

function git(gitArgs, options = {}) {
  const result = spawnSync('git', gitArgs, { cwd: root, stdio: options.capture ? 'pipe' : 'inherit', encoding: 'utf8' })
  if (result.status !== 0) {
    if (options.allowFailure === true) return undefined
    throw new Error(`git ${gitArgs.join(' ')} failed (${result.status})`)
  }
  return options.capture ? (result.stdout ?? '').trim() : undefined
}

function run(command, commandArgs) {
  console.log(`\n> ${command} ${commandArgs.join(' ')}`)
  if (dryRun) return
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' })
  if (result.status !== 0) throw new Error(`${command} ${commandArgs.join(' ')} failed (${result.status})`)
}

const dirty = git(['status', '--porcelain'], { capture: true })
if (dirty !== '') {
  console.error('Working tree is dirty. Commit or stash changes before releasing.\n' + dirty)
  process.exit(1)
}

if (pkg.version !== version) {
  console.log(`Bumping package.json version ${previousVersion} → ${version}`)
  if (!dryRun) {
    writeFileSync(pkgPath, `${JSON.stringify({ ...pkg, version }, null, 2)}\n`, 'utf8')
    git(['add', 'package.json'])
    git(['commit', '-m', `chore: release v${version}`])
  }
}

if (!skipTests) {
  run('pnpm', ['typecheck'])
  run('pnpm', ['test'])
  run('pnpm', ['build'])
}

const tag = `v${version}`
const existingTag = git(['tag', '--list', tag], { capture: true })
if (existingTag === '') {
  run('git', ['tag', '-a', tag, '-m', `v${version}`])
} else {
  console.log(`Tag ${tag} already exists; reusing it.`)
}

run('git', ['push', 'origin', 'HEAD'])
run('git', ['push', 'origin', tag])

if (!skipPublish) {
  run('npm', ['publish', '--registry=https://registry.npmjs.org'])
} else {
  console.log('Skipping npm publish (--skip-publish).')
}

if (existsSync(`${root}.github/workflows/release.yml`)) {
  console.log(`\nPushed ${tag}. GitHub Actions (Release workflow) will create the GitHub Release from CHANGELOG.md.`)
}
console.log(`Release v${version} done (previous ${previousVersion}).`)
