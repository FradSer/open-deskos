# Weather source

The [service declaration](../src/plugins/data-sources.js) registers `odk.source.weather` on `shell-service`.
The kind is `service`.
The permissions are `source.weather` and `ipc`.
The source requires no other port.

| Provided port | Value |
| --- | --- |
| `odk:source/weather/v1` | `refresh(options)`, `snapshot()`, `configured` and `stop()` |
| `odk:desk-reading/weather/v1` | The `odk.tile.weather` reading |
| `odk:plugin-health/odk.source.weather/v1` | Synchronous health status |

## Location and refresh

The [source](../src/weather-source.js) accepts coordinates from its options or `ODK_WEATHER_LAT` and `ODK_WEATHER_LON`.
A valid configured location takes precedence.
Without a configured location, the source can use the device location provider.
Explicit coordinate options prevent that fallback.
`ODK_WEATHER_PLACE` can supply the location label.

The `odk-weather-status` handler calls `refresh({ force })` for the [native Weather view](WEATHER_SURFACE_PLUGIN_CONTRACT.md).
Concurrent requests for the same location share an active read.
The default refresh interval is ten minutes.
A forced request bypasses the freshness check.
The default provider timeout is eight seconds.

## Readings and cleanup

The source can restore a matching cached reading as stale.
A successful read supplies the current weather, daily range and available forecast.
A failed request keeps a previous measurement as stale or reports the source as unavailable.
The [data reading](../src/plugins/readings/weather.js) exposes the place, condition, temperature, daily extremes and measurement time.
Health checks use the current snapshot without a provider request.

The source cancels active work and waits for refreshes during shutdown.
[Source tests](../tests/weather-source.test.js) cover provider and cache behavior.
[Replacement tests](../tests/weather-plugin-parity.test.js) exercise the service interfaces.
A service replacement leaves the native views unchanged.
