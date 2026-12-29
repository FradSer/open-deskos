---
name: Open DeskOS / Instrument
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
  card: "26px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
---

# Open DeskOS design

## Scope and intent

The desktop and Android hosts share [MyGo Native UI](https://mygo.run/docs/ui).
New installations use System.
Use the platform appearance for controls, text, focus and selection.
Keep the desk recognizable through its content and placement.
The values above describe the optional Instrument palette and the type scale for installed documents.
See [P4+C6 research](research/esp32-p4-c6-deskos/docs/AIODI-DESIGN.md) for the earlier device.

## Tokens and geometry

Use the MyGo palette for built-in surfaces.
[Appearance](runtime/shell/internal/desk/appearance.go) maps the [custom colors](runtime/shell/assets/appearance.json) to that palette.
Use a label with color to distinguish errors, stale readings and unavailable sources.
Keep the reading, unit and source together.
Show only local or sourced facts.

On wide screens, keep Personal Agent beside the Overview and the three-column grid.
Check both 1920×1280 and 1280×776.
Compact layouts provide a toolbar action to switch between the desk and Personal Agent.
Use fewer columns as space decreases.
Keep the reading order and scroll the page vertically.
Do not scroll individual Widgets.
Size each reading from its measured Cell.
Keep supporting text at least 12 units high and data at least 14.
Give actions at least 44 units of height.
Wrap metadata and keep field labels visible.
Check short and long values, large text and both system appearances.

Use the [appearance contract](runtime/shell/docs/USER_APPLICATIONS.md#appearance-theme-tokens-and-fonts) in HTML packages.
Apply `--odk-widget-inset` once on all four sides of the Widget root.

## Quoted Pi content

Keep user prompts, assistant text, code, reasoning and tool results distinct.
Show recorded tool outcomes.
Collapse reasoning initially.
Use the current theme for list rows, transcript text and controls.
[ADR-0015](runtime/shell/docs/ARCHITECTURE.md#adr-0015) and [ADR-0021](runtime/shell/docs/ARCHITECTURE.md#adr-0021) define the transcript rules.

## Themes

Select a theme in **Appearance**.
On a desktop, right-click **Appearance** to open the theme menu.
For keyboard access, press `Shift+F10` when **Appearance** has focus.
The Shell retains the selection, page and drafts.
Return to **System** to follow the host again.
See [launch options](runtime/shell/README.md#themes-and-geometry) for a session override.

On macOS, the toolbar shares the title bar with the window controls.
Windows and Linux keep their standard title bars.
In **System**, use SF Symbols on macOS when available.
Keep the toolbar opaque if the host requests high contrast or less transparency.
On Android, **System** opens **Appearance** in a MyGo bottom sheet.

| Appearance | Treatment |
| --- | --- |
| System | MyGo host preferences for light and dark colors, accent, contrast and text scale where available |
| Pixel | Zpix, square corners, Pixelarticons, stepped progress, a green selection marker and sampled Onee poses |
| Instrument | Black background, charcoal surfaces, bright readings, Noto Sans SC and Montserrat numerals |
| Border Beam | Instrument colors and a narrow conic gradient along the edge of each surface |
| Liquid Glass | Blue and violet background with the MyGo glass material and a solid alternative for reduced transparency |

Pixel uses the original Zpix v3.2.0 TrueType font for native views and WOFF2 for documents.
Use Regular for Latin, Chinese and digits.
Use size and spacing to show hierarchy.
Keep the files unchanged.
Read the [Zpix notice](runtime/shell/assets/fonts/ZPIX-NOTICE.md) before distribution.
Commercial use requires a separate license.

Onee uses the same expressions in each theme.
Pixel samples each pose on a 24×24 grid.
Border Beam follows the [rotating edge design](https://github.com/Jakubantalik/Libraries.dev/tree/main/packages/border-beam) with a six-second cycle.
Use static edges and poses when the host requests reduced motion.
Stop animation when the window is hidden.

## Interaction

Widgets show readings.
Apps own the detailed views and controls.
Use the Back handle, Escape or gamepad B to return to the source.
Keep direct touch and keyboard input available without the Remote.
Preserve local input authority when a Console drives Hosted Pi.

Use the same Personal Agent controls for voice, text and task replies.
Show actual service state and separate a failed request from an empty conversation.
Keep the composer accessible below the scrolling history.
Use shared controls for generated choices and approvals.
