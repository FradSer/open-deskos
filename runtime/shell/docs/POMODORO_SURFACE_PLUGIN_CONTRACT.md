# Pomodoro

`odk.tile.pomodoro` and `odk.app.pomodoro` are [built-in views](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md#built-in-views).
Both read the [same timer](../internal/desk/focus.go).
The desk owns the timer for the life of the window.
An App close, page change or service disconnect leaves the session intact.

## Timing

The default focus period is 25 minutes.
The idle timer also offers 15 and 45 minutes.
Start and Resume set a deadline.
Pause retains the remaining seconds.
A timer update uses the deadline to allow for delayed ticks.
Only a completed focus period adds a block and its duration to the totals.

A short break lasts five minutes.
The fourth completed block makes a 15-minute break available.
After completion, the Start button names the next phase.
Skip break starts a focus period.
Reset returns to an idle focus period and retains the totals.

The [native checks](../internal/desk/surface_test.go) exercise pause, resume, completion and the four-block cycle.
The [navigation checks](../internal/desk/view_test.go) cover a running timer after the App closes.
