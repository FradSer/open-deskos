# Hydra plants

`odk.tile.hydra` and `odk.app.hydra` are [built-in views](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md#built-in-views).
The [Hydra source](HYDRA_PLUGIN_CONTRACT.md) supplies the readings.
A source replacement cannot change the controls or the layout.

## Telemetry

The [desk](../internal/desk/state.go) calls `odk-hydra-status` every five seconds and after a reading notification.
The Widget shows the environment and up to two plants.
The App shows all reported plants and a Refresh button.
Both [views](../internal/desk/readings.go) distinguish missing measurements from zero.

The connection, controller, plant and soil have separate status fields.
An offline plant shows Offline.
A missing controller link or old node report marks the soil reading as stale.
The Watering indicator requires a connected source, an online controller and a current report from an online plant.
An old soil measurement can coexist with a current pump signal.

## Device control

The plants view has no command buttons.
Among built-in views, only [Devices](../internal/desk/devices.go) requests controller association or a control review.
The panel cancels the review when the owner leaves the active window or opens Appearance.
A displayed reading gives no authority to operate a pump.

[Display tests](../internal/desk/surface_test.go) check stale readings and controller disconnects.
[Device tests](../internal/desk/devices_test.go) use synthetic responses for review, confirmation, cancellation and expiry.
