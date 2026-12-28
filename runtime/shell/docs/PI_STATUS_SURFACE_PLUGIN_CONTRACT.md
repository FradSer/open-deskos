# Agent Sessions status and Widget

The [built-in views](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md#built-in-views) use the same [Agent Sessions source](PI_SESSIONS_PLUGIN_CONTRACT.md).
The [desk](../internal/desk/state.go) requests `odk-pi-sessions` every five seconds.
An `odk.app.pi-sessions.completed` notification also requests a scan.

## State Bar

`odk.status.pi-sessions` shows the live count or a dash when a scan fails.
The button appears on desktop windows wider than 680 DIPs.
Find Agent Sessions selects Home and focuses the Widget when no App is open.

## Widget and App

`odk.tile.pi-sessions` displays a count and a working or partial status.
The Widget omits session names and task text.
The [session list](../internal/desk/sessions.go) includes running and settled processes in the Live filter.
It also includes a live, unconfirmed process when `historyOnly` is explicitly false.
The All filter includes saved histories.

`odk.app.pi-sessions` displays the filtered list and [session events](PI_EVENTS_PLUGIN_CONTRACT.md).
Back returns from the event view to the list.
[Native tests](../internal/desk/surface_test.go) check delayed events after a session change.
