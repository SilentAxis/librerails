# Intellectual-Property Policy

LibreRails is a clean-room, independent implementation. This document states what
we do and do not include, and why, so the project stays clear of infringement.

> This is the project's operating policy, not legal advice. Before large-scale
> distribution or any commercial use, have an IP lawyer review the specifics.

## The guiding model

We follow the same model that ScummVM, OpenMW, OpenTTD, and OpenRCT2 have used for
decades:

> **Ship a free engine with original content. Let users supply their own copies of
> any third-party content they already own. Never redistribute that content.**

## What is safe, and what we rely on

### Rules and mechanics — SAFE to reimplement
Game rules, systems, and "methods of play" are **not protected by copyright**
(see US Copyright Office Circular 33). We may freely reimplement the mechanics of
the crayon-rail genre: drawing track between mileposts, paying build costs by
terrain, hauling commodities, fulfilling demand cards, and connection/wealth win
conditions.

### Original expression — we write our own
- Our **own rulebook wording** (never copied text).
- Our **own art, icons, fonts, sounds, and UI**.
- Our **own maps** (see below).

### Facts — not protected
Real-world geography (coastlines, rivers, the *existence* and location of real
cities) are facts and are not copyrightable. Original maps of real regions are
fine, provided the *creative selection and arrangement* (which cities, which
commodities, the demand economy, the art) is our own, not copied from a specific
published map product.

## What we DO NOT do

- ❌ We do **not** ship, bundle, or redistribute any third-party game's **maps**,
  **artwork**, **rulebook text**, or **data files**.
- ❌ We do **not** use trademarked names or imply affiliation. Avoided terms
  include (non-exhaustive): *Empire Builder*, *EB Pronto*, *EBP*, *Eurorails*,
  specific commercial map/series names, and any associated brand names.
- ❌ We do **not** copy the creative *selection + arrangement* of a specific
  published map (its exact city set, commodity placement, and demand economy).

## The map editor and real geography

The editor builds boards from **public-domain and open data** only: Natural
Earth for coastlines, rivers, borders and city locations, and open elevation
tiles for terrain. It does not use Google Maps or any other source whose terms
forbid copying their map data. The choice of cities, goods and contracts on a
map made with it is the map maker's own, and the regional goods table it
suggests from is our own writing. What a particular town produces is also
read from its Wikipedia article's Economy section (CC BY-SA): we keep only the
names of the goods it mentions, as facts, never the article's text, and credit
Wikipedia on every map made this way.

The editor can also lay **a picture** under the board to trace over. The
picture stays in the maker's browser: it is never uploaded, saved with the map
or shared. Tracing is for pictures the maker may use, and the board drawn over
one should be the maker's own reading of it, not a line-for-line copy of
someone else's map.

Maps saved on a server from the editor can be seen and played by everyone on
that server, and are marked **CC-BY-SA-4.0** unless the maker says otherwise.
Maps made with the importer can never be saved this way: the server refuses
them.

## The map importer (interoperability)

LibreRails includes a map importer so that a user who **already legally owns**
another game's map files can convert and play them **locally, for personal use**.

- The importer is a format converter. **File formats and data structures are not
  copyrightable**, and reverse-engineering a format for interoperability is a
  well-established, protected activity.
- LibreRails ships **zero** such files. The user must provide their own.
- Imported content is the user's responsibility. The project does **not** host,
  share, or redistribute imported maps, and the importer must never be used to
  publish third-party content into this repository or any LibreRails channel.

If you contribute community maps, they must be **original works** (or already
freely licensed) and are contributed under **CC-BY-SA-4.0**.

## Describing compatibility

When we refer to compatibility with other games' files, we use factual, nominative
language only (e.g. "imports map files from other crayon-rail games you own"). We
never use another product's trademarks as our own branding or to imply endorsement.

## If in doubt

Open an issue tagged `ip-review` before adding anything that originates from, or
closely mirrors, a specific commercial product. When unsure, make it original.
