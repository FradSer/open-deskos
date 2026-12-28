# Weather

`odk.tile.weather` and `odk.app.weather` are [built-in views](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md#built-in-views).
The [Weather source](WEATHER_PLUGIN_CONTRACT.md) resolves the location and obtains the reading.
The native view does not request coordinates or contact a provider.

## Display and refresh behavior

The [desk](../internal/desk/state.go) calls `odk-weather-status` at startup and every 60 seconds.
A data notification requests an ordinary read.
Refresh sends `force: true`.
The desk merges repeated refresh requests while an earlier request is active.
A reply from an earlier service connection cannot replace the current state.

The [Widget](../internal/desk/readings.go) shows the location, temperature, condition and daily range.
A stale reading keeps the previous values and shows a warning.
The App adds the forecast dates, conditions, ranges and available update time.
If the response has no forecast, the App retains the daily range.
Zero degrees is a valid temperature.

[Native tests](../internal/desk/surface_test.go) cover zero, stale readings, delayed replies and a daily range without forecast dates.
