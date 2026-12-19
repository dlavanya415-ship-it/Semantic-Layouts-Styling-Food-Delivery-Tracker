# Design Notes

## Aesthetic Direction
Dispatchline uses a restrained, light architectural palette modeled after real food-delivery dispatch hubs:
- **60% Canvas:** Cool alabaster (`#f6f7f9`) and crisp white (`#ffffff`)
- **30% Structural Surfaces:** Hairline slate borders (`#e2e6ec`), charcoal primary ink (`#111827`), muted secondary slate (`#4b5563` / `#647082`)
- **10% Accent:** Deep cobalt (`#1d4ed8`, hover `#1e40af`) reserved strictly for primary actions and active navigation cues

## Typography & Fluid Scale
Three-role pairing (`2 + 1` rule):
- **Display & Headings:** `Plus Jakarta Sans` (`letter-spacing: -0.025em`, `text-wrap: balance`)
- **Body Prose:** `DM Sans` (`15–16px`, `line-height: 1.55`)
- **Tabular Metrics & IDs:** `IBM Plex Mono` (`font-variant-numeric: tabular-nums`)

Fluid `clamp()` scales keep headings balanced without media-query jumps:
- `--text-hero: clamp(2.15rem, 3.8vw, 3.5rem)`
- `--text-h2: clamp(1.5rem, 2.2vw, 2rem)`
- `--text-h3: clamp(1.05rem, 1.3vw, 1.2rem)`
- `--text-body: clamp(0.9375rem, 1vw, 1rem)`

## Semantic HTML5 & Layout Architecture
- Single-row **3-zone `<header>`** (`wordmark` — `4 single-line links` — `1 primary CTA`).
- Skip navigation link (`.skip-link`) targeting `<main id="main-content">`.
- Distinct `<section aria-labelledby="...">` landmarks: Overview (Hero), Dashboard, Architecture, Benchmarks, plus `<footer>`.
- Responsive **CSS Grid** drives the asymmetric hero split, 4-column performance strip, KPI row, architecture split, config snapshot grid, and add-order form grid.
- Responsive **CSS Flexbox** drives the navigation bar, toolbars, segmented status filter group, distribution legend, and pagination footer.
- **Single-elevation depth:** Workspace panels use a single `1px solid` hairline border with zero card-in-card shadow nesting.

## Zero-Pill Metadata & Accessible Status Signaling
- Delivery statuses (`Delivered`, `In Transit`, `Preparing`, `Delayed`, `Cancelled`) render as clean, unboxed text labels paired with accessible WCAG AA semantic hues rather than pill capsules or row dot scatter.
- Interactive controls use native `<button>`, `<select>`, `<input>`, `<details>`, and `<dialog>` elements with visible `:focus-visible` outlines and touch targets `>= 40px` (`44px` on mobile).
- Motion uses compositor-friendly properties only, settles in `<= 200ms`, and respects `prefers-reduced-motion: reduce`.

## Resilience & Empty/Error States
- Every generated `<img>` sets `referrerpolicy="no-referrer"`, descriptive `alt` text, and swaps smoothly to an inline SVG/CSS fallback container on load error.
- The dashboard explicitly implements populated, empty (with `"Reset Filters"` action), validation-alert (`role="alert"`), confirmation (`role="status"`), and click-triggered `<dialog>` inspection states.

## Windowed Table & Rider-Zone Telemetry
- **Virtualized 25k Viewport:** Uses a keyboard-focusable scroll region (`role="region"`, `tabindex="0"`) with sticky headers, `aria-rowcount` / `aria-rowindex` metadata, validated `Jump to Row`, and `Top` / `Bottom` navigation controls. Users can switch cleanly between `Virtualized (25k)` and `Paginated` modes at any time.
- **Rider & Zone Telemetry:** Displays a single-elevation panel with a `Zones | Riders` segmented toggle, 3-column summary strip (`Busiest zone`, `Highest delay share`, `Most active rider`), and inline SVG horizontal bars pairing volume (cobalt) with delayed share (crimson) — always accompanied by numeric text labels so state is never conveyed by color alone.

## Off-Thread Engine & Offline Resilience Cues
- **Quiet Engine Readout:** The timing summary strip and configuration snapshot report whether queries ran on `Web Worker` or `Main-thread fallback`, along with round-trip and compute durations in tabular monospace numerals — no decorative pulsing dots or dashboard chrome clutter.
- **Offline & Reconnect Alerts:** Standard `online`/`offline` events surface plain-language status notices in the existing accessible alert/status banners so operators know when cached configuration and local queries are active.
