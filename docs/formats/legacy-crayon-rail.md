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
- **Uppercase** letters mark a grid point that differs from the default:
  a mountain, a city, a water point and so on. **Lowercase** letters mark a
  **fine-grid point** between mileposts, used to draw water features and
  borders (see below). Case only distinguishes the two; the column index is
  computed the same way.

### Which grid points are mileposts

The grid has `milepostsx × milepostsy` points, and **every point on land is a
milepost**. Only points that differ from a plain milepost need a record, so a
file lists far fewer points than the board has. Points out at sea have no
record either: the file does not say directly where the sea is.

The importer works out land from the drawing points. Coastline (`O`),
lake-edge (`L`) and border (`Y`) points are treated as walls, thickened by one
unit to close the small gaps between them. Together with the edge of the
grid they cut it into regions. A region is land when most of the listed
points inside it are not water (`H`). A point that falls on a wall takes the
majority of the regions around it. A file without such drawing points is all
land.

Checked against one map's own background image, this agrees on 99% of grid
points. The disagreements are shoreline points, where the image test is
itself approximate.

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
| `N` | clear milepost (also the default for unlisted land points) | `plain` |
| `M` | mountain | `mountain` |
| `H` | *inferred*: water. These points run along coasts, sounds and lake shores, almost all on the water side, and the reading program draws no milepost there | no milepost |
| `C` | city milepost (`NAME` field links to `[cities]`) | `plain` + city |

The reading program also knows alpine, swamp, jungle, forest, desert, water,
port, tunnel and x-spot mileposts. Their letters have not been seen yet, so the
importer reports any code it does not know instead of guessing.

### Fine-grid codes (lowercase points)

The program's own statistics labels name river, lake edge, coastline, volcano,
yellow/green border and barrier dots. Observed letters are `O R L Y B`, plus
two-letter combinations where features meet. *Inferred* from where they lie:
`O` coastline, `L` lake edge, `Y` border, `R` river, `B` barrier. LibreRails
has no edge features yet. The importer uses `O`, `L` and `Y` to find the land
(above), and draws `O`, `L`, `R` and `Y` as map lines (`features` in
`.lrmap`). It joins each kind's points into lines with a minimum spanning tree
over points at most three units apart, because the file stores them
unordered. Barrier (`B`) points are skipped.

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
