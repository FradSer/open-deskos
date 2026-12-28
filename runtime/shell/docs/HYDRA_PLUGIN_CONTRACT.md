# Hydra source

The [service declaration](../src/plugins/data-sources.js) registers `odk.source.hydra` on `shell-service`.
The kind is `service`.
The source declares `source.hydra` and `ipc` permissions.
The optional gateway port is `odk:source/device-gateway/v1`.

| Provided port | Value |
| --- | --- |
| `odk:source/hydra/v1` | The source with `snapshot()` and `stop()` |
| `odk:desk-reading/hydra/v1` | The `odk.tile.hydra` reading |
| `odk:plugin-health/odk.source.hydra/v1` | Synchronous health status |

## Telemetry

The default [ESP-NOW source](../src/hydra-espnow.js) uses the selected peer on the Bridge.
The Remote cannot serve as the controller.
A live session requires a working gateway, the selected peer and a valid controller hello within ten seconds.
Changing the association clears prior measurements and invalidates pending control.
`ODK_HYDRA_SOURCE=mqtt` selects the [MQTT source](../src/hydra-mqtt.js).

`odk-hydra-status` returns a local snapshot when the controller is available.
The service can use a validated [display projection](../src/hydra-projection.js) when the local controller is unavailable.
The [data reading](../src/plugins/readings/hydra.js) uses the source snapshot directly.
It reports the greenhouse, plant measurements and their freshness.
The [native plants view](HYDRA_SURFACE_PLUGIN_CONTRACT.md) only displays readings.

## Confirmed desktop control

`odk-hydra-device` delegates requests to `dispatchDevice(event, action)`.
A transport without this method returns `unsupported-transport`.
The ESP-NOW source checks the caller and validates `status`, `bind` and `unbind` requests.
The [control broker](../src/hydra-control-broker.js) checks visibility and controller state.
`prepare-water`, `prepare-stop` and `prepare-plan` create a review.
An empty plan pauses the routine.
Only `confirm` with the current token can submit a reviewed command.
The broker checks the caller, session and expiry.
`cancel` invalidates the review.
A projection cannot grant control.

## Replacement limits

The [reference replacement](../tests/fixtures/hydra-replacement/entry.cjs) exercises MQTT telemetry only.
It does not implement the Devices control method.
[Service tests](../tests/hydra-plugin-parity.test.js) check the common interfaces.
[Broker tests](../tests/hydra-control-broker.test.js) check confirmation.
[ESP-NOW acceptance](HYDRA_ESPNOW.md) covers hardware separately.
