# AI usage and quotas

`odk.tile.quota` and `odk.app.quota` are [built-in views](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md#built-in-views).
`odk.page.quota` identifies the [Open DeskOS Data reading](QUOTA_PLUGIN_CONTRACT.md).

## Consumer and rendering

The [desk](../internal/desk/state.go) calls `odk-opencode-go-status` at startup and every 60 seconds.
A notification requests an ordinary read.
Refresh quotas requests `force: true`.

The [native view](../internal/desk/quota.go) retains the provider, account, plan and groups.
Each meter shows the remaining percentage for one window.
A value of zero means that the window is exhausted.
Missing, invalid and out-of-range values have no meter.
Codex Pro omits short windows.
Antigravity shows an unavailable value for each missing short or weekly window.

The Widget prefers a weekly allowance.
Within the same horizon, the smaller remaining value takes precedence.
Accounts with errors or no usable value cannot supply the Widget meter.
The App shows account errors without exposing the provider error text.

## Rotation

The Widget rotates usable accounts after six seconds of visible time.
Hover, focus, a hidden window and reduced motion suspend rotation.
The active account key keeps its reading with the correct account when the order changes.

[Native tests](../internal/desk/surface_test.go) cover rotation, missing windows, exhausted allowances and account errors.
