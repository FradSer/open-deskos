# Separate generation and Jev endpoints

## Purpose

The Personal Agent uses the Pi model runtime for dialogue, generation, and typed judgments.
An operator can send generation and Jev requests to different endpoints.
A model gateway owns upstream authentication, account selection, and failover.

For OpenCode Zen, set `ODK_JEV_PROVIDER=opencode` and `ODK_JEV_MODEL=jev-free`.
The client maps `jev-free` to the Pi model `jev-1.13-free`.
`opencode-zen` and `zen` are aliases for `opencode`.
`ODK_JEV_BASE_URL` changes the selected classifier address without changing the generation model.
The configured endpoint must implement the System One protocol used by Pi.
The gateway must provide its own routing and account management.
The selected Pi provider supplies credentials and headers to the custom address.
If authentication supplies a different address, the client rejects that configuration.
Remote custom addresses require HTTPS. Local loopback addresses can use HTTP.
This project has not established System One support for every gateway.

## Overview uses generation only

Overview obtains candidate facts from the current local source declarations.
The host sends anonymous source and service identifiers to the generation model.
It replaces free text with a fixed marker and groups numeric values into ranges.
The model still receives categories, state words, length ranges, and request timing.
These signals can disclose information and do not make a request anonymous.
Overview makes no Jev classification request.
Jev can evaluate saved Intent conditions and requested changes.
Those consumers keep their own data and failure contracts.

The generation model returns finite selectors and cannot insert display text.
The model selects which facts to group and display within 240 characters.
An empty or partial selection is valid.
The host can add only eligible facts that the owner explicitly pinned.
The host binds the selected facts to current local source templates.
The source remains responsible for the accuracy of each fact.

After a generation failure, Home checks current readings again.
Only compatible earlier selections and permitted owner pins can supply facts.
A failed inventory check clears unverifiable facts.
Home reports an error with a zero success timestamp.
Cancellation prevents late publication.

## Evidence and limits

Synthetic tests cover source binding, data minimization, batching, cancellation, and recovery.
Provider tests use isolated credentials and a stub transport.
The Shell rendering test uses synthetic data in four themes and three viewport sizes.
A prior synthetic request received an OpenCode Zen `jev-1.13-free` response.
That request does not establish production ranking quality, calibration, or gateway compatibility.
Device acceptance and deployment require separate authorization and checks.

See [ADR-0039](../../../runtime/shell/docs/ARCHITECTURE.md#adr-0039) for the separate endpoint decision.
See [Agent Home scenarios](../../../runtime/shell/tests/features/agent-home.feature) for the behavior cases.
