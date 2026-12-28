# Camera source

The [source declaration](../src/plugins/data-sources.js) registers `odk.source.camera` as a `service` on `shell-service`.
The source requires no other port.
Its permissions are `source.camera` and `ipc`.

| Port | Contract |
| --- | --- |
| `odk:source/camera/v1` | Asynchronous `refresh()` and `stop()`, synchronous `snapshot()` and `status()` |
| `odk:plugin-health/odk.source.camera/v1` | Synchronous health `snapshot()` without capture |

The [composition check](../src/plugins/main-composition.js) also accepts a replacement with only the source port.
The [State Bar and Devices](INPUT_STATUS_SURFACE_PLUGIN_CONTRACT.md#peripherals) use `odk-camera-status`.
This method checks the configured device path and returns only `present` and `capturedAt`.
A path check cannot establish that the camera can supply a frame.
A cached capture time can remain after the device disappears.
The status method never opens the camera or returns an image.
A replacement without this method leaves the status unavailable.

The separate `odk-camera-frame` method waits for a refresh and returns the snapshot.
The native desk never calls it.

## Capture provider

The [camera module](../src/camera-source.js) provides the default source and a separate capture provider.
The `source.camera` capability supplies `options`, `create(options)` and `provider(options)`.
The provider checks the configured device before capture.
The default device is `/dev/odk-p4-camera`.
The default request uses a 1280 by 720 MJPEG frame.
The provider serializes capture with a file lock and removes temporary files after the command.

The default interval between capture attempts is ten seconds.
The source checks the JPEG start marker.
The default size range is 4096 to 524288 bytes.
A live snapshot contains `status`, `frame`, `capturedAt`, `width` and `height`.
The frame is a JPEG data URL.
An unavailable snapshot has a null frame and capture time.
A healthy response describes the cached frame only.

## Resource ownership

The factory registers cleanup before it installs the service handler.
Cancellation clears the frame.
Shutdown waits for active captures and prevents late results from restoring the frame.
[Source checks](../tests/camera-source.test.js) and [replacement checks](../tests/camera-plugin-parity.test.js) use test providers.
Live camera capture requires separate authorization.
