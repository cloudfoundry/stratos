# changelog.d — release-notes fragments

Each PR carries its own release-notes fragment here. When a release is
cut, the fragments are assembled into the annotated release tag body
(`make stamp tag`) and published as the GitHub release notes
(`make publish`).

Fragments are **not** cleared after a prerelease. They accumulate until
the official release, so each prerelease republishes everything the
directory holds — including entries an earlier prerelease already
announced. That repetition is deliberate: a prerelease's notes are meant
to stand on their own, and nobody reading them should have to chain
several intermediate releases together to work out what changed.
`make sweep` empties the directory, and it runs only when the official
release ships. Only this README is permanent.

## Adding a fragment to your PR

```bash
./build/release-notes.sh new          # names it after your branch
./build/release-notes.sh new my-slug  # or pick a slug
```

This creates `NNNN-<slug>.md` (NNNN = highest existing + 1). The number
is only there to keep filenames distinct — it does **not** decide where
your entry appears in the published notes, so if a concurrent PR picks
the same NNNN that's fine and needs no coordination.

Bullets are ordered by when each fragment **landed on develop**, taken
from the commit that added the file. Nothing a contributor can write at
authoring time could express that: you don't know the merge order while
you're still working, two people branching from the same develop pick the
same number, and even a PR number would only record the order PRs were
*opened* — nothing requires them to merge in that order.

Write your entry under the section header(s) it belongs to. One file can
feed multiple sections:

```markdown
[Features]
- Added the frobnicator panel to the application summary page.

[BugFixes]
- Fixed the frobnicator crashing on empty input.
```

Valid sections, in the order they appear in the published notes:

| Section | Use for |
|---------|---------|
| `[Breaking Changes]` | Anything an operator must act on before upgrading |
| `[Features]` | New functionality |
| `[BugFixes]` | Fixes |
| `[Accessibility]` | Accessibility and WCAG changes, fixes and features alike |
| `[Maintainability]` | Keeping the codebase current: retiring an unmaintained or archived dependency, consolidating forked or vendored code, clearing scanner findings |
| `[Chores]` | Routine dependency bumps, CI/build changes, docs |
| `[Security Updates]` | CVE fixes (table of release/version/CVE links) |
| `[Contributors]` | Credit for people outside the maintainers whose code or report the PR carries |

Credit belongs in the PR that lands the work: name the person by GitHub
handle and say what they gave, with the issue or PR number. The section
closes the notes under a thank-you line, and the handle notifies them when
the release is published:

```markdown
[Contributors]
- @rkoster — application labels: display, filter and edit them (#6102).
```

A section appears in the published notes only when at least one fragment
contributes to it. Unknown section headers fail assembly loudly.

**Accessibility** collects every accessibility entry. A header such as
`[BugFixes: Accessibility]` or `[Features: Accessibility]` lands there
too. Name the WCAG success criterion as the subcategory, so the changes
group by criterion:

```markdown
[Accessibility: 1.4.3 Contrast (Minimum)]
- Placeholder text in form fields now meets 4.5:1.
```

**Maintainability** and **Chores** publish together as one **Maintenance**
section, in the order the fragments landed; subcategories with the same
name merge. Every `| Package | From | To |` table in them is merged into
one `Package | Versions` table at the end of the section's bullets, with
each package's moves chained in landing order
(`10.11.0 → 10.12.0 → 10.14.0`). A step that does not start where the last
one ended starts a new run after `;`, which usually means a bump nobody
wrote up. The bullet that introduced a table loses its colon: a bare
"Dependency updates:" is dropped, and any other wording stays as a
sentence.

### Subcategories

A header can name a subcategory after a colon. Bullets that share one are
gathered across fragments under a `###` heading inside the section:

```markdown
[Features: Performance]
- A space's summary page now loads in under a second.
```

Bullets with no subcategory come first in their section, then the listed
subcategories in list order, then any others in the order they landed.

Subcategories are free-form. Pick one from the list below when it fits;
a name that is not on it still works, and assembly prints a note naming
it. If a new name will be used again, add it to the list in the same PR.
The list names the Stratos core areas first and the plugins after them,
so in each section the plugin fixes follow the core ones.

<!-- subcategories -->
- Accessibility
- API Keys
- Applications
- Cloud Foundry
- Endpoints
- Organizations and Spaces
- Performance
- Services
- Users and Roles
- Autoscaler
- Git
- Helm
- Kubernetes
- Metrics
- Vulnerability Scanning
<!-- /subcategories -->

### Lists read as columns, not sentences

When an entry covers several items, lay them out instead of chaining them
into one sentence:

- **Version moves** → a `| Package | From | To |` table (that exact
  header, so assembly merges it into the release's dependency table).
- **Named items with a meaning** (advisories, removed pins, renamed
  files) → a two-column table, such as `Advisory | What it fixes`.
- **A short list of plain items** → a nested list under the bullet.

Keep the explanation as bullets around the table. Pad the columns so they
line up: the notes are also read as plain text in the release tag. Long
links go in reference form (`[GHSA-xxxx]` in the cell, the URL below the
table) so the table stays narrow.

```markdown
[Chores]
- Backend dependency updates:

| Package    | From   | To     |
|------------|--------|--------|
| Helm       | 3.21.4 | 3.22.0 |
| go-sqlite3 | 0.35.4 | 0.35.6 |

- capi now comes from its upstream release instead of a fork.
```

Preview the assembled notes any time:

```bash
./build/release-notes.sh assemble
```

## Dependency updates

Dependabot opens PRs but never runs this tooling, so its bumps are read out
of the commit log instead of being authored per PR — they are identified by
the `chore(deps)` commit prefix pinned in `.github/dependabot.yml`.

```bash
./build/release-notes.sh check   # how many bumps since the last release tag
./build/release-notes.sh deps    # draft NNNN-dependency-updates.md from them
```

`check` is safe to run at any time and answers "has enough piled up to be
worth a build yet?". It also runs automatically during `make stamp tag`,
before the notes are frozen into the tag body, and warns there if bumps
landed that no fragment mentions. A fragment counts as covering every bump
older than it, so `check` also notes each bumped package that no fragment
names (`NOTE: not named in any fragment: eslint`) — confirm the prose
covers it, or add a row. It only ever warns — it never blocks.

`deps` writes a draft: a `Package | From | To` table of the bumps, with
any subject that has no from/to (a group bump, dependency work done by
hand) listed under it. Review it before the release — merge rows, add
context, move a security bump to `[Security Updates]`; the fragment is
what ships. Both commands take an optional starting
ref (`./build/release-notes.sh deps v5.0.0-dev.147`) when the window should
not be the last tag.

Because both read the commit log, they only see bumps that have **landed on
this branch** — a bump still sitting in an open PR is not counted.

A pull request that adds no fragment at all gets a non-blocking warning on
the Files tab. Dependabot's own PRs are exempt from it, since they are
covered by the two commands above.
