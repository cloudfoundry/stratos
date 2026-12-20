import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '../..')

// Run `make publish` with a stand-in for gh that only writes down its
// arguments, and a release folder of its own.
function publish(...args) {
  const dir = mkdtempSync(join(tmpdir(), 'makefile-preview-'))
  const bin = join(dir, 'bin')
  const log = join(dir, 'gh.log')
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$*" >> '${log}'\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  for (const name of ['a.tar.gz', 'a.zip', 'SHA256SUMS']) writeFileSync(join(dir, name), '')
  // The gate runs this from make, whose own flags must not reach the test.
  const { MAKEFLAGS, MFLAGS, MAKELEVEL, DRYRUN, ...env } = process.env
  const run = spawnSync('make', [...args, 'publish', `_RELEASE_DIR=${dir}`], {
    cwd: root,
    env: { ...env, PATH: `${bin}:${env.PATH}`, GH_TOKEN: 'none' },
    encoding: 'utf8',
  })
  return { out: run.stdout, err: run.stderr, status: run.status, calls: existsSync(log) ? readFileSync(log, 'utf8') : '' }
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
  assert.match(calls, /^release create v0\.0\.0-next\.1 /m)
})
