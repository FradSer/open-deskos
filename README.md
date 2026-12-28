# Open DeskOS

Open DeskOS is a desk companion. The [MyGo Native UI](https://mygo.run/docs/ui) runs on Linux, Windows x64, macOS and Android.
System follows the host appearance.
Open **Appearance** to select Pixel, Instrument, Border Beam or Liquid Glass.
The CM5/RK3588S Linux panel is the reference host.
Each host and peripheral has separate acceptance results. Direct input works when a link or service is unavailable.

## Start

Use the [Shell toolchain and Linux libraries](runtime/shell/README.md#development).
Run these commands from a desktop checkout.

```sh
cd runtime/shell
pnpm install --frozen-lockfile
pnpm run build
./run.sh --smoke
./run.sh
```

Use `pnpm run preview:home` for sample screens without a desktop session.
See [Android setup](runtime/shell/docs/ANDROID_HOST.md) for APK builds.
See [Windows operations](runtime/shell/docs/WINDOWS_HOST.md) for the PowerShell launcher.

## Documents

| Task | Owner |
| --- | --- |
| Product scope | [Product](PRODUCT.md) |
| Visual rules | [Design](DESIGN.md) |
| Development and writing rules | [Repository guidelines](AGENTS.md) |
| Project inventory, commands, and module boundaries | [Repository projects](docs/MONOREPO.md) |
| Shell development and CM5 operations | [Shell runbook](runtime/shell/README.md) |
| Windows operations | [Windows runbook](runtime/shell/docs/WINDOWS_HOST.md) |
| Runtime terms and boundaries | [Shell context](runtime/shell/CONTEXT.md) |
| Resident agent and its operations | [Personal Agent](integrations/personal-agent/README.md) |
| Remote transport | [Remote Bridge](integrations/remote-bridge/README.md) |
| Touch Remote Control | [S3 Remote](peripherals/esp32-s3-remote/README.md) |
| UVC camera and UAC microphone | [P4 camera](peripherals/esp32-p4-camera/README.md) |
| Speech and account sources | [STT bridge](integrations/local-stt-bridge/README.md), [Futu poller](integrations/futu-poller/README.md) |
| Widget/App development | [Widget skill](.agents/skills/odk-widget/SKILL.md) |
| Optional gateway experiment | [C6/S31 gateway](experiments/cm5-s31-gateway/README.md) |
| Preserved firmware and Apple companion | [P4+C6 research](research/esp32-p4-c6-deskos/README.md) |

Each document owns one subject. Use Git history for past versions.
Historical results do not prove current acceptance.
