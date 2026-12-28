# State Bar connections and input

The [State Bar](../internal/desk/view.go) contains independently controlled [built-in views](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md#built-in-views).
A visibility change leaves the input and network services active.

## Connection

`odk.status.connection` displays the network state from `Desk.NetAvailable`.
It appears when the window is wider than 460 DIPs.
A connected network gives no assurance that the Personal Agent, Link or Remote is ready.

## Peripherals

On desktop windows wider than 420 DIPs, `odk.status.peripherals` opens [Devices](../internal/desk/devices.go).
Its icons and accessible description reflect the Remote link and P4 camera.
The Remote reports USB, wireless, synchronizing or disconnected through `odk-remote-link-state`.
The NanoC6 gateway reports its S3 association separately.

The [desk](../internal/desk/state.go) requests [camera status](CAMERA_PLUGIN_CONTRACT.md) every 15 seconds.
Opening or refreshing Devices also requests status.
Detection and the last cached frame time are separate.
Neither the State Bar nor Devices requests capture.
[Peripheral tests](../internal/desk/peripherals_test.go) use synthetic responses.

## Gamepad

`odk.status.gamepad` displays the connected controller indicator.
The [desktop input adapter](../internal/desk/gamepads.go) reads the first connected controller that MyGo can read.
It stops polling while the window is inactive or hidden.
A new controller or resumed window establishes the current button states before it accepts a press.

| Control | Action |
| --- | --- |
| Directional pad | Move focus or change the current page |
| South | Focus or activate a control |
| East or Back | Cancel or return |
| Left and right shoulders | Previous and next page |
| North | Request the Personal Agent microphone |

Only direction buttons repeat.
The initial delay is 450 milliseconds.
The repeat interval is 130 milliseconds.
[Navigation](../internal/desk/navigation.go) reserves text and menu input for the active control.
Back can clear focus or close Appearance.
The microphone button can still finish an active recording.

## Direct input

The keyboard and touch controls work without a gamepad or Remote.
On the grid, Left and Right change pages.
Home and End select the first and last page.
Escape requests Back.

The [gesture handler](../internal/desk/gestures.go) accepts horizontal swipes on the grid or page indicator.
Vertical scrolling stays with the content.
The App handle accepts a tap or an upward swipe.
A two-finger pinch inside the App also requests Back.
Windows requires individual touch contacts for a pinch because a scale event can also indicate Ctrl and wheel input.

## Evidence and limits

[Controller tests](../internal/desk/gamepads_test.go) use synthetic button states.
[Input tests](../internal/desk/input_test.go) exercise focus, navigation and inactive windows.
[Gesture tests](../internal/desk/gestures_test.go) cover cancellation and release.
These tests cannot verify controller hardware, physical touch or operating system permissions.
