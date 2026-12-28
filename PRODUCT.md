# Product

<!-- impeccable:product-schema 1 -->

## Platform

The MyGo Display Shell runs on Linux, Windows x64, macOS and Android.
The default appearance follows the host.
Users can select Pixel, Instrument, Border Beam or Liquid Glass.
The [Android host](runtime/shell/docs/ANDROID_HOST.md) shares the desk and Personal Agent views.
It receives Agent state from CM5 and supports local timer and calendar views.
CM5/RK3588S Linux is the reference Shell Host. Windows on ARM is unsupported.
Each host has separate capability and device acceptance results. Report missing capabilities as unavailable.

## Users

Personal developers and knowledge workers use a fixed desk display.
They read desk state from known sources, then open a view through touch, keyboard, or an accepted Remote Control.
A paired Console can drive a Hosted Pi session. Its control credentials are separate from report credentials.
The desk identifies that Console. Local input keeps authority.

## Product Purpose

Show known desk state. Make the available action clear. Keep a reliable way back.
The Shell remains useful when peripherals, providers, or experimental services fail. It does not require a Mac or Apple companion.

## Active Architecture

| Component | Responsibility |
| --- | --- |
| Shared Display Shell | MyGo interface, direct input, local readings and application control |
| Personal Agent | CM5 resident agent. Windows and Android display state and relay input. See [Shell context](runtime/shell/CONTEXT.md) |
| Hosted Pi / Open DeskOS Link | Host sessions and attribute Console control; local input keeps authority |
| ESP32-S3 Remote / Remote Bridge | Touch Remote Control and its transport |
| ESP32-P4 SC2336 Camera | Generic UVC webcam and UAC microphone; no recognition, expression analysis, or identity storage |
| Pluggable peripherals / C6 Gateway | Accepted development direction: host-owned device access, firmware development, and Widget/App interaction; NanoC6 provides the first USB-to-ESP-NOW gateway target |
| Local user Widgets/Apps | Isolated desktop HTML packages with independent verification, installation, update, rollback and removal |
| Generated plugins | Target design: one user-facing composition of verified HTML, independent Services, and declared data; see [ADR-0041](runtime/shell/docs/ARCHITECTURE.md#adr-0041) |

The S3 Remote and P4 Camera are CM5 components with separate hardware gates. Neither blocks base-shell operation.
Pluggable peripherals have separate host, firmware, radio, and application acceptance gates.
The [C6 Gateway contract](runtime/shell/docs/C6-GATEWAY.md) defines the target design, implementation stages, and current evidence.
The [Shell runbook](runtime/shell/README.md) and [Windows runbook](runtime/shell/docs/WINDOWS_HOST.md) define current host support.

## Preserved Research

[P4+C6 research](research/esp32-p4-c6-deskos/README.md) retains firmware, board variants, the simulator, and the Apple USB companion.
Its documents support reproduction. They do not define active requirements, startup, UI parity, or release gates.

## Brand Commitments

calm / precise / companion

The semantic palette and interaction rules are owned by [DESIGN.md](DESIGN.md).

## Product Principles

1. **Host ownership.** Shell services live on each Shell Host. CM5 owns shared Personal Agent inference and state.
2. **Truth before detail.** Show local or provider-sourced facts with provenance; never invent personal activity, health, calendar, or usage data.
3. **Independent peripheral gates.** Missing S3 or P4 hardware cannot block touch and keyboard.
4. **Explicit peripheral selection.** Pluggable ESP32 devices are part of the product direction. Device access and firmware installation require explicit selection.
5. **Research stays historical.** Preserve experiments without inheriting their product constraints.
6. **Escape is guaranteed.** Back restores the source context; direct input survives unavailable links.
7. **Bounded user packages.** Verified HTML Widgets/Apps have no direct network access and cannot start background processes. HTML verification grants no Service execution, secret access, or destination access. A separate Service revision requires operator-approved execution and private bindings. This design grants no marketplace or native extension capability. [ADR-0041](runtime/shell/docs/ARCHITECTURE.md#adr-0041) defines the target and implementation gates.
8. **One peripheral model.** Direct USB devices and devices behind a gateway use host-owned adapters. Widgets display state; Apps request declared actions.
