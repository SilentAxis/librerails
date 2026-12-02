# Licensing

LibreRails is **dual-licensed by artifact type**:

| What | License | Why |
|------|---------|-----|
| **Source code** (everything in `packages/`, build config, scripts) | **GNU AGPL-3.0-or-later** (`LICENSE`) | Copyleft that also covers network/hosted use — important for a game served from a container. |
| **Content/assets** (maps, art, icons, sounds, prose in `assets/` and bundled maps) | **CC-BY-SA-4.0** | The standard share-alike license for creative assets; AGPL is a poor fit for non-code works. |

## Code: AGPL-3.0-or-later

The full text is in [`LICENSE`](../LICENSE). Every source file may carry an SPDX
header:

```ts
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors
```

Because LibreRails can be run as a network service, the AGPL's Section 13
(remote network interaction) means anyone who runs a modified LibreRails server
for others must offer those users the corresponding source.

## Content: CC-BY-SA-4.0

Original maps and assets are licensed **CC-BY-SA-4.0**
(https://creativecommons.org/licenses/by-sa/4.0/). Contributors of content agree
to license their contributions under CC-BY-SA-4.0.

The canonical license texts are not duplicated here to avoid drift; link to the
official sources above. A `LICENSES/` directory with full texts can be added for
[REUSE](https://reuse.software/) compliance before the first tagged release.

## Third-party dependencies

Runtime and build dependencies retain their own licenses; see each package's
`node_modules` / `package.json`. We prefer permissive (MIT/BSD/Apache-2.0) or
compatible copyleft dependencies. Avoid adding dependencies incompatible with
AGPL distribution.

## Contributor sign-off

Contributions are accepted under the project licenses above. We use the
[Developer Certificate of Origin](https://developercertificate.org/) — sign commits
with `git commit -s`. See [`CONTRIBUTING.md`](../CONTRIBUTING.md).
