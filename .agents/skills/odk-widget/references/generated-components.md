# Generated ODK components

Use this kit when an installable Widget or App displays readings or a collection.
Keep the task's data binding, units, and layout in the application draft.
Use the existing package and data contracts in `runtime/shell/docs/USER_APPLICATIONS.md`.
Keep the desktop typography roles in `DESIGN.md` when you customize the components.

## Assemble the package

Write the application draft as HTML.
Put the component marker in its `head`.
Use the Basecoat marker for App controls.
Set the App body background to transparent to keep the Shell material visible.
Use the trend marker only when the data source supplies a time series.

```html
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Readings</title>
  <!-- odk:basecoat -->
  <!-- odk:components -->
  <!-- odk:trend -->
</head>
```

Run the authoring command from the project checkout.

```sh
node .agents/skills/odk-widget/components/inline.cjs /absolute/draft.html /absolute/package/index.html
```

The command writes the exact standalone package HTML.
It keeps the installed HTML within the 256 KiB limit.
Keep the source draft separate from its assembled output.
Run the desk readability check in `runtime/shell/docs/USER_APPLICATIONS.md` on the generated `index.html`.

The Pixel theme supplies the background texture and graphic filter.
The trend component gives the theme the plot bounds.
Use the appearance contract in `runtime/shell/docs/USER_APPLICATIONS.md` for other graphics.
Keep labels and controls outside the filter.

## Show a reading

Put `data-odk-widget` on the full Widget content root to apply the four desk insets in `DESIGN.md`.
Keep the title, reading, and footer inside that root. The root supplies the padding for nested reading components.
Place the measurement time after the details.
Use one primary metric and enough supporting values to answer the owner's question.
The Widget root sizes its heading up to 26 pixels and its primary metric up to 72 pixels.
Use `data-odk-meta` for a short footer such as the measurement unit.

```html
<main id="reading" data-odk-reading data-odk-widget>
  <h1>Readings</h1>
  <p data-odk-status role="status">Loading…</p>
  <div data-odk-detail hidden>
    <span data-odk-metric="total" data-odk-primary></span>
  </div>
  <time data-odk-measured hidden></time>
</main>
```

Call `odkComponents.reading(root)` after the markup loads.
Pass `{state, values, measuredAt}` to `set` after each data read.
Use scalar display values keyed by their `data-odk-metric` names.
Use the source time in Unix milliseconds or ISO format.
Pass the actual nonlive state when access or data is unavailable.
The component removes old metric values and time when the reading becomes nonlive.
For signed values, set `data-odk-tone` to `positive` for gains or `negative` for losses.
Keep the plus and minus signs visible.
Remove the attribute for zero or unavailable values.
Place supporting rows inside `data-odk-detail`.
Use `data-odk-widget-rows` on the list and `data-odk-widget-row` on each three-column row.
Keep the most important rows first.
The compact layout stacks the first cell and shows up to two rows.
Clear row content when the reading becomes nonlive.
For Futu holdings, follow the display reading in `runtime/shell/docs/USER_APPLICATIONS.md`.

## Show a collection or trend

Use `data-odk-app` on the App's main content for its title, body, and control sizes.
Mount the collection with `odkComponents.table(root, {label, columns, searchKeys, defaultSort})`.
Give each column a `key`, `label`, and `type` of `text` or `number`.
Use an optional `format` callback to preserve units.
Set `priority` from 1 to 3 for compact layout.
Use a configured column key and `asc` or `desc` for the default sort direction.
Pass rows to `setRows`.
Call `clear` when data becomes nonlive.
Call `dispose` when the frame closes.

Mount the chart with `odkTrend.mount(root, {label, formatValue})`.
Use the optional `formatAxisValue` callback for short vertical axis labels.
Keep the complete value in the text summary.
Pass ordered `{at, value}` points to `set`.
Use actual Unix millisecond timestamps and finite values.
Call `clear` when the data becomes nonlive.
Call `dispose` when the frame closes.
The chart supplies a text value when a plot cannot render.
Keep a readable summary or table for the chart's data.

The bundled assets use [Basecoat](https://basecoatui.com/installation/) and [uPlot](https://github.com/leeoniya/uPlot).
The [vendor manifest](../components/assets/vendor-manifest.json) records versions, licenses, and hashes.

## Check the installed result

Follow the generation quality guide in `runtime/shell/docs/USER_APPLICATIONS.md`.
Check controls with the keyboard in the installed frame.
Check populated and narrow layouts, data updates, and source loss.
Verify that source loss removes old rows, numbers, timestamps, and charts.
