# WeRead

`odk.tile.weread` and `odk.app.weread` are [built-in views](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md#built-in-views).
The [WeRead source](WEREAD_PLUGIN_CONTRACT.md) selects the highlight and supplies its metadata.

## Reading a highlight

The [desk](../internal/desk/state.go) requests `odk-weread-highlight` every 60 seconds.
A change to `odk.tile.weread.latest` also requests a refresh.
The desk uses the provider response for the Widget and the App.
The separate latest-highlight reading has no dedicated Widget.

The [Widget](../internal/desk/readings.go) fits the excerpt to the available area.
The App lets the owner scroll and select the excerpt.
Activating the reading requests another highlight unless a selection or a pending request prevents it.
The title, author and date appear when available.
A missing or invalid cover leaves the text available.
The view decodes inline cover data locally.

[Native tests](../internal/desk/surface_test.go) verify that invalid cover data cannot hide the book or its excerpt.
