import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExtensionGenerator } from '../../build/extension-generator.mjs'

const saved = { ...process.env }
let root

const addPackage = (dir) => {
  const at = join(root, 'src/frontend/packages', dir)
  mkdirSync(at, { recursive: true })
  const Name = dir[0].toUpperCase() + dir.slice(1)
  writeFileSync(join(at, 'package.json'), JSON.stringify({
    name: `@stratosui/${dir}`, stratos: { module: `${Name}Module`, routingModule: `${Name}RoutingModule` },
  }))
}
const generate = () => {
  const out = join(root, 'out.ts')
  assert.ok(new ExtensionGenerator(root, out).run())
  return readFileSync(out, 'utf8')
}
const imported = (text) => [...text.matchAll(/from '@stratosui\/([^']+)'/g)].map((m) => m[1])

beforeEach(() => {
  delete process.env.STRATOS_YAML
  delete process.env.STRATOS_BUILD_REMOVE
  root = mkdtempSync(join(tmpdir(), 'extension-generator-'))
  for (const dir of ['zebra', 'kiwi', 'apple', 'mango', 'banana']) addPackage(dir)
})
afterEach(() => {
  rmSync(root, { recursive: true })
  process.env = { ...saved }
})

test('every package is imported, in the order of their names', () => {
  assert.deepEqual(imported(generate()), ['apple', 'banana', 'kiwi', 'mango', 'zebra'])
})

test('STRATOS_BUILD_REMOVE leaves packages out of both modules', () => {
  process.env.STRATOS_BUILD_REMOVE = '@stratosui/kiwi, @stratosui/zebra'
  const text = generate()
  assert.deepEqual(imported(text), ['apple', 'banana', 'mango'])
  assert.doesNotMatch(text, /Kiwi|Zebra/)
})

test('packages.exclude in stratos.yaml leaves a package out', () => {
  writeFileSync(join(root, 'stratos.yaml'), "packages:\n  exclude:\n    - '@stratosui/mango'\n")
  assert.deepEqual(imported(generate()), ['apple', 'banana', 'kiwi', 'zebra'])
})

// The app loaded a second, hand-kept list, so leaving a package out did nothing.
test('the app loads the generated list', () => {
  const core = join(import.meta.dirname, '../../src/frontend/packages/core/src')
  for (const file of ['app.module.ts', 'app.routing.ts']) {
    const from = [...readFileSync(join(core, file), 'utf8').matchAll(/from ['"](.*custom-import\.module)['"]/g)].map((m) => m[1])
    assert.deepEqual(from, ['./_custom-import.module'], file)
  }
})
