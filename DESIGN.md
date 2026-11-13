---
name: Open DeskOS / CM5 Desk Instrument
colors:
  bg: "#000000"
  surface: "#171717"
  elevated: "#1f1f1f"
  button: "#383838"
  stroke: "#383838"
  stroke-focus: "#b5b5b5"
  primary: "#ffffff"
  secondary: "#706f70"
  secondary-strong: "#b5b5b5"
  accent-red: "#eb5757"
  accent-green: "#34c759"
  accent-blue: "#025bc2"
  agent-avatar: "#6d73ff"
typography:
  body:
    fontFamily: "Noto Sans SC, Montserrat, sans-serif"
    fontSize: "20px"
    fontWeight: 400
  display:
    fontFamily: "Montserrat, sans-serif"
    fontSize: "96px"
    fontWeight: 700
  numeral:
    fontFamily: "Montserrat, sans-serif"
    fontSize: "52px"
    fontWeight: 700
  scale:
    caption-floor: "12px"
    data-floor: "14px"
    label: "16px"
    body: "20px"
    heading: "24px"
    numeral-compact: "28px"
    weekday: "32px"
    date-wide: "40px"
    year-standard-min: "44px"
    narrative-wide: "48px"
    display: "96px"
    year-min: "64px"
    quota-max: "112px"
    year-wide-max: "148px"
    year-max: "180px"
rounded:
  card: "36px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
---

# Open DeskOS design

## Scope and intent

This governs the shared Linux, Windows, and macOS Shell. Historical LVGL/Lua/AIODI rules remain in [P4+C6 research](research/esp32-p4-c6-deskos/docs/AIODI-DESIGN.md).

Use a quiet black field, charcoal surfaces, outlined instruments, and heavy tabular numerals. Show only local or sourced facts. Today does not repeat time, network, focus, or provider configuration already owned by the State Bar or dedicated surfaces. Controls have visible rest, focus, and active states; motion explains a change rather than decorating idle content.

## Tokens and geometry

- White carries primary reading. Red, green, and blue mark a specific state or focal action; inactive surfaces stay neutral.
- Declare `--odk-status-critical`, `--odk-status-warning`, `--odk-status-healthy`, and `--odk-status-info` once in `runtime/shell/src/renderer/shell.css`. Keep mixed status treatments in these tokens. Overview values and state words use the Widget and App `--odk-accent-red` and `--odk-accent-green` tokens. Warning values use `--odk-accent-red`. Source icons retain their category colors.
- `stroke` separates Widgets; `stroke-focus` marks keyboard focus. Depth uses tone and outlines, without drop shadows or glow.
- Montserrat Bold carries numerals/compact labels; Noto Sans SC Regular carries body text. Supporting text on charcoal uses `secondary-strong`; `secondary` is for subdued non-text indicators.
- `typography.scale` names the fixed steps. Fluid `clamp()` values use two named steps as their endpoints.
- Widget supporting text is at least 12px. Compact layouts retain readable square cells and scroll vertically.
- Widget visual content targets 62% of the inner frame (54–70% accepted). Measure text line boxes, SVG visual frames, and meters, excluding empty wrappers. Rectangle union must exceed 20%; no full-width empty vertical band may exceed 28%. Wide dates and 100% values remain contained.
- App interiors share heading/body/label roles, controls at least 44px, visible search labels, and wrapping metadata. Desktop footprints align with the Home grid; compact Apps fit within page margins.

## Quoted Pi content

The transcript keeps Pi's dark-theme roles. A user prompt uses a full-width band.
Each tool box shows the recorded outcome and its result. Markdown, code, and diffs keep Pi's colors.
Assistant text and thoughts use the base surface. The desk's session list, filters, framing, and controls retain `--odk-*` tokens.

Declare `--pi-*` once, scoped to `.pi-app-wrapper` in `runtime/shell/src/renderer/shell.css`; never use them outside transcript surfaces.
[ADR-0015](runtime/shell/docs/ARCHITECTURE.md#adr-0015) and [ADR-0021](runtime/shell/docs/ARCHITECTURE.md#adr-0021) own the reading decisions.

## Themes

Pixel uses the unchanged local Zpix v3.2.0 WOFF2. It supplies Latin, Chinese, digits, input text, placeholders, and code. Use Regular without synthetic weight/style; establish hierarchy with size and spacing. Numeral sizing accounts for narrower Latin advances while retaining Widget density. Instrument and Border Beam retain Noto Sans SC/Montserrat. Zpix needs separate commercial license; see [its notice](runtime/shell/src/renderer/fonts/ZPIX-NOTICE.md) for source, checksum, and terms. Do not convert or subset it.

The optional `border-beam` theme uses [Libraries.dev](https://github.com/Jakubantalik/Libraries.dev/tree/main/packages/border-beam)'s rotating conic-gradient edge. It uses existing neutral tokens. Home Widgets, Usage, and the Pi outer surface receive thin edges without changing geometry/content or adding React. This theme permits a six-second edge cycle. It does not add outward bloom or intercept input.
Use static edges for reduced motion. Pause animation when the document is hidden.

Pixel samples Onee into square cells with a local SVG filter. The live animation, expressions, and static poses stay unchanged. Compact Onee uses half the cell size. The static fallback uses the same filter.

New installations use Pixel; explicit local selection survives restart. There is no State Bar theme selector.

## Interaction

- Widgets display readings. Apps own interactive views. Swipe up from the bottom handle to return from a Widget App. This restores its source page and focus. A focused handle accepts ArrowUp, Enter, or Space. Gamepad B returns from the foreground App. Escape remains available for other App entry points. Touch and keyboard work without Remote Link or camera services.
- Attribute the Console driving a Hosted Pi in the overview header for as long as it drives. Local input retains authority.
- Show unavailable/synchronizing peripheral states honestly and keep hardware acceptance separate.
- State Bar status icons omit corner badges.
- Pointer paging has a short spatial transition; keyboard/Remote changes are immediate. Respect reduced motion. Page marks crossfade opacity without scaling targets or animating layout width.
- Home shows one neutral horizontal handle with a 44-pixel target. Swipe the handle sideways to change pages. A focused handle accepts ArrowLeft, ArrowRight, Home, or End. Its accessible name identifies the current page. Theme changes preserve its location and target.
- App cards use the same border width, border color, and theme radius as Widgets. Controls retain their focus outlines. App contents have no additional outer frame. The Shell App title is available to assistive technology without a visible title bar. Widget Apps have no empty header.
- `runtime/shell/src/renderer/card-frame.css` owns card geometry and material. Plugins style content inside that frame. The prepared glass SDK owns its continuous edge; CSS owns fallback edges. Launch targets retain independent focus geometry.
- Put session status/goals before PID/command disclosures. Refresh preserves expansion, focus, and scroll. Usage refresh actions stay beside provider state before optional metric details.
- A not-started focus dial is neutral; Today has no decorative active dot.

The resident Agent centers Onee above an identity group that states its name and status. A small header top inset keeps Onee close to the State Bar. The transparent header floats above scrolling messages. The identity group only displays the Agent name and status. It has no arrow, edit action, or keyboard stop. Every theme keeps an opaque elevated identity capsule with a clear 1px outline. Its animation follows input, service work, replies, completion, and failures. Reduced motion uses static poses. Hidden and released pages stop animation work. Messages use rounded bubbles. One conversation region scrolls above the fixed composer. Show actual messages and service states. Do not copy sample questions from design references.

Liquid Glass owns its glass material gradients and backdrop colors. These use translucent blues and purples. They sit outside the semantic color palette. The WeRead book cover uses a 3px radius. This is a small image corner, not a card or pill shape. Both are intentional theme materials. Keep them out of the semantic color and radius scales. Record their exact values in `.impeccable/design.json` as theme tonal ramps, not as semantic tokens.

Each related task uses one two-column Grid row for its label and Reply button. The row owns alignment and spacing. Single-task and multiple-task messages use the same structure. Long labels wrap inside the available column.
Task references use a small icon and gray text without a frame or fill. They retain readable contrast, keyboard focus, and 44-pixel targets.
