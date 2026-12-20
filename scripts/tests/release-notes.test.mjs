import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const script = join(import.meta.dirname, '../../build/release-notes.sh')

// The suggested subcategories, as changelog.d/README.md carries them.
const readme = '# changelog.d\n\n<!-- subcategories -->\n- Performance\n- Services\n<!-- /subcategories -->\n'

// Assemble the given fragments ({ name: body }) from a scratch directory.
// Outside a repo every fragment sorts by filename, so names set the order.
function assemble(fragments) {
  const dir = mkdtempSync(join(tmpdir(), 'release-notes-'))
  writeFileSync(join(dir, 'README.md'), readme)
  for (const [name, body] of Object.entries(fragments)) writeFileSync(join(dir, name), body)
  const run = spawnSync('bash', [script, 'assemble'], { env: { ...process.env, FRAG_DIR: dir, ROOT_DIR: dir }, encoding: 'utf8' })
  return { out: run.stdout, err: run.stderr, status: run.status }
}

test('plain sections assemble as before', () => {
  const { out, status } = assemble({
    '0001-a.md': '[Features]\n- One.\n',
    '0002-b.md': '[BugFixes]\n- Two.\n\n[Features]\n- Three.\n',
  })
  assert.equal(status, 0)
  assert.equal(out, '## Features\n\n- One.\n- Three.\n\n## Bug Fixes\n\n- Two.\n')
})

test('subcategories group across fragments, after the plain bullets, in list order', () => {
  const { out, err, status } = assemble({
    '0001-a.md': '[Features: Services]\n- S1.\n',
    '0002-b.md': '[Features]\n- Plain.\n\n[Features: Performance]\n- P1.\n',
    '0003-c.md': '[Features:Services]\n- S2.\n',
  })
  assert.equal(status, 0)
  assert.equal(err, '')
  assert.equal(out, '## Features\n\n- Plain.\n\n### Performance\n\n- P1.\n\n### Services\n\n- S1.\n- S2.\n')
})

test('a subcategory not on the list still assembles, after the listed ones, with a note', () => {
  const { out, err, status } = assemble({
    '0001-a.md': '[BugFixes: Organizations]\n- O1.\n',
    '0002-b.md': '[BugFixes: Performance]\n- P1.\n',
  })
  assert.equal(status, 0)
  assert.equal(out, '## Bug Fixes\n\n### Performance\n\n- P1.\n\n### Organizations\n\n- O1.\n')
  assert.match(err, /new subcategory \[BugFixes: Organizations\]/)
  assert.match(err, /changelog\.d\/README\.md/)
})

test('the section before the colon must still be a known one', () => {
  const { status, err } = assemble({ '0001-a.md': '[Feature: Performance]\n- X.\n' })
  assert.notEqual(status, 0)
  assert.match(err, /unknown section \[Feature\]/)
})

test('accessibility is its own section, after the bug fixes', () => {
  const { out, status } = assemble({
    '0001-a.md': '[Accessibility]\n- A1.\n',
    '0002-b.md': '[BugFixes]\n- B1.\n\n[Features]\n- F1.\n',
  })
  assert.equal(status, 0)
  assert.equal(out, '## Features\n\n- F1.\n\n## Bug Fixes\n\n- B1.\n\n## Accessibility\n\n- A1.\n')
})

test('an Accessibility subcategory in any section lands in the Accessibility section', () => {
  const { out, status } = assemble({
    '0001-a.md': '[BugFixes: Accessibility]\n- A1.\n',
    '0002-b.md': '[Features: Accessibility]\n- A2.\n\n[BugFixes]\n- B1.\n',
  })
  assert.equal(status, 0)
  assert.equal(out, '## Bug Fixes\n\n- B1.\n\n## Accessibility\n\n- A1.\n- A2.\n')
})

test('WCAG criteria group as subcategories of the Accessibility section', () => {
  const { out, status } = assemble({
    '0001-a.md': '[Accessibility: 1.4.3 Contrast (Minimum)]\n- C1.\n',
    '0002-b.md': '[Accessibility]\n- Plain.\n\n[Accessibility: 1.4.3 Contrast (Minimum)]\n- C2.\n',
  })
  assert.equal(status, 0)
  assert.equal(out, '## Accessibility\n\n- Plain.\n\n### 1.4.3 Contrast (Minimum)\n\n- C1.\n- C2.\n')
})

test('Maintainability and Chores assemble as one Maintenance section', () => {
  const { out, status } = assemble({
    '0001-a.md': '[Maintainability]\n- M1.\n\n[Chores: Services]\n- S1.\n',
    '0002-b.md': '[Chores]\n- C1.\n\n[Maintainability: Services]\n- S2.\n',
  })
  assert.equal(status, 0)
  assert.equal(out, '## Maintenance\n\n- M1.\n- C1.\n\n### Services\n\n- S1.\n- S2.\n')
})

test('dependency tables merge into one table of version chains', () => {
  const { out, status } = assemble({
    '0001-a.md': '[Chores]\n- Dependency updates:\n\n| Package | From | To |\n|---|---|---|\n| eslint | 1.0 | 1.1 |\n| go | 5 | 6 |\n',
    '0002-b.md': '[Chores]\n- A chore.\n- Backend updates, from moving to the CLI\n  branch:\n\n| Package | From | To |\n|---|---|---|\n| eslint | 1.1 | 1.2 |\n| jwt | (new) | 5.3.1 |\n',
    '0003-c.md': '[Maintainability]\n| Package | From | To |\n|---|---|---|\n| eslint | 2.0 | 2.1 |\n',
  })
  assert.equal(status, 0)
  assert.equal(out, [
    '## Maintenance',
    '',
    '- A chore.',
    '- Backend updates, from moving to the CLI branch.',
    '- Dependency updates:',
    '',
    '| Package | Versions                   |',
    '|---------|----------------------------|',
    '| eslint  | 1.0 → 1.1 → 1.2; 2.0 → 2.1 |',
    '| go      | 5 → 6                      |',
    '| jwt     | (new) → 5.3.1              |',
    '',
  ].join('\n'))
})

test('tables outside the maintenance section are left as written', () => {
  const body = '[Security Updates]\n| Package | From | To |\n|---|---|---|\n| x | 1 | 2 |\n'
  const { out, status } = assemble({ '0001-a.md': body })
  assert.equal(status, 0)
  assert.equal(out, '## Security Updates\n\n| Package | From | To |\n|---|---|---|\n| x | 1 | 2 |\n')
})

test('a list that held a dependency table stays one list', () => {
  const { out, status } = assemble({
    '0001-a.md': '[Chores]\n- Before.\n- Dependency updates:\n\n| Package | From | To |\n|---|---|---|\n| x | 1 | 2 |\n\n- After.\n',
  })
  assert.equal(status, 0)
  assert.equal(out, '## Maintenance\n\n- Before.\n- After.\n- Dependency updates:\n\n| Package | Versions |\n|---------|----------|\n| x       | 1 → 2    |\n')
})

// A GitHub release body draws every newline as a line break, so a bullet
// wrapped by hand shows as a narrow column, and one wrapped inside a code
// span shows as one long line. Each bullet is published on one line and
// the page wraps it.
test('a wrapped bullet is published on one line', () => {
  const { out, status } = assemble({
    '0001-a.md': '[Features]\n- One two\n  three `code\n  span` four.\n- Next.\n',
  })
  assert.equal(status, 0)
  assert.equal(out, '## Features\n\n- One two three `code span` four.\n- Next.\n')
})

test('nested items stay separate, each on one line', () => {
  const { out, status } = assemble({
    '0001-a.md': '[Features]\n- Parent\n  text:\n  - child one\n    wrapped\n  - child two\n',
  })
  assert.equal(status, 0)
  assert.equal(out, '## Features\n\n- Parent text:\n  - child one wrapped\n  - child two\n')
})

test('code blocks, tables and paragraph breaks inside a bullet are kept', () => {
  const body = '[Features]\n- Run:\n\n  ```bash\n  make one\n    two\n  ```\n\n  | A | B |\n  |---|---|\n  | 1 | 2 |\n\n  Second\n  paragraph.\n'
  const { out, status } = assemble({ '0001-a.md': body })
  assert.equal(status, 0)
  assert.equal(out, '## Features\n\n- Run:\n\n  ```bash\n  make one\n    two\n  ```\n\n  | A | B |\n  |---|---|\n  | 1 | 2 |\n\n  Second paragraph.\n')
})

test('contributors close the notes, after Security Updates, with a thank-you line', () => {
  const { out, status } = assemble({
    '0001-a.md': '[Contributors]\n- @someone — the frobnicator (#1).\n\n[Features]\n- F1.\n',
    '0002-b.md': '[Security Updates]\n- S1.\n\n[Contributors]\n- @other — a report (#2).\n',
  })
  assert.equal(status, 0)
  assert.equal(out, [
    '## Features', '', '- F1.', '',
    '## Security Updates', '', '- S1.', '',
    '## Contributors', '',
    'Thanks to everyone whose code and reports shaped this release:', '',
    '- @someone — the frobnicator (#1).',
    '- @other — a report (#2).',
    '',
  ].join('\n'))
})

// A fragment that does not assemble stops the release tag. ROOT_DIR is outside
// a repo: looking up when each fragment landed takes seconds, and only sets
// their order.
test('the fragments of this checkout assemble', () => {
  const env = { ...process.env, ROOT_DIR: tmpdir(), FRAG_DIR: join(import.meta.dirname, '../../changelog.d') }
  const run = spawnSync('bash', [script, 'assemble'], { env, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
})
