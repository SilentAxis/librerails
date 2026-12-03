# Legacy crayon-rail map format (`.ebm`): structure notes

These notes describe the **structure** of a map file format used by an older
crayon-rail program, worked out for interoperability so users can import map
files they already own (see [`IP-POLICY.md`](../IP-POLICY.md)). They contain
**no map content**: no names, values, or placements from any real file. All
examples are invented.

Status: enough is known to import mileposts, terrain, cities and goods. Items
marked *inferred* were deduced from data patterns rather than confirmed in the
reading program.

## Container

- Plain text, Windows INI style: `[section]` headers, `CRLF` line endings,
  single-byte encoding (decode as Windows-1252).
- Two kinds of section:
  - **key=value** sections: `[map]`, `[win]`, `[money]`, `[printer]`, ….
  - **record** sections: one `;`-separated record per line: `[dots]`,
    `[cities]`, `[loads]`, `[demands]`, `[labels]`, `[events]`, ….
- Empty fields are kept (`a;;b` has an empty second field). Lists inside a
  field are separated by `|`.

## `[map]` (key=value)

| key | meaning |
| --- | --- |
| `name` | display name |
| `version`, `date`, `by`, `copyright`, `description` | metadata |
| `milepostsx`, `milepostsy` | grid size in mileposts (columns, rows) |
| `mporientation` | milepost grid orientation flag (only `1` observed) |
| others | display and editor options; not needed for import |

## `[dots]`: the grid

One record per point: `POS;CODES[;REGION[;NAME]]`

`POS` is two letters plus a decimal number, e.g. `BK38`.

- Letters: a base-26 column index, `x = (L1 − 'A') × 26 + (L2 − 'A')`.
- Number: the row index `y`.
- Coordinates are in **quarter-milepost** units.
- **Uppercase** letters mark a **milepost**. **Lowercase** letters mark a
  **fine-grid point** between mileposts, used to draw water features (see
  below). Case only distinguishes the two; the column index is computed the
  same way.

### Milepost geometry

Mileposts satisfy `x ≡ 2 (mod 4)` and `y` even, with `x ≡ 2 (mod 8)` exactly
when `y ≡ 2 (mod 4)`. Each milepost's six neighbours are at offsets `(0, ±4)`
and `(±4, ±2)`: a **column-staggered (flat-top) hex grid**.

Conversion to axial coordinates (flat-top layout):

```
q = (x − 2) / 4
r = (y − 2q − 2) / 4
```

These six file offsets map onto the six axial directions
`(0,±1) (1,0) (1,−1) (−1,0) (−1,1)`.

### Milepost codes (`CODES`, uppercase points)

| code | meaning | LibreRails terrain |
| --- | --- | --- |
| `N` | clear milepost | `plain` |
| `M` | mountain | `mountain` |
| `H` | *inferred*: a distinct upland terrain that clusters in its own ranges, bordering clear ground rather than mountains | `hill` |
| `C` | city milepost (`NAME` field links to `[cities]`) | `plain` + city |

The reading program also knows alpine, swamp, jungle, forest, desert, water,
port, tunnel and x-spot mileposts. Their letters have not been seen yet, so the
importer reports any code it does not know instead of guessing.

### Fine-grid codes (lowercase points)

The program's own statistics labels name river, lake edge, coastline, volcano,
yellow/green border and barrier dots. Observed letters are `O R L Y B`, plus
two-letter combinations where features meet. LibreRails has no edge features
yet, so the importer skips these points (and says so).

### `REGION`

An optional single-letter region code; `[regionnames]` maps letters to names.

## `[cities]`

`NAME;SIZE;F2;F3;GOODS;;F6;F7`

| field | meaning |
| --- | --- |
| `NAME` | matches the `NAME` of a `C` milepost in `[dots]` |
| `SIZE` | `0` small, `1` medium, `2` major |
| `GOODS` | goods produced here, `|`-separated (may be empty) |
| `F6` | `1` on major cities, else `0` (*inferred*: major flag) |
| `F2`, `F3`, `F7` | not yet understood; not needed for import |

## `[loads]`

`GOOD;N1;N2`: a good and two numbers, probably the supply count and an icon
index (*inferred*). Not needed for import.

## `[demands]`

Ten fields: a card number, then three `(CITY;GOOD;PAYOUT)` offers. LibreRails
generates its own demand deck from the map, so the importer does not use this
section yet.

## `[win]`, `[money]`

Rule parameters, such as starting cash, the wealth goal, the number of major
cities to connect, the build limit and per-terrain build costs. LibreRails
uses its own ruleset, so these are not imported yet.
