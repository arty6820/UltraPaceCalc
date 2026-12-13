# UltraPaceCalc v2

A static, offline-capable ultramarathon pace, cutoff, and crew cheat sheet planner for both **Distance** races and **Timed / Loop** events.

## Features

- **Distance & Timed/Loop Modes:** Plan point-to-point/looped distance races with aid stations and cutoffs, or fixed-time loop events with stop cadence and optional distance goals.
- **Simple First, Advanced When Needed:** Core pace, fade, cutoff, and aid stops are immediately visible; elevation penalties, walk breaks, segment pace overrides, daylight windows, and scenario percentages live in a progressive disclosure section.
- **Flexible Slowing-Down Modeling:** Linear midpoint fade across the course, optional run/walk cycles (walk pace stays constant while run pace slows), climb/descent time penalties, and exact per-segment pace overrides.
- **A / B / C Scenarios:** Compare Target, Conservative, and Tough-day projections side by side.
- **Real Unit Conversion:** Toggle between `mi / ft` and `km / m` with full conversion of distances, paces, elevations, and vert cost rates.
- **Data-Only Visuals:** Displays cutoff buffer bars and an elevation profile only when climb/descent data is entered (otherwise a proportional distance segment strip), plus day/night markers.
- **Printable Crew Cheat Sheet:** Dedicated print stylesheet producing a clean aid-only cheat sheet with A/B/C arrival clocks, cutoffs, buffers, and notes.
- **Local Privacy & Offline Support:** Autosaves drafts and named plans in browser `localStorage`, supports JSON/CSV export and JSON import, and caches core static assets via `sw.js` (when served over `http://` or `https://`).

## How the Math Works

- **Distance Segments:** Each segment uses midpoint fraction `f = (start + length / 2) / totalDistance` to compute `runPace = basePace * (1 + scenarioPct/100) * (1 + (fadePct/100) * f)`. Walk breaks combine run and walk intervals into one repeating cycle pace. Climb and descent add `(gain / 1000) * gainCost` and `(loss / 1000) * lossCost`. A segment pace override replaces fade, vert, and walk breaks for that segment only (`length * overridePace`).
- **Required Starting Pace:** Binary search solves for the 0%-scenario starting pace that finishes at the cutoff, respecting fade, vert, walk breaks, aid rests, and fixed overrides. Displayed required pace is floored to a whole second for a safe margin.
- **Timed / Loop Mode:** Each loop uses `basePace * (1 + (fadePct/100) * min(1, elapsedAtStart / duration))`. Stop rests are charged only before subsequent loops or partial segments — never after the final counted loop or after reaching a distance goal.

## Disclaimer & Privacy

- All presets are generic, editable starting points and do not represent official course distances or cutoffs.
- Outputs are planning estimates, not guarantees.
- No network requests, analytics, or external dependencies are used; all plans stay on your device.

## Development & Tests

No build step is required; serve the directory with any static HTTP server or open `index.html` directly in a browser.

To run the core logic test suite with Node.js:

```bash
node tests.mjs
```
