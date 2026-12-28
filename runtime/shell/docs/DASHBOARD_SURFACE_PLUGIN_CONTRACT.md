# Overview

`odk.page.dashboard` identifies the [built-in Overview](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md#built-in-views).
The [desk](../internal/desk/view.go) keeps it above the page grid.
A horizontal page change leaves the Overview in place.
The date comes from the local clock.

## Briefing

The Shell requests `odk-personal-agent-status` when the service becomes ready.
Later status events take precedence over a pending startup response.
The [briefing parser](../src/home-briefing-frame.js) validates the items and their source references.
The [desk state](../internal/desk/state.go) retains the briefing separately from the conversation.

The Overview displays the item text in order.
Waiting, empty, unavailable and previous readings have separate labels.
If the service disconnects, the desk marks retained items as stale.
Without retained items, it shows an unavailable state.
A disabled Overview leaves the Personal Agent and the page grid available.

The Overview cannot run a provider query or submit an Agent action.
[Home tests](../internal/desk/view_test.go) exercise the native layout with sample data.
