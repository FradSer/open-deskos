# Installed desktop and built-in views

## Built-in views

The [MyGo desk](../internal/desk/view.go) draws the built-in Widgets, Apps, State Bar and Overview.
The [layout](../assets/layout.json) assigns each Widget to a page and an App.
The [App Manager](APP_MANAGER_PLUGIN_CONTRACT.md) controls the foreground App.

The [UI inventory](../internal/desk/control.go) reports each compiled component as a `surface` on `shell-ui`.
The [control service](../src/renderer-management.js) accepts `inventory`, `enable` and `disable`.
The Shell refuses changes to the active or pending App.
These commands change visibility in the current process.
They provide no installation or code replacement operation.

## Appearance

[System](AI_PLUGIN_GUIDE.md#appearance) follows the platform settings.
Pixel uses Zpix and square corners.
The [appearance loader](../src/appearance-plugins.js) accepts color declarations for Pixel, Instrument, Border Beam and Liquid Glass at startup.
The [native theme](../internal/desk/appearance.go) uses the supported color tokens.
An appearance declaration cannot replace a Go view.
[Package documents](USER_APPLICATIONS.md#appearance-theme-tokens-and-fonts) receive the selected theme and its tokens.

## Installed packages

The [package catalog](../src/plugins/desk-runtime.js) runs in `shell-service` as `odk.system.package-catalog`.
It provides `odk:system/package-catalog/v1`.
The `odk.system.user-apps` service uses that catalog.
The Shell reads `odk-user-apps-list` at startup and after `odk-user-apps-changed`.
The [desk](../internal/desk/state.go) discards older list responses.

An installed App has a page ID of `installed:<id>`.
A Widget requires a valid placement on an existing grid page.
The desk sends the logical grid and occupied cells through `odk-user-apps-geometry`.
The visible columns can change with the window width.
The desk returns to Home if the current page disappears.

## Document lifetime

The [document host](../cmd/odk-shell/documents.go) creates a MyGo WebView for each installed document.
The service checks the App ID, revision and frame token for `odk-user-apps-mount`.
The [package server](../internal/packages/server.go) associates the page with its document and message handler.
A ready message completes startup.
Failure or timeout releases the document.
Cleanup detaches the page, destroys the WebView and requests `odk-user-apps-unmount`.

The WebView runs installed package content only.
The native desk owns placement, the page indicator and navigation.
An installed App can request a return through its document handler.
A Widget has no return callback.
[User applications](USER_APPLICATIONS.md) defines package verification, permissions and data access.
