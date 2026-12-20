import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '../..')

// Run make in a folder of its own. Stand-ins for gh and cf only write down
// their arguments; cf also answers as if it were logged in.
function make(dir, ...args) {
  const bin = join(dir, 'bin')
  const log = join(dir, 'calls.log')
  mkdirSync(bin)
  for (const name of ['gh', 'cf']) {
    const answer = name === 'cf' ? 'echo "org: example"\n' : ''
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${answer}`)
    chmodSync(join(bin, name), 0o755)
  }
  // The gate runs this from make, whose own flags must not reach the test.
  const { MAKEFLAGS, MFLAGS, MAKELEVEL, DRYRUN, ...env } = process.env
  const run = spawnSync('make', ['-f', join(root, 'Makefile'), '-I', root, ...args], {
    cwd: dir,
    env: { ...env, PATH: `${bin}:${env.PATH}`, GH_TOKEN: 'none' },
    encoding: 'utf8',
  })
  return { out: run.stdout, err: run.stderr, status: run.status, calls: existsSync(log) ? readFileSync(log, 'utf8') : '' }
}

const scratch = () => mkdtempSync(join(tmpdir(), 'makefile-preview-'))

function publish(...args) {
  const dir = scratch()
  const release = join(dir, 'dist/release')
  mkdirSync(release, { recursive: true })
  for (const name of ['a.tar.gz', 'a.zip', 'SHA256SUMS']) writeFileSync(join(release, name), '')
  return make(dir, ...args, 'publish')
}

function deployToCf(...args) {
  const dir = scratch()
  mkdirSync(join(dir, 'website/build'), { recursive: true })
  return make(dir, 'deploy', 'website', 'cf', ...args)
}

for (const flag of ['-n', '--dry-run', 'DRYRUN=yes']) {
  test(`publish ${flag} prints the release and does not create it`, () => {
    const { out, err, status, calls } = publish(flag, 'TAG=v0.0.0-rc.1')
    assert.equal(status, 0, err)
    assert.match(out, /^DRYRUN: gh release create v0\.0\.0-rc\.1 /m)
    assert.doesNotMatch(calls, /release create/)
  })
}

// Old versions of make put the variables where the flags are, so the n in
// a value must not count as -n.
test('publish creates the release when only a value has an n in it', () => {
  const { err, status, calls } = publish('TAG=v0.0.0-next.1')
  assert.equal(status, 0, err)
  assert.match(calls, /^gh release create v0\.0\.0-next\.1 /m)
})

test('deploy website cf DRYRUN=yes prints the push and does not run it', () => {
  const { out, err, status, calls } = deployToCf('DRYRUN=yes')
  assert.equal(status, 0, err)
  assert.match(out, /^DRYRUN: cf push -f website\/manifest\.yml$/m)
  assert.doesNotMatch(calls, /cf push/)
})

test('deploy website cf pushes the website', () => {
  const { err, status, calls } = deployToCf()
  assert.equal(status, 0, err)
  assert.match(calls, /^cf push -f website\/manifest\.yml$/m)
})

test('deploy website pages DRYRUN=yes prints the push and does not run it', () => {
  // The remote does not exist, so a push that does run fails.
  const dir = scratch()
  spawnSync('git', ['init', '-q', dir])
  spawnSync('git', ['-C', dir, 'remote', 'add', 'fork', join(dir, 'missing')])
  const { out, err, status } = make(dir, 'deploy', 'website', 'pages', 'PAGES_REMOTE=fork', 'DRYRUN=yes')
  assert.equal(status, 0, err)
  assert.match(out, /^DRYRUN: git push --force fork HEAD:refs\/heads\/pages-preview$/m)
  assert.doesNotMatch(out, /now builds/)
})
