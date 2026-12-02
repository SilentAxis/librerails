# Contributing to LibreRails

Thanks for helping build a free, modern crayon-rails game!

## The one rule that matters most

**Never commit third-party game content.** No maps, artwork, rulebook text, data
files, or trademarked names from any commercial product. LibreRails is a
clean-room project — see [`docs/IP-POLICY.md`](docs/IP-POLICY.md). Content you add
must be **original** (or already freely licensed) and is contributed under
CC-BY-SA-4.0. If you're unsure whether something is safe, open an issue tagged
`ip-review` first.

## Licensing of contributions

- **Code** → AGPL-3.0-or-later. **Content** → CC-BY-SA-4.0.
- We use the [Developer Certificate of Origin](https://developercertificate.org/).
  Sign off every commit: `git commit -s`.
- Add an SPDX header to new source files:
  `// SPDX-License-Identifier: AGPL-3.0-or-later`

## Development

```bash
npm install
npm run build     # tsc project references
npm test          # vitest
npm run lint      # eslint (once configured)
```

- Node ≥ 20.
- Keep all game logic in `@librerails/core`. The server and client must not
  reimplement rules.
- The engine stays **pure and deterministic**: no direct I/O, no `Date.now()`,
  no unseeded randomness.

## Pull requests

- One milestone-sized concern per PR; include tests for engine changes.
- Describe the change and link the roadmap item.
- CI must pass (build + tests + lint).

## Commit style

- Imperative mood (`add build-cost validation`), present tense.
- Reference issues where relevant.
