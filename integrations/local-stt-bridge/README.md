# Device-local speech-to-text bridge

The Personal Agent can use `whisper.cpp` or SenseVoiceSmall without cloud speech credentials.
The kiosk user service listens on `127.0.0.1`.
The `/inference` endpoint accepts multipart audio and returns a JSON object with a `text` field.

## Install or update the bridge on the CM5

Get authorization to install the service and transcribe the sample on the device.
Run the script as root.

```sh
bash integrations/local-stt-bridge/scripts/provision-stt-bridge.sh
```

The default command selects the `whisper.cpp` model `base`.
Use `--model small` for the larger Whisper model.
For short Mandarin commands without a vocabulary, use `--model sensevoice`.
Specify the model on each update.
To restore the default, use `--model base`.
The script keeps the other models on disk.

The script checks the SHA-256 digest of the selected file before use.
It builds the specified server revision only if necessary.
It checks the running executable, model and port after each update.
After a restart, it requires a new process before it uploads the sample or confirms the update.
It restarts the service if the server, active settings, or unit options change.
Before sample upload, it checks the health response, the process arguments, and ownership of the loopback socket.
If the sample WAV file exists, the script verifies a [nonempty transcript](features/local-stt-bridge.feature) within 45 seconds.
The sample request bypasses HTTP proxies.

### SenseVoiceSmall on Linux arm64

Use the installed Node executable.
The bridge requires [`import.meta.main`](https://nodejs.org/api/esm.html#importmetamain) from Node 22.18 or Node 24.2 and later.
Run this command from the kiosk account.
It uses the path of the running Node executable.

```sh
sudo env ODK_STT_NODE="$(node -p process.execPath)" bash integrations/local-stt-bridge/scripts/provision-stt-bridge.sh --model sensevoice
```

The installer checks the running executable even when its path stays the same.
Only this selection downloads the [INT8 conversion](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tree/2365baeacb507f821a0c8120fcee3d484dba7a07) and [sherpa-onnx-node 2.0.4](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.4).
The [installer](scripts/prepare-sensevoice.sh) verifies both packages before extraction.
It checks the installed runtime, model and token table on each run.
The files use approximately 270 MiB on disk.
Windows and macOS display clients use the CM5 service without these dependencies.

- [Clear the transcription prompt](#personal-agent-configuration). For a custom vocabulary, use a Whisper model.
- Use `auto`, `zh`, `en`, `ja`, `ko` or `yue`. The bridge rejects other language codes and translation requests.
- Use mono 16 kHz PCM WAV files with 16-bit samples.
  The limits are 60 seconds and 2 MiB per multipart request.
  Include the `Content-Length` header.
- The bridge accepts up to four requests at a time. It skips queued recordings after a client disconnects.
- Use `auto` for mixed languages. The bridge reloads the model when the requested language changes.

[SenseVoiceSmall](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) is by FunAudioLLM / FunASR, Alibaba Group.
See the [FunASR Model License v1.1 and SenseVoiceSmall clarification](https://github.com/QwenAudio/SenseVoice/blob/main/MODEL_LICENSE.md).

## Model selection on CM5

The table shows median request times for eight synthetic Mandarin samples on the RK3588S CPU.
The samples used the Tingting voice and lasted 2.6 to 3.9 seconds.
Each recognizer used four CPU threads.
Peak memory is the maximum resident size of the server process.

| Model | Optional vocabulary | `zh` | `auto` | Peak memory |
|---|---|---:|---:|---:|
| `base` | None | 3.66 s | 6.89 s | 254 MiB |
| `small` | None | 13.61 s | 26.69 s | 649 MiB |
| `small` | Operator vocabulary | 14.23 s | 27.27 s | 665 MiB |
| `sensevoice` | None | 0.158 s | 0.147 s | 452 MiB |

SenseVoiceSmall matched all eight references in both language modes.
It also matched all 16 additional Mandarin and English samples with automatic and explicit language selection.
The comparison used NFKC and lowercase letters.
It ignored punctuation and spaces but preserved Chinese script and number forms.

The 24 automatic requests used 433 MiB at peak.
The same process then handled explicit languages.
The 12 requests that changed language took 2.44 seconds at the median, including the model reload.
A separate 60-second synthetic recording took 4.24 seconds and used 626 MiB at peak.
The server rejected a recording one sample longer.
These measurements used Node 24.24.0 on the CM5 with 16 GiB of memory.

Without vocabulary, both Whisper models missed the Mandarin term for soil moisture at three speech rates.
In each language mode, `base` matched none of the eight reference texts and `small` matched three.
With the test vocabulary, `small` matched all eight reference texts in each language mode.
The vocabulary included separate terms for temperature, humidity, soil, plants, air, timers, and meetings.
The resident has no default vocabulary.
The `large-v3-turbo-q5_0` model exceeded the 45-second deadline in both language modes on CM5.

Four additional Mandarin and English samples used `small` with automatic language identification.
Three transcripts matched without the test vocabulary and all four matched with it.
In a separate intent check, `group/lite` selected the expected label for all 21 distinct Whisper transcripts.
That check used fixed labels and did not execute tools.

Use short commands.
Check the selected vocabulary with additional commands before production use.
These measurements do not predict the accuracy of live microphone input or the response time for long recordings.
The deadline applies to transcription only.

### Replay the synthetic samples

Use the Tingting and Samantha voices on macOS.
Generate the files in a new directory.
The [replay tool](tests/replay-speech.mjs) verifies the SHA-256 digest of each WAV file before upload.

```sh
node integrations/local-stt-bridge/tests/replay-speech.mjs --generate /tmp/odk-speech-samples
```

Copy the files to a temporary directory on the test host.
Use an authorized loopback listener with automatic language identification and no prompt.
Replace the directory and port as necessary.

```sh
node integrations/local-stt-bridge/tests/replay-speech.mjs --replay /tmp/odk-speech-samples 17840
```

The command reports each transcript and fails if any of the 24 normalized texts differ.
Request times include the local `curl` process.
The tool does not test intent recognition or use the microphone.
Remove the temporary sample directories after the test.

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

The [Personal Agent service](../personal-agent/systemd/odk-personal-agent.service) reads `voice-agent.env` during upgrades.
If a current setting is absent, [migration](../personal-agent/src/personal-agent-migration.mjs) can restore a previous cloud URL or vocabulary.
For local transcription without a vocabulary, set these values in `~/.config/odk/perosnal-agent.env` (mode `0600`).

```sh
ODK_PERSONAL_AGENT_STT_PROVIDER=openai
ODK_PERSONAL_AGENT_STT_URL=
ODK_PERSONAL_AGENT_STT_LANGUAGE=auto
ODK_PERSONAL_AGENT_STT_PROMPT=
```

Keep the two empty assignments to override previous values.
Check `runtime.env` for conflicting settings because the service reads it last.
The `openai` setting selects the multipart request format.
The Personal Agent uses `http://127.0.0.1:<ODK_STT_PORT>/inference` without a credential.
Without the port or an explicit URL, it selects the OpenAI cloud endpoint.
An empty or invalid port disables voice input and keeps text input available.
The installation script rejects an invalid port before it changes the device.

The Personal Agent uses automatic language identification and preserves the provider transcript.
See [transcription language and context](../personal-agent/README.md#transcription-language-and-context) for optional language and vocabulary settings.
With `ODK_PERSONAL_AGENT_STT_LANGUAGE=auto`, the client sends `language=auto` on loopback.
Without this field, whisper.cpp uses English and SenseVoiceSmall detects the language.
Local transcription sends `translate=false` to preserve the spoken language.
Use `zh`, not the unsupported locale tag `zh-CN`.

After a settings change, get authorization to restart the Personal Agent.
If the port changed, include the bridge in the restart.

## Notes

- Qwen3-ASR-1.7B RKNN was evaluated and rejected on current CM5 firmware: its
  audio encoder loads, but `language_model.rkllm` requires rknpu driver
  >= 0.9.7 while the shipped kernel carries builtin 0.9.6, and no vendor kernel
  update is available. Revisit after a firmware upgrade.
- The local bridge keeps no conversation state.
