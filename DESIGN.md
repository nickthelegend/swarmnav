---
name: SwarmNAV
description: A price oracle for real-world assets that have no market to aggregate.
colors:
  ground: "#06070a"
  ground-raised: "#0b0d12"
  ground-inset: "#12151c"
  rule: "#1e2430"
  rule-bright: "#333c4d"
  edge: "#556074"
  ink: "#e8ecf3"
  ink-secondary: "#94a0b4"
  ink-label: "#737e90"
  live: "#35d0e8"
  live-dim: "#1a7f8f"
  live-field: "rgba(53, 208, 232, 0.11)"
  head: "#f2c14e"
  head-field: "rgba(242, 193, 78, 0.11)"
  good: "#46d17f"
  good-field: "rgba(70, 209, 127, 0.11)"
  alert: "#ff5468"
  alert-field: "rgba(255, 84, 104, 0.11)"
  sealed: "#c07de8"
  sealed-field: "rgba(192, 125, 232, 0.11)"
typography:
  display:
    fontFamily: "IBM Plex Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "3.5rem"
    fontWeight: 500
    lineHeight: "44px"
    letterSpacing: "-0.04em"
    fontFeature: "tnum 1, zero 1"
  headline:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "1.625rem"
    fontWeight: 500
    lineHeight: "44px"
    letterSpacing: "-0.02em"
  title:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "1.25rem"
    fontWeight: 500
    lineHeight: "44px"
    letterSpacing: "-0.02em"
  body:
    fontFamily: "IBM Plex Sans, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: "22px"
    letterSpacing: "normal"
  label:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "0.6875rem"
    fontWeight: 600
    lineHeight: "22px"
    letterSpacing: "0.12em"
rounded:
  none: "0px"
spacing:
  half-row: "11px"
  row: "22px"
  two-row: "44px"
  three-row: "66px"
components:
  button:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0 14px"
    height: "{spacing.two-row}"
  button-hover:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
  button-primary:
    backgroundColor: "{colors.live-field}"
    textColor: "{colors.live}"
    rounded: "{rounded.none}"
    padding: "0 14px"
    height: "{spacing.two-row}"
  button-primary-hover:
    backgroundColor: "{colors.live}"
    textColor: "{colors.ground}"
  button-danger:
    backgroundColor: "{colors.alert-field}"
    textColor: "{colors.alert}"
    rounded: "{rounded.none}"
    padding: "0 14px"
    height: "{spacing.two-row}"
  button-danger-hover:
    backgroundColor: "{colors.alert}"
    textColor: "{colors.ground}"
  badge:
    backgroundColor: "transparent"
    textColor: "{colors.ink-secondary}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "2px 8px"
  badge-live:
    backgroundColor: "{colors.live-field}"
    textColor: "{colors.live}"
  badge-good:
    backgroundColor: "{colors.good-field}"
    textColor: "{colors.good}"
  badge-alert:
    backgroundColor: "{colors.alert-field}"
    textColor: "{colors.alert}"
  badge-sealed:
    backgroundColor: "{colors.sealed-field}"
    textColor: "{colors.sealed}"
  block-head:
    backgroundColor: "{colors.ground-raised}"
    textColor: "{colors.head}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0 22px"
    height: "{spacing.two-row}"
  table-row:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0 22px"
    height: "{spacing.three-row}"
  table-row-hover:
    backgroundColor: "{colors.ground-inset}"
---

# Design System: SwarmNAV

## Overview

**Creative North Star: "The Broadcast Data Service"**

Teletext was a data service before it was a nostalgia object: a fixed character lattice
on black that delivered live figures — share prices, exchange rates, scores — to a reader
scanning for one number. That is SwarmNAV's job exactly, so the grammar is borrowed as an
interface language rather than worn as a costume. There are no scanlines, no CRT curvature,
no CP437 glyphs. What came across is the part that was load-bearing: a lattice, a small set
of colours each doing one job, and a page built from rules instead of containers.

The reader is a protocol engineer deciding whether this price is trustworthy enough to
liquidate someone with. They are skeptical by profession and reading in an adversarial
frame. Density is a courtesy to them — more information per screen, not less. Every
decorative affordance a dashboard usually reaches for (a card, a shadow, a gradient, a
pulsing dot) costs vertical space and returns nothing they came for.

The system is deliberately flat. Not "minimal" — flat. There is not one `box-shadow`,
`border-radius`, `backdrop-filter`, or decorative gradient in the stylesheet. Hierarchy is
carried entirely by rules, header bars, and colour assignment, which is what lets four
tables and a live event stream coexist on one page without any of them feeling stacked on
top of the others.

**Key Characteristics:**

- A 22px row lattice that every vertical measure is a multiple of
- Eight colours, each with exactly one assigned meaning, and no decorative colour
- Zero radius, zero shadow, zero blur, zero gradient
- IBM Plex Mono for every figure; IBM Plex Sans for every sentence
- Regions divided by hairline rules and yellow header bars, never by cards

## Colors

A near-black ground carrying eight assigned hues, each pulled off full saturation so it
survives being read for an hour.

### Primary

- **Signal Cyan** (`#35d0e8`): The live colour, and the most important assignment in the
  system. It marks the consensus price, the servable state, streaming data, the running
  phase, and the primary action. If something is cyan, it is current and the feed stands
  behind it. Nothing else may borrow it.
- **Broadcast Cyan Dim** (`#1a7f8f`): Completed phases and the currency symbol beside the
  headline figure — cyan that has done its job.

### Secondary

- **Index Yellow** (`#f2c14e`): Section addressing. Every region header bar, every table
  column header. It is the wayfinding layer and appears nowhere else, so a reader learns in
  one screen that yellow means "this is what you are looking at."

### Tertiary

- **Settled Green** (`#46d17f`): An outcome that went well — accurate submission, rewarded
  agent, healthy loan-to-value, verified provenance.
- **Refusal Red** (`#ff5468`): An outcome that went badly, or a refusal — slashed bond,
  voided price, outlier beyond the band, unreachable service.
- **Sealed Magenta** (`#c07de8`): A committed value that has not yet been revealed. This is
  the system's cleverest borrowing: teletext hid quiz answers in the background colour until
  the reader pressed REVEAL, and SwarmNAV's commit–reveal seals a price until the window
  closes. The gesture already existed in the source world.

### Neutral

- **Ground** (`#06070a`): The page. Near-black rather than black, so a true-black tinted
  field still reads as a field.
- **Raised Ground** (`#0b0d12`): Header bars, the log, notices, toasts.
- **Inset Ground** (`#12151c`): Meter tracks, row hover, keycaps.
- **Rule** (`#1e2430`): Every internal hairline. The structural workhorse.
- **Rule Bright** (`#333c4d`): Boundaries between regions and the top-level header.
- **Edge** (`#556074`): Interactive boundaries only — buttons, keycaps. Exists as a separate
  token because a control's border must clear 3:1 against the ground to be perceivable, and
  brightening every hairline on the page to reach it would make the field shout.
- **Ink** (`#e8ecf3`) / **Ink Secondary** (`#94a0b4`) / **Ink Label** (`#737e90`): Settled
  text, prose, and labels. Ink Label was measured and raised until it cleared 4.5:1, because
  it carries 11px timestamps and units — small text, not large.

### Named Rules

**The Assignment Rule.** Every colour in this system has exactly one job, and colour is
never applied because a region looked flat. Before using a hue, name what state it reports.
If there is no state, the answer is Ink, Ink Secondary, or Ink Label.

**The Cyan Scarcity Rule.** Cyan means *live and servable*. A provisional price, a disputed
price, and a voided price are never cyan, no matter how recent. The colour is the feed's
promise, and spending it on anything else makes the promise worthless.

## Typography

**Display / Figure Font:** IBM Plex Mono (with `ui-monospace`, `SF Mono`, Menlo)
**Body Font:** IBM Plex Sans (with the platform stack)
**Label Font:** IBM Plex Mono, uppercase, wide-tracked

**Character:** One superfamily, drawn as an engineering typeface — mechanical without being
cold, with flat-sided bowls and a distinctly squared-off feel that reads as instrumentation
rather than as a startup landing page. Plex Mono's figures are the reason it was chosen: they
hold a column at 11px and stay legible at 56px, which a single system has to do here.

Mono carries every number, identifier, label, and button. Sans carries every sentence. That
split is the rule, not a preference: monospace as a costume for "technical" is a defect, but
monospace for data, measurement, and identifiers is what it is for.

### Hierarchy

- **Display** (Mono 500, 3.5rem, 44px line, -0.04em): The consensus price. Exactly two rows
  tall, so the largest element on the page still lands on the lattice. Drops to 2.75rem below
  720px. Carries its unit inline (`per share`) rather than under a label.
- **Headline** (Mono 500, 1.625rem, 44px line, -0.02em): Section-level figures — total bond,
  a standalone statistic.
- **Title** (Mono 500, 1.25rem, 44px line, -0.02em): Agent cell values and the counterfactual
  comparison figures.
- **Body** (Sans 400, 0.875rem, 22px line): Prose. Capped at 68ch via `.prose`.
- **Label** (Mono 600, 0.6875rem, 0.12em, uppercase): Region headers, table headers, badges,
  buttons, timestamps, units.

### Named Rules

**The Mono-For-Figures Rule.** Every number, hash, address, agent id, and unit is monospace
with `tabular-nums lining-nums slashed-zero`. A column of prices that does not align down the
page is unreadable at this density, and a zero that could be an O is a defect in a product
whose entire claim is that its numbers are checkable.

**The No-Eyebrow Rule.** A label never sits above the thing it names. Region headers are
structural — every region has one, in yellow, in the same bar — but a caption floated above a
figure inside a region is a kicker pretending to be structure. The figure carries its own
unit; the header bar carries the region's name.

## Layout

**The lattice.** One row is 22px. Every vertical measure in the system is `--row`,
`--row-half` (11px), `--row-2` (44px), or `--row-3` (66px). Block headers are 44px. Table
rows are 66px. Body line-height is 22px. The result is that rules in one column line up with
rules in the next, which is the whole reason a broadcast page reads as one instrument rather
than as several widgets.

**The field is continuous.** The page is one field divided by hairlines. Grid columns are
separated by `border-left: 1px solid var(--rule)`, not by a gutter — there is no gap between
regions, because a gap would imply the regions are separate objects floating on a background.
Below 1000px the columns stack and the dividing rule rotates to `border-top`.

**Container:** 1240px max, centred, with no horizontal page padding — the rules run to the
container edge. Internal padding is `--row` (22px), dropping to `--row-half` below 720px.

**Density:** High and intentional. Regions have no outer margin; they are stacked and
separated by a single rule.

**Responsive:** Three breakpoints, each solving a specific failure rather than a device:
1000px stacks the two-column grids; 860px stacks the price figure and its controls; 720px
reduces padding, shrinks the display figure, and strips the header down to brand, network
status, and the wallet control; 620px replaces the five phase labels with a single line naming
the current phase; 560px stacks the counterfactual comparison.

## Elevation & Depth

**There is no elevation.** Not one `box-shadow` in the stylesheet, and no `backdrop-filter`
anywhere — including on the sticky header, where blurred glass is the reflexive choice.

Depth is conveyed by three things instead:

1. **Tonal layering.** Three ground values (`#06070a` → `#0b0d12` → `#12151c`) distinguish
   page from header bar from inset.
2. **Rules.** Two hairline weights carry every boundary a shadow would otherwise imply.
3. **Tinted fields.** A state is an 11%-opacity wash of its assigned colour, bounded by a
   1px border of the same hue.

### Named Rules

**The Flat Rule.** No shadow, no radius, no blur, no gradient. If a region needs to feel
separate, give it a rule or a header bar. If it needs to feel raised, give it the next ground
value. A designer reaching for `box-shadow` here has found a hierarchy problem that a rule
solves better and cheaper.

## Shapes

**Radius is zero, everywhere, without exception.** Buttons, badges, notices, meters, inputs,
skeletons, toasts, and the drawer all have square corners. This is the single loudest signal
that the page belongs to a broadcast lattice and not to a component library, and it is the
first thing that will drift if it is not defended.

Status indicators are **cells**, not dots: a 7×11px solid block of the current colour, which
is a character cell, not a circle. There are no circular indicators in the system.

The one exception is the data series in the price chart, which uses round line caps and joins
because a polyline with mitred joints reads as jagged data rather than as a smooth series.

## Components

**Buttons** are bordered cells that invert on hover — background and foreground swap, the way
teletext marked a selected row. 44px tall, square, uppercase mono label, 1px `edge` border.
Variants recolour the border, text, and field: primary is cyan, danger is red, ghost is
borderless until hover.

**Badges** are square status cells, never pills. A pill is a control's shape and these are not
controls. They carry an uppercase mono label and optionally a solid colour cell.

**Blocks** replace cards entirely. A block is a region of the field with a yellow header bar
(44px, raised ground, bottom rule) and a body. Blocks never nest, never carry a border on all
four sides, and never float.

**Tables** are the primary content surface. Sticky yellow headers, 66px rows, hairline row
rules, and a hover state that fills with inset ground. Rows that open the provenance drawer are
real buttons: `role="button"`, `tabIndex`, Enter and Space handlers, and a visible focus ring.

**Meters** are a 6px bordered track filled by a `transform: scaleX()` — never an animated
width, which relayouts the row on every frame.

**The drawer** slides 16px from the right with no scrim blur. It traps focus, restores focus to
the element that opened it, locks body scroll, and closes on Escape. Its internal sections are
ruled headers, not nested blocks.

**Notices** are a tinted field plus a drawn icon. Never a coloured left border.

**Icons** are an authored set at a 24-unit box, 1.5 stroke, round caps, no fills. No emoji, no
unicode glyphs, no second icon library.

### Motion

Motion reports state and nothing else. There is one authored moment — a round advancing
through its phases, where rails fill, agent cells change hue as they seal, and log lines
arrive one at a time. Everything else is a 160ms colour transition or a single settle flash on
the row a slash just moved. `prefers-reduced-motion` delivers the state without the movement,
never neither.

**No pulsing dots.** A pulsing dot is the most worn-out "this is realtime" tell available, and
this system already says live in a colour that means nothing else.

## Do's and Don'ts

**Do**

- Put every new vertical measure on the 22px lattice.
- Name the state before choosing a colour. If there is no state, use ink.
- Give a new region a yellow header bar and a rule; that is what makes it a region.
- Set `tabular-nums lining-nums slashed-zero` on anything numeric.
- Check contrast against `#06070a` before shipping a new text colour; the floor is 4.5:1 for
  anything under 18px, and this palette has already had one token corrected for failing it.
- Extend hit areas with an `::after` overlay rather than padding, so density survives touch.

**Don't**

- Add a `border-radius`, `box-shadow`, `backdrop-filter`, or gradient. There are none, and one
  is all it takes to make the rest look accidental.
- Wrap anything in a card, or nest a bordered container inside another.
- Use cyan for a price that is provisional, disputed, or voided.
- Put a label above a figure. The header bar names the region; the figure carries its unit.
- Reach for a pulsing dot, a sparkline, or a progress ring to signal activity.
- Set prose in the mono, or figures in the sans.
- Animate `width`, `height`, `top`, or `left`. Use `transform`.
- Introduce a ninth colour. If a new state needs reporting, it shares an existing assignment
  or the assignment table is wrong.
