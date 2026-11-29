# Baige — Cross-Cut Adhesion Analyzer

A web tool that turns cross-cut (cross-hatch) adhesion tests from eyeball comparison into reproducible numbers, following **ASTM D3359 Method B / ISO 2409 / GB/T 9286**.

Frame each cross-hatched area, pick two reference colours (intact coating / exposed substrate), and the tool removes the lattice cuts, measures how much coating actually came off, and reports per-region percentages with ASTM / ISO grades.

![UI overview](docs/img/ui-overview.jpg)

*Multi-region analysis. Each ROI reports its own percentage and grade; the headline grade follows ASTM — the worst region wins, the area-weighted total is for reference only.*

---

## Three steps

1. **Open an image** — *Open image* in the top bar, or drop the file onto the window. Phone shots, camera files and scans all work.
2. **Frame the lattice** — on the *Region* tab, drag a rectangle along the outermost cuts so it covers the whole cross-hatch. Frame each area separately; they become R1, R2…
3. **Calculate and export** — press **▶ Calculate**, then *Export report* for a one-page PDF (conclusion, both images, every parameter) or *Export annotated* for a PNG.

For a first run, leave **Semi-auto** on: once you frame a region it picks the colours, derives the threshold and produces a result; you only check the numbers.

## The four tabs

- **Region** — draw / move / resize ROIs. Drag to move, drag a corner to resize, right-click or long-press to delete. Arrow keys nudge 1 px (Shift: 10 px), Ctrl+0 fits, Ctrl+1 goes 1:1, wheel zooms, middle-drag pans.
- **Pick** — click intact coating, then exposed substrate. Optional *ignore* colours (background, marker). Two sliders: tolerance decides *is this pixel this material at all*; purity decides *does the half-and-half transition band count*.
- **Ruler** — drag a short segment across a cut to measure it; this is also where the groove rule is chosen and **ignored line width** (`k`) is set. Under *By standard cross-cut* the tracing, cell building and statistics are fully automatic — only `k` is left to adjust.
- **Blocks** — surviving exposed-substrate blobs are numbered; click a mis-detected cut to exclude it and the percentage and grade follow instantly.

## Three groove rules

All three answer the same question: **how wide may exposed substrate be before it counts as a cut rather than coating loss?** They sit side by side on the *Ruler* tab and can be switched at any time.

**By block count** — scan `k=1…16` and watch how many exposed blobs survive. Once the cuts are properly removed what remains should be a few large flakes, so the count rises to a peak and then collapses; the collapse point is the cut width. The rule takes the first level at ≤25 % of the peak, then keeps walking while removal still drops ≥2 pp per level, stopping where the curve flattens.

![k curve and rules](docs/img/ui-knee.jpg)

**By exposure distribution** — measure the thickness distribution of exposed substrate (1-3 / 4-6 / 7-10 / 11-16 / ≥17 px). Cuts are thin, flakes are thick; when structures ≤10 px dominate, the 75th percentile of that thin population + 2 is the starting threshold.

![by exposure distribution](docs/img/ui-dist.jpg)

**By standard cross-cut** — trace both families of cut lines, intersect them into quadrilateral cells, and measure cell by cell. The cut width is removed as a geometric band, so edge flaking stays inside the cell and counts as removal; only complete closed cells are counted, edge-clipped fragments are not. This is the rule for images where the full lattice is visible, and the only one that gives a per-cell answer.

![standard cross-cut](docs/img/ui-grid.jpg)

If none of the rules can decide (continuous widths, no step), the tool falls back to the thickness suggestion, refuses it when it would erase real loss (≤5 % of the original left), and shows a persistent warning with the peak, the last level and the value in use.

## Reading the result

- The headline figure is the **worst region** (ASTM records the worst area); the total is area-weighted and for reference only.
- The same number appears in three places — the label at the top-left of the ROI on the canvas, the region list, and the result card. Same source, they move together.
- Tick **Diagnostics** for the grading margin, exposure-thickness histogram, per-region composition, tolerance sensitivity, colour-distance distribution and block-review summary.

## Per-block review

![per-block outline](docs/img/ui-blocks.jpg)

Connected components of the surviving mask are numbered (8-connectivity, min area 30 px, max 240 blocks). Mis-detected cut segments can be excluded one at a time; percentages, grade and the saved record all follow.

## Export

**Export report** — one page (PDF or HTML): per-region percentage and grade, total and worst region, both images, the parameter table (`k`, tolerance, purity, analysis basis, algorithm and app version), reference swatches and per-region composition.
**Export annotated** — a PNG carrying the conclusion plus every parameter needed to reproduce it.

## Grading

| Removed area | ASTM | ISO / GB |
|---|---|---|
| ≤ 0.5 % (treated as 0) | 5B | Gt0 |
| > 0.5 % and < 5 % | 4B | Gt1 |
| 5 – 15 % | 3B | Gt2 |
| 15 – 35 % | 2B | Gt3 |
| 35 – 65 % | 1B | Gt4 |
| > 65 % | 0B | Gt5 |

## Run it

**Windows** — double-click `start.bat`.
**Linux** — double-click `start.sh` (if the file manager opens it in an editor instead: right-click → *Allow executing file as program*), or run `./start.sh`.
**macOS** — double-click `start.command`.

The launcher speaks Chinese or English (`start.bat --lang en` forces English; otherwise it follows your system language).
It creates a local virtual environment under `.venv`, installs the dependencies (first run: 1–3 minutes, falls back to a mirror if PyPI is unreachable), starts the server on `127.0.0.1:8765` (next free port if taken) and opens your browser. Closing the window stops it. All data stays in the `data/` folder next to the code.

Requirements: Python 3.9+ (Windows installer: tick *Add python.exe to PATH*; Debian/Ubuntu: `sudo apt install python3 python3-venv`). Tkinter is **not** needed.

Manual start, if you prefer:

```bash
python3 -m venv venv && ./venv/bin/pip install -r requirements.txt
./venv/bin/uvicorn server:app --host 127.0.0.1 --port 8765
```

For a permanent install use systemd (single worker, `MemoryHigh/Max` guard rails); the unit file is in section 2.4 of the technical notes. The server binds loopback only and has no login of its own — publish it behind a reverse proxy / SSO if you need remote access.

## Layout

```
server.py      FastAPI service: upload, analysis, threshold rules, records, export
crosscut.py    imaging core: colour classification, opening, thickness, components, grading
linefit.py     per-line geometry: tracing, ordering, cells, cut bands
gridfit.py     projection / autocorrelation fitting (angle estimation and fallbacks)
static/        front-end (plain HTML + JS, no build step)
launcher.py    one-click launcher (venv + deps + server + browser)
start.bat      Windows double-click entry point
start.sh       Linux double-click entry point (start.command for macOS)
docs/          screenshots and technical notes
data/          runtime data (upload sessions, overlays, records) — created on first run, not committed
releases/      deployment snapshots for rollback — not committed
```

## Records

*Save to records* stores the image, regions, parameters and result, one folder per record. Saving the same image with the same regions updates the existing record instead of adding another. Reopening recomputes from the stored parameters; if the number differs from the archive (algorithm or parameters changed), the difference is stated explicitly and the current value wins.

## Known limits

- A morphological opening judges thickness, not shape: a thin but *wide* flake gets removed along with the cuts.
- When cut width and flake width are continuous (no step in the curve), no automatic rule can decide; the tool gives a fallback value plus a prominent warning and leaves the call to the operator.
- Colour calibration sets the floor: white balance, glare and shadows split one material into two hues. Watch the tolerance-sensitivity line.
- Under extreme perspective the standard cross-cut rule drops the outermost cells (complete cells only); the panel reports the effective cell count.
- Area-weighted totals are not ASTM conclusions — use the worst region.
- Lattices cut by hand with a single blade are not a compliant specimen per the standards; results are valid for relative comparison only.

## Licence

**AGPL-3.0-or-later** — free to use, modify and self-host, including inside a company.
If you offer a modified version as a network service, AGPL §13 requires you to offer its
source to those users. Dependencies and their licences: `THIRD_PARTY_NOTICES.md`.

Need to keep modifications closed, ship it inside a product, white-label it, or get a
warranty/SLA? A **commercial licence** is available — see `COMMERCIAL.md`
(open an issue titled `[commercial]`).

The name **Baige / 百格分析** and the logo are not granted by the licence; please keep
your own name on forks and rebrands.

Copyright (C) 2026 iamsad3508. This is a measurement aid, not a certified test method —
grading responsibility stays with the inspector.

## Docs

`docs/technical-notes-v3.pdf` — installation, the three groove rules, where every number on
the screen comes from, records and export (Chinese, 13 pages). Source: `docs/technical-notes-v3.html`.

---

[中文说明](README.zh-CN.md)
