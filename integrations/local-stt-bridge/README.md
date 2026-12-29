# Device-local speech-to-text bridge

The Personal Agent can use a local `whisper.cpp` server without cloud speech credentials.
The kiosk user service listens on `127.0.0.1`.
The `/inference` endpoint accepts multipart audio and returns a JSON object with a `text` field.

## Install or update the bridge on the CM5

Get authorization to install the service and transcribe the sample on the device.
Run the script as root.

```sh
bash integrations/local-stt-bridge/scripts/provision-stt-bridge.sh
```

The default command selects `base`.
For the larger model, add `--model small` to each installation or update command.
To select the default again, use `--model base`.
The script keeps both model files after a change.

The script checks the SHA-256 digest of the selected file before use.
It builds the specified server revision only if necessary.
It checks the active process for the selected model and port, including after an interrupted update.
It restarts the service if the server, active settings, or unit options change.
Before sample upload, it checks the health response, the process arguments, and ownership of the loopback socket.
If the sample WAV file exists, the script verifies a [nonempty transcript](features/local-stt-bridge.feature) within 45 seconds.
The sample request bypasses HTTP proxies.

## Model selection on CM5

The table shows median request times for eight synthetic Mandarin samples on the RK3588S CPU.
The samples used the Tingting voice and lasted 2.6 to 3.9 seconds.
The server used four threads.
Peak memory is the maximum resident size of the server process.

| Model | Optional vocabulary | `zh` | `auto` | Peak memory |
|---|---|---:|---:|---:|
| `base` | None | 3.66 s | 6.89 s | 254 MiB |
| `small` | None | 13.61 s | 26.69 s | 649 MiB |
| `small` | Operator vocabulary | 14.23 s | 27.27 s | 665 MiB |

Without vocabulary, both models missed the Mandarin term for soil moisture at three speech rates.
In each language mode, `base` matched none of the eight reference texts and `small` matched three.
The comparison ignored punctuation, spaces, and letter case but kept differences between Chinese scripts.
With the test vocabulary, `small` matched all eight reference texts in each language mode.
The vocabulary included separate terms for temperature, humidity, soil, plants, air, timers, and meetings.
The resident has no default vocabulary.
The `large-v3-turbo-q5_0` model exceeded the 45-second deadline in both language modes on CM5.

Four additional Mandarin and English samples used `small` with automatic language identification.
Three transcripts matched without the test vocabulary and all four matched with it.
In a separate intent check, `group/lite` selected the expected label for all 21 distinct transcripts across both sample sets.
That check used fixed labels and did not execute tools.

Use short commands.
Check the selected vocabulary with additional commands before production use.
These measurements do not predict the accuracy of live microphone input or the response time for long recordings.
The deadline applies to transcription only.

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

After a port change, get authorization to restart both services.

## Notes

- Qwen3-ASR-1.7B RKNN was evaluated and rejected on current CM5 firmware: its
  audio encoder loads, but `language_model.rkllm` requires rknpu driver
  >= 0.9.7 while the shipped kernel carries builtin 0.9.6, and no vendor kernel
  update is available. Revisit after a firmware upgrade.
- The local bridge keeps no conversation state.
