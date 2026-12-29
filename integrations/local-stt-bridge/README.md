# Device-local speech-to-text bridge

Loopback-only transcription for the resident Personal Agent, so voice commands work without cloud STT credentials.
A statically linked `whisper.cpp` server (`ggml-base`) listens on `127.0.0.1` (`ODK_STT_PORT`, default `17840`) as a kiosk-user service and answers OpenAI-style multipart uploads at `/inference` with `{"text": "..."}`.

## Install or update the bridge on the CM5

Get authorization to install the service and transcribe the sample on the device.
Run the script as root.

```sh
bash integrations/local-stt-bridge/scripts/provision-stt-bridge.sh
```

The script builds the server if the installed revision differs from the specified revision.
It checks the source revision before the build.
It verifies the checksum of a new model and keeps an installed model.
It installs `systemd/odk-stt-bridge.service` for the kiosk user.
It restarts the service after it replaces the server.
It checks `/health` and loopback-only binding.
If the sample WAV file exists, the script checks the transcript against `features/local-stt-bridge.feature`.

## Personal Agent configuration

Only the bridge service has a default port of `17840`.
To use the bridge with the Personal Agent, set the port in `~/.config/odk/runtime.env` (mode `0600`).

```sh
ODK_STT_PORT=17840
```

Use one to five decimal digits for a port from `1` to `65535`.
For a different port, also pass `ODK_STT_PORT` to the installation script.
The script reads its own environment.
Both services read `runtime.env` when they start.

Keep the default `openai` provider.
Leave `ODK_PERSONAL_AGENT_STT_URL` unset.
The Personal Agent uses `http://127.0.0.1:<ODK_STT_PORT>/inference` without a credential.
Without the port or an explicit URL, it selects the OpenAI cloud endpoint.
An empty or invalid port disables voice input and keeps text input available.
The installation script rejects an invalid port before it changes the device.

The Personal Agent uses automatic language identification and preserves the provider transcript.
See [transcription language and context](../personal-agent/README.md#transcription-language-and-context) for optional language and vocabulary settings.
For this loopback `/inference` endpoint, `ODK_PERSONAL_AGENT_STT_LANGUAGE=auto` sends `language=auto` explicitly because omitting it uses whisper.cpp's English default.
Local transcription sends `translate=false`; it must not translate English words into another language.
Use `zh`, not the unsupported locale tag `zh-CN`.

These changes correct request semantics and output script, not proven model accuracy.
Compare actual Chinese/English commands before upgrading the model or claiming improved recognition.

After a port change, get authorization to restart both services.

## Notes

- Qwen3-ASR-1.7B RKNN was evaluated and rejected on current CM5 firmware: its
  audio encoder loads, but `language_model.rkllm` requires rknpu driver
  >= 0.9.7 while the shipped kernel carries builtin 0.9.6, and no vendor kernel
  update is available. Revisit after a firmware upgrade.
- `whisper.cpp` base on RK3588 CPU transcribes faster than realtime
  (~6 s wall for ~11 s of audio including model load), inside the voice
  agent's 45 s transcription deadline.
- The bridge holds no conversation state and never leaves the device. Keep the
  model audible-quality expectations at short-command level; upgrade to a larger
  `ggml` model only after measuring the deadline on real command audio.
