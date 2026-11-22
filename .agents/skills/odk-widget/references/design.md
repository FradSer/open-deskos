# Widget and App design

Read this during implementation. Product requirements belong to `PRODUCT.md`, `DESIGN.md`, and `runtime/shell/CONTEXT.md`.

## Information and layout

Define each reading's source, unit, scope, measurement time, and availability.
Preserve these distinctions during responsive changes.
Rank the primary answer, supporting readings, and metadata before choosing their visual roles.
Preserve this order through theme overrides and responsive rules.
Reduce supporting emphasis before reducing the primary reading when space is limited.
Keep the primary reading's share of its own lane across Cell sizes and themes.
Size a reading by that lane and by the width its value needs; a longer value steps down for its own glyphs only.
Keep each reading above its readability floor.
When the primary reading is unavailable, show that state instead of promoting a supporting value as its substitute.
Never replace missing evidence with a plausible value.
Trace defects through parents, shared styles, component constraints, and content before adjusting a local property.
Compare user-approved neighboring surfaces in their actual composition.
Treat minimum sizes as safeguards, not visual targets.

Before creation or redesign, record a short contract in the existing task or feature file.
Include source authority, units, freshness, unavailable states, plugin identity, App entry, lifecycle, layout, and recovery.
State the measured Cell, theme, heading choice, icon choice, and required verification evidence.
For composition changes, record the latest accepted constraints for each affected visual role.
Distinguish fixed spans, aspect ratios, page membership, outer margins, and internal gaps.
Replace superseded constraints when the user changes them.
Keep surface-specific sizes and treatments out of unrelated Widgets.
Derive the canvas from those constraints and the available pane dimensions.
Check the complete composition before adjusting individual components.
Tests establish constraints and behavior; user feedback establishes subjective acceptance.
After a rejected redesign, restore the latest accepted composition before making further changes.
Compare revisions with the same content, Cell, and theme.

Widgets adapt to their measured Cell, not a host name or window width.
Use container queries and content-driven composition.
Honor Minimum Readable Cell and supported spans.
Keep essential content readable in compact cells.
Scroll pages rather than shrink content.
Keep DOM reading order consistent with visual order.
Use logical properties for direction-aware alignment.
Group content with space before adding borders or nested surfaces.
Center primary readings independently of headers and status badges.
Anchor useful headings at the shared top inset; center the reading within the remaining space.
Choose headings per surface rather than adding them to every Widget.
A provider name can identify a quota reading; a year percentage can explain itself.
Keep an accessible App name when omitting a visible heading.
Keep the full-card App entry without navigation arrows, launch cues, or opening instructions.
Show source states in Widgets; put connection and recovery instructions in the App.
Remove the unused header slot instead of hiding text inside reserved space.
Keep counts, status capsules, and their summaries together.
Check their gaps and containment across Cell sizes before increasing display numerals.
Stack metric labels above the value and unit.

## Spacing between groups

Keep related items close. Use more space between groups than between items in a group.
Keep a label with its reading or control. Give the primary reading a clear gap before the supporting rows.
On an App with a table, keep search with the results. Separate the search field and table header.
Use the project spacing scale. Adjust the gap in the container that owns the group.
Use more space at reference sizes when the content fits. At compact sizes, reduce gaps or reflow content first.
Keep the required insets, type sizes, control targets, and reading order.

Use [spacing verification](verification.md#spacing-verification) to check the result.

## Typography, color, and copy

Use the current project fonts, semantic tokens, and theme rules.
Apply the accepted type scale to prose, generated primitives, code, labels, and actions within the affected surface.
Keep primary readings and actionable states at least 14px in `secondary-strong` or brighter.
Keep supporting text at least 12px.
Reserve 12px `secondary` for captions without data.
Use tabular numerals for changing values.
Montserrat display numerals may use `letter-spacing: -0.02em`.
Reset Pixel/Zpix tracking to `normal`.
Check actual font support before using OpenType features.
Keep CJK, long words, signs, units, and multi-digit values readable.
Provide access to full values when truncation is necessary.

Use semantic color for state.
Use the selected theme material and its semantic palette.
The baseline uses black/charcoal, transparent rows, and structural outlines.
Liquid Glass keeps its accepted material and a readable fallback.
Avoid unrelated decorative glow, tint, and competing surface treatments.
Measure rendered contrast, including opacity and backgrounds.
Normal text requires 4.5:1 contrast; large text and essential control graphics require 3:1.
Keep a label or icon when color communicates meaning.
Use the same term for the same state.
Name the actual failure; expose its recovery action on the interactive surface.
Distinguish empty, unconfigured, unauthorized, unavailable, stale, malformed, and failed states.

## Surface-family consistency

Define the material family across cards, action controls, fields, and composite inputs when changing a theme.
Use shared semantic tokens and the existing appearance owner.
Keep border, fill, reflection, and corner treatment consistent with each component's role.
Assign one frame owner to composite inputs and transparent hit targets.
Check parent transparency and child fills independently.
Keep text links readable without adding a card around each link.
Preserve recording, error, selected, disabled, and focus meaning when replacing control fills.
Bound expensive material surfaces; use the shared static treatment where another rendered surface adds no useful effect.
Keep opaque, readable controls when accessibility preferences suppress transparency.

## Generated content

Use one presentation contract for normal replies, proactive suggestions, and their retained history.
Keep each path's source validation and permitted actions explicit.
Keep fact freshness, message relevance, and action eligibility distinct.
Choose shared primitives from the user's task and available facts.
Do not force every message into the same component count or sequence.
Remove repeated explanations before removing useful comparisons, source values, units, or qualifications.
Keep transport and tree limits separate from editorial guidance.
Distinguish read-only alternatives from executable steps under the owning feature contract.
Keep layout choices separate from backend action authority.
Apply the surface's alignment, typography, and code treatment to generated content and fallback prose.

## Controls and motion

Use native controls with accessible names and associated labels.
Provide visible focus and complete keyboard operation.
Restore focus after dialogs and disclosures.
Keep logical tab order without positive `tabindex`.
Use 44px touch targets where possible.
Expose validation errors through the field's programmatic description.
Use stable live regions for meaningful state changes.
Keep rapidly changing counters outside atomic live regions.
Honor `prefers-reduced-motion`.
Keep state understandable without animation.
Avoid continuous decorative animation.
Clean up subscriptions, listeners, animation frames, and resources outside the scoped context.

## Icons

Choose an icon only when it aids recognition or communicates state.
Do not prefix every heading with an icon.
Preserve an accepted meaningful icon unless the user changes that requirement.
Use upstream Pixelarticons artwork for Pixel icons.
Preserve MIT attribution: Copyright (c) 2019 Gerrit Halfmann.
Do not use handmade approximations, another pixel set, raster icons, or stroked fallbacks.
Built-ins author Tabler outline paths in `svg[data-tabler="<name>"]` with `viewBox="0 0 24 24"`.
Register the unmodified Pixelarticons counterpart in `runtime/shell/src/renderer/icons/pixelarticons.js`.
`core/icons.js` performs the theme swap.
Missing mappings fail `tests/pixel-icons.test.js`.
Use an established upstream-artwork composite/`-off` pattern when no direct match exists.
Record its source in `src/renderer/icons/PIXELARTICONS-NOTICE.md`.
Installable packages embed their paths and notices.
They switch at `html[data-theme="pixel"]`; Shell icon paths are unavailable inside their frame.

## Implementation patterns

Register built-in `kind`, composition scripts, and layout placement.
Use scoped styles, `ctx.onTick`, and context-owned subscriptions.
Normalize, bound, and cache provider data in main.
Expose narrow main/preload interfaces.
Use `textContent` for untrusted strings.
Main validates remote images before passing bounded safe assets or data URLs.
Preserve required source images through live, retained-cache, and recovery paths.
Apply theme media treatment to the element that paints the image.

Use existing plugin implementations as examples:

| Need | Example | Required distinction |
| --- | --- | --- |
| Retained design examples | Chatbot (`message` icon), Settings (`settings` icon) | Keep each name and icon; show `Pending` and `Integration not available`; add no controls. These examples do not describe packaged Widgets. |
| Focus timer | `plugins/pomodoro.js` | Keep the dial and its countdown as the whole reading; state words only for what the dial cannot show; controls belong to the App |
| Provider allowance | `plugins/quota-page.js` | Use the actual provider name; preserve unknown readings |
| Current weather | `plugins/weather.js` | Make current temperature dominant; keep the daily high and low as supporting readings |
| Session summary | `plugins/pi-sessions.js` | Keep count, status capsule, and Idle count; retain the accessible App entry |
| Progress | `plugins/year.js` | Rounded text and precise meter; text carries accessible meaning |
| Telemetry | `plugins/hydra.js` | Mount a truthful null snapshot; preserve independent cell failures |

Trace registered alternate surfaces before changing a shared visual contract.
Update affected static markup and harness assertions together.
Keep behavior-owning replacements independent; do not delegate to the default mount.
Confirm that each example still exists before copying it.
Do not restore retired surfaces through outdated examples.
When alternatives are requested, vary a named structural dimension.
Keep each alternative functional and compare it against the same requirements.
Remove the temporary variant selector after selection.
Explain ownership, data flow, layout, tokens, and effects from source evidence when explanation is requested.
