# Configuration inventory

This file lists environment variables read by the Shell and integrations. Update it when you add or change a variable. `tests/config-inventory.test.js` checks names and consumer paths.

## Layers and rules

| Layer | Values | Source |
| --- | --- | --- |
| L2 install | Release defaults, unit templates and updater transaction paths | Release templates and install scripts |
| L3 device | Host paths, endpoints and credentials that a release cannot select | Host environment/JSON files, mode `0600` |
| Test | Overrides used only by tests | Test process environment |

- The resource owner declares its port or socket. Clients read that declaration or the published endpoint. The STT bridge declares `ODK_STT_PORT`; Personal Agent derives its loopback endpoint.
- The Hosted Pi daemon checks project admission once. Clients reject invalid transport paths; they do not copy the daemon root policy.
- Do not copy release defaults into device files. Remove a setting that only repeats the code default.
- Installers generate personal-agent, pi-tasks, remote-bridge and odk-link units from release templates.
- Use one source per setting. Keep permanent settings in environment files. A temporary systemd drop-in overrides `EnvironmentFile=`; remove it after use.
- Use `ODK_` for new variables. Keep existing `ODK_` names unchanged.

## Inventory

A `sensitive` value is a credential or credential path. Keep it in a mode-`0600` file. Do not put it in units, source or logs. Consumers are repository-relative paths. External tools run outside the bundled runtime.

| Variable | Layer | Owner | Consumer | Default | Purpose |
| --- | --- | --- | --- | --- | --- |
| `ALIYUNCS_TOKEN` | L3 device (sensitive) | personal-agent.env | integrations/personal-agent/src/transcribe.mjs | — | DashScope bearer credential. Only the aliyun provider reads it. OpenAI uses ODK_PERSONAL_AGENT_STT_KEY_FILE. |
| `DISPLAY` | Environment | Graphical session | runtime/shell/scripts/start-kiosk.sh | — | The graphical session imports this value into the user systemd environment. |
| `DOCKER_HOST` | External tool | Operator Docker context | integrations/service-runtime/odk_service_runtime/builder.py | Current Docker context | Select the local Unix Docker daemon for template builds. Remote transports are refused. |
| `GOOS` | Build | Development host | runtime/shell/scripts/build-shell.mjs | Host OS | Select the target operating system for the Go executable. |
| `FUTU_HOST` | L3 device | Private operator binding | integrations/futu-poller/poller.py | Unset (required) | The gateway requires an explicit address before SDK startup. |
| `ODK_FUTU_DISPLAY_GRANTS_FILE` | L3 device | Shell operator | runtime/shell/src/user-app-system.js | Unset | Select a [private grant file](USER_APPLICATIONS.md#futu-display-reading) for exact package revision access to Futu prices and ratios. |
| `FUTU_INTERVAL` | External tool | External consumer integrations/futu-poller/poller.py | integrations/futu-poller/poller.py | 60 | Poll interval in seconds. |
| `FUTU_PORT` | External tool | External consumer integrations/futu-poller/poller.py | integrations/futu-poller/poller.py | 11111 | Futu gateway port. |
| `FUTU_RSA_FILE` | External tool (sensitive) | External consumer integrations/futu-poller/poller.py | integrations/futu-poller/poller.py | — | Path to the gateway RSA private key copy. |
| `FUTU_TRADE_PWD` | External tool (sensitive) | External consumer integrations/futu-poller/poller.py | integrations/futu-poller/poller.py | — | Trade unlock password. |
| `ODK_CHANNEL_TOKEN_FILE` | L3 device (sensitive) | Plugin and Personal Agent clients | integrations/futu-poller/poller.py, integrations/personal-agent/src/runtime-channel.mjs | — | Read-only client token file for TCP or named-pipe channels. Personal Agent uses it for app control and Open DeskOS Data. Unix socket ownership supplies authentication without a token. |
| `ODK_SERVICE_REVISION` | Internal | Service manager | integrations/service-runtime/odk_service_runtime/manager.py | Selected revision digest | Supply the selected package revision to its service process. Operators must not set this value. |
| `ODK_SERVICE_RUNTIME_PYTHON` | L3 device | Operator environment | runtime/shell/scripts/odk-plugin-cli.js | python3 | Select the Python executable for explicit service commands. |
| `ODK_SERVICE_RUNTIME_STATE` | L3 device | Operator runtime | runtime/shell/src/generated-plugin-command.js, runtime/shell/src/service.js | Host state directory | Select private service lifecycle state and current admission evidence. |
| `ODK_SERVICE_STATE_DIR` | Internal | Service manager | integrations/service-runtime/odk_service_runtime/manager.py | Private service state directory | Supply the private persistent directory to its service process. Operators must not set this value. |
| `ODK_TOKEN_CHECK` | Internal (sensitive) | Windows ACL child process | integrations/futu-poller/poller.py | Selected token path | Pass the validated token path to the bounded Windows ACL check. Operators must not set it. |
| `ODK_GMAIL_SERVICE_SOCKET` | L3 device (sensitive) | Gmail service binding | integrations/gmail/src/daemon.mjs, integrations/gmail/src/healthcheck.mjs | Unset | Select the absolute daemon socket for Gmail service requests and its bounded health check. |
| `ODK_GENERATED_PLUGIN_CONFIG` | L3 device (sensitive) | Private plugin selection | runtime/shell/src/generated-plugin-command.js, runtime/shell/src/service.js | Unset | Select private composition grants and source declarations. Missing selection disables generated plugin admission. |
| `ODK_MCP_GMAIL_CREDENTIALS_FILE` | L3 device (sensitive) | Gmail operator binding | integrations/gmail/src/server.mjs, integrations/gmail/src/daemon.mjs | Unset | Private OAuth credentials for the direct stdio server or daemon. Socket-mode Agent bridges do not receive this path. |
| `ODK_MCP_GMAIL_SOCKET` | L3 device (sensitive) | Gmail bridge binding | integrations/gmail/src/socket-bridge.mjs, integrations/gmail/src/manifest.mjs | Unset | Select the private service socket for the Agent bridge. The bridge receives no credential path or token. |
| `ODK_PRIVATE_RECOMMENDATIONS_FILE` | L3 device (sensitive) | personal-agent.env | integrations/personal-agent/src/recommendations/private-recommendation-sources.mjs | Unset | Select private background sources and [Gmail calendar conflicts](../../../integrations/personal-agent/docs/CONTRACT.md#gmail-calendar-conflicts). An absent selection gives no background connector access. |
| `HOME` | Environment | Login session | runtime/shell/src/opencode-go.js, runtime/shell/src/plugin-config.js | — | Find host configuration and credentials. |
| `LIBGL_ALWAYS_SOFTWARE` | Environment | Operator | runtime/shell/scripts/start-kiosk.sh | — | Force software rendering for diagnosis. |
| `ODK_AGENT_BROWSER_PROBE_TIMEOUT` | L2 install | Installer override | runtime/shell/scripts/cm5-agent-browser.sh | 120 | Deadline in seconds for each browser verification command. |
| `ODK_AGENT_BROWSER_SHA256` | L2 install | Installer override | runtime/shell/scripts/cm5-agent-browser.sh | Pinned in consumer | SHA-256 digest for the CLI archive. A version override requires its matching reviewed digest. |
| `ODK_AGENT_BROWSER_VERSION` | L2 install | Installer override | runtime/shell/scripts/cm5-agent-browser.sh | 0.45.1 | Pinned CLI release. Change the version and archive digest together. |
| `ODK_CHROME_SHA256` | L2 install | Installer override | runtime/shell/scripts/cm5-agent-browser.sh | Pinned in consumer | SHA-256 digest for the browser archive. A version override requires its matching reviewed digest. |
| `ODK_CHROME_VERSION` | L2 install | Installer override | runtime/shell/scripts/cm5-agent-browser.sh | 159.0.8154.112 | Pinned Chrome for Testing release. Change the version and archive digest together. |
| `LOCALAPPDATA` | Environment | Windows user session | runtime/shell/src/platform/index.js | — | Windows persistent state root. If absent, use AppData/Local under the user directory. |
| `ODK_APPS_CONTROL_SOCKET` | Test | Test process | integrations/personal-agent/src/apps-control.mjs | Host app control socket (Windows: `\\.\pipe\odk-user-app-control`) | Test override only. Production uses the host endpoint. A missing Unix runtime directory makes the channel unavailable; do not guess a path. |
| `ODK_CAMERA_DEVICE` | L3 device | Operator | runtime/shell/src/camera-source.js | — | Camera device override. |
| `ODK_DATA_SOCKET` | Test | Test process | integrations/personal-agent/src/odk-data.mjs | Host Open DeskOS Data socket (Windows: `\\.\pipe\odk-data`) | Test override only. Production uses the host endpoint. A missing Unix runtime directory makes Open DeskOS Data unavailable; do not guess a listener path. |
| `ODK_LINK_SOCKET` | Internal | Shell | runtime/shell/src/odk-link-client.js | Host Open DeskOS Link socket | Shell client override for the local Open DeskOS Link socket. |
| `ODK_DISABLED_PLUGINS` | L3 device | Operator | runtime/shell/src/plugin-config.js | — | Additional disabled plugin IDs. Saved enable preferences cannot override this list. |
| `ODK_FUTU_SOCKET` | L3 device | runtime.env (Listener owner) | runtime/shell/src/plugins/desk-runtime.js, integrations/futu-poller/poller.py | — | Shared absolute socket path for the poller and local Shell. Historical form; ODK_FUTU_ENDPOINT takes priority. |
| `ODK_FUTU_ENDPOINT` | L3 device | runtime.env / `.env.local` (Listener owner) | runtime/shell/src/plugins/desk-runtime.js | — | Service Plugin listener: socket path, named pipe or tcp://host:port. Pipes and TCP require the channel token. The plugin declares remote targets in its own target file. |
| `ODK_FUTU_CONTROL` | L3 device | Optional poller environment | integrations/futu-poller/poller.py | Host default | Python management endpoint. Empty disables management. The [Python guide](../../../integrations/futu-poller/README.md#local-component-plugins) owns defaults and authentication. |
| `ODK_FUTU_PLUGIN_CONFIG` | L3 device | Optional poller environment | integrations/futu-poller/poller.py | — | Optional Python component preference file. No setting is required. CLI paths take priority. |
| `ODK_FUTU_TARGETS_FILE` | L3 device | futu-poller.env | integrations/futu-poller/poller.py | `~/.config/odk/futu-targets.json` | Desk targets with an endpoint and optional token file per entry. If absent, use the single ODK_FUTU_SOCKET endpoint. |
| `ODK_PI_REASONING` | L3 device | runtime.env | runtime/shell/cmd/odk-shell/main.go | Hidden (`hidden`) | Only shown displays reasoning bodies. All other values keep the hidden default. Do not restate that default in host configuration. |
| `ODK_REMOTE_BRIDGE_SOCKET` | Internal | Shell | runtime/shell/src/remote-bridge-client.js | Host Remote Bridge socket | Shell client override for the Remote Bridge socket. |
| `ODK_REMOTE_ESPNOW_CONFIG` | L3 device (sensitive) | Operator | integrations/remote-bridge/lib/main.js | Unset | Absolute private ESP-NOW configuration path. The `--esp-now-config` argument takes precedence. Selecting this profile disables USB Remote fallback. |
| `ODK_SHELL_BINARY` | Runtime | Native Shell | runtime/shell/src/user-app-verifier.js | Shell executable | Start a separate package verification process. |
| `ODK_SHELL_ROOT` | Runtime | Launcher | runtime/shell/internal/service/process.go | Parent of the executable directory | Find the local service in a checkout or release. |
| `ODK_THEME` | L3 device | Operator | runtime/shell/cmd/odk-shell/main.go | Saved choice or `system` | Select `system`, `pixel`, `instrument`, `border-beam` or `liquid-glass` for this launch. |
| `ODK_SHELL_HEIGHT` | L3 device | Shell launcher | runtime/shell/cmd/odk-shell/main.go | — | Window height override. |
| `ODK_SHELL_KIOSK` | L3 device | Shell launcher | runtime/shell/cmd/odk-shell/main.go | — | Kiosk mode switch. |
| `ODK_SHELL_TEST_MODE` | Test | Test process | runtime/shell/src/odk-link-client.js, runtime/shell/src/remote-bridge-client.js | — | Client test mode. |
| `DASHSCOPE_API_KEY` | Test (sensitive) | Operator | integrations/personal-agent/scripts/test-delegation-live.mjs | Unset | Only the isolated delegation test uses this provider credential. |
| `AGENT_BROWSER_SESSION` | Runtime | Personal Agent | integrations/personal-agent/src/browser/session.mjs, integrations/personal-agent/scripts/test-resident-live.mjs | Generated | The host gives each browser session a private name. The live test checks the name in the isolated CLI. |
| `ODK_MCP_EVENTS` | Test | Resident test | integrations/personal-agent/scripts/test-resident-live.mjs | Private temporary file | The test supplies a path for synthetic connector events. |
| `ODK_PROACTIVE_LIVE_OUTPUT` | Test | Operator | integrations/personal-agent/scripts/test-proactive-live.mjs | Private temporary directory | The test writes the suggestion report here. Use `--run` to authorize model requests. |
| `ODK_OVERVIEW_LIVE_OUTPUT` | Test | Explicit live Overview harness | integrations/personal-agent/scripts/test-home-briefing-live.mjs | Private temporary directory | Evidence destination; model requests still require `--run`. |
| `ODK_OVERVIEW_LIVE_DEVICE_ONLY` | Test | Explicit live Overview harness | integrations/personal-agent/scripts/test-home-briefing-live.mjs | Unset | Set `1` to skip synthetic cases and read the configured device sources; requires `--run`. |
| `ODK_SHELL_WIDTH` | L3 device | Shell launcher | runtime/shell/cmd/odk-shell/main.go | — | Window width override. |
| `ODK_TEST_FAST_CONCURRENCY` | Test | Test process | runtime/shell/scripts/test-tiers.cjs | Host default | Fast-tier worker count. Use a positive integer. The CM5 reference host defaults to four. Other hosts default to eight. |
| `ODK_STAGE_MIN_FREE_MB` | L2 install | Deployment | runtime/shell/scripts/cm5-stage-release.sh, runtime/shell/scripts/cm5-install.sh | 2500 | Minimum free root space in MiB before staging or installing a CM5 release. Both scripts fail closed when the measured value is lower. |
| `ODK_DEPLOYMENT_BACKUP_CONFIG` | L2 install | Deployment | runtime/shell/scripts/update-runtime.js | Runtime root/state/deployment-backup/config.json | Select the required SSD backup configuration before activation. |
| `ODK_BACKUP_PROGRESS` | Test | Deployment diagnostics | runtime/shell/scripts/lib/deployment-backup.js | Unset | Set `1` to log manifest entry counts. |
| `ODK_SKIP_GPU_USERSPACE` | L2 install | Installer override | runtime/shell/scripts/cm5-install.sh | 0 | Skip the Mali userspace install. |
| `ODK_TAILSCALE_BIN` | L3 device | Operator | runtime/shell/scripts/provision-tailscale.sh | /usr/bin/tailscale | Override a nonstandard Tailscale executable path. Reuse an existing host installation. |
| `ODK_TASK_CONFIG` | L2 install | pi-tasks unit | integrations/personal-agent/src/task-store.mjs | %h/.config/odk/pi-tasks.json | Private Hosted Pi daemon configuration. Only the daemon reads and checks ownership/mode. Clients read its published endpoint descriptor. |
| `ODK_TASK_TARGETS_FILE` | L3 device | Personal Agent environment or drop-in | integrations/personal-agent/src/task-client.mjs | Unset | Personal Agent target list. If absent, report that configuration is required. |
| `ODK_PROACTIVE_CONFIG` | L3 device (sensitive) | personal-agent.env | integrations/personal-agent/src/recommendations/proactive-startup.mjs | Unset | Private owner rules and limits for recommendations. Use file mode 0600. |
| `ODK_PACKAGE_API_PUBLIC_DNS` | L3 device | runtime.env | runtime/shell/src/user-app-system.js | Unset | Set cloudflare to resolve package API hostnames through public HTTPS DNS. See USER_APPLICATIONS.md#public-api-data. |
| `ODK_PERSONAL_AGENT_CONFIG` | L3 device (sensitive) | personal-agent.env | integrations/personal-agent/src/personal-config.mjs | coding profile | Private profile, reviewed capability declarations, Skill paths, and fixed plugin selection. |
| `ODK_PERSONAL_AGENT_MEM0_CONFIG` | L3 device (sensitive) | personal-agent.env | integrations/personal-agent/src/mem0.mjs | Unset | Absolute path to the private Mem0 provider configuration. Use file mode 0600. |
| `ODK_PERSONAL_AGENT_MEM0_PYTHON` | L3 device | personal-agent.env | integrations/personal-agent/src/mem0.mjs | Mem0 package virtual environment | Absolute path to the Python executable for the Mem0 worker. |
| `ODK_REPLY_PROJECTION_TIMEOUT_MS` | L3 device | personal-agent.env | integrations/personal-agent/src/remote-generation.mjs | 15000 for reply projection, 30000 for native layouts | Time limit for the optional OpenUI reply projection in milliseconds. |
| `MEM0_DIR` | Internal | Mem0 worker | integrations/personal-agent/mem0/worker.py | Private Mem0 state directory | The worker sets the path for its state. |
| `MEM0_TELEMETRY` | Internal | Mem0 worker | integrations/personal-agent/mem0/worker.py | false | The worker disables Mem0 telemetry. |
| `HF_HUB_DISABLE_TELEMETRY` | Internal | Mem0 worker | integrations/personal-agent/mem0/worker.py | 1 | The worker disables Hugging Face Hub telemetry. |
| `FASTEMBED_CACHE_PATH` | Internal | Mem0 worker | integrations/personal-agent/mem0/worker.py | embedding-cache in the private Mem0 state directory | The worker sets the path for the FastEmbed model cache. |
| `ODK_AGENT_CATALOG_DIR` | CLI | Operator | integrations/personal-agent/src/agent-catalog/cli.mjs | Unset | CLI catalog path. The resident uses its private state directory. |
| `ODK_AGENT_PACKAGE_CANDIDATES` | L3 device | personal-agent.env | integrations/personal-agent/src/agent.mjs | Unset | Private staged package candidates. Required only for candidate inspection and installation. |
| `ODK_AGENT_PLUGIN_TIMEOUT_MS` | L3 device | personal-agent.env | integrations/personal-agent/src/agent.mjs | 90000 | Completion and learning deadline. Accepts 1000 through 180000 milliseconds. |
| `ODK_PERSONAL_AGENT_AUDIO_DEVICE` | L3 device | personal-agent.env | integrations/personal-agent/src/main.mjs | default | ALSA capture device. Windows requires the exact DirectShow device name. |
| `ODK_PERSONAL_AGENT_CAPABILITIES` | L3 device | personal-agent.env | integrations/personal-agent/src/main.mjs | Empty | Paths to trusted capability modules. |
| `ODK_PERSONAL_AGENT_STT_KEY_FILE` | L3 device | personal-agent.env | integrations/personal-agent/src/main.mjs | Unset | Required only for a nonlocal transcription endpoint. |
| `ODK_PERSONAL_AGENT_STT_LANGUAGE` | L3 device | personal-agent.env | integrations/personal-agent/src/main.mjs | auto | Use `auto` or a two-letter or three-letter lowercase language code. |
| `ODK_PERSONAL_AGENT_STT_MODEL` | L3 device | personal-agent.env | integrations/personal-agent/src/main.mjs | whisper-1 | The local bridge ignores this value. No setting is required. |
| `ODK_PERSONAL_AGENT_STT_PROMPT` | L3 device | personal-agent.env | integrations/personal-agent/src/main.mjs | Unset | Maximum 1024 UTF-16 code units. An empty value disables the context. |
| `ODK_PERSONAL_AGENT_STT_PROVIDER` | L3 device | personal-agent.env | integrations/personal-agent/src/main.mjs | openai | Declared request shape: openai uses multipart audio; aliyun uses DashScope JSON with inline audio. Never infer the provider from the URL. |
| `ODK_PERSONAL_AGENT_STT_URL` | L3 device | personal-agent.env | integrations/personal-agent/src/main.mjs | Cloud OpenAI endpoint | Explicit endpoint. If absent, derive a loopback endpoint from ODK_STT_PORT. |
| `ODK_WORKSPACE` | L3 device | runtime.env | runtime/shell/src/service.js, runtime/shell/src/user-app-system.js, integrations/personal-agent/src/main.mjs | — | Writable checkout shared by Shell and Personal Agent. |
| `ODK_CANDIDATE_RELEASE` | L2 install | cm5-install.sh → update-runtime.js | runtime/shell/scripts/update-runtime.js | — | Absolute candidate release path for this activation transaction. |
| `ODK_CLIPROXY_MANAGEMENT_KEY` | L3 device (sensitive) | runtime.env | runtime/shell/src/opencode-go.js | — | Management key value. Prefer the file form. |
| `ODK_CLIPROXY_MANAGEMENT_KEY_FILE` | L3 device | runtime.env | runtime/shell/src/opencode-go.js | — | Management key file path. |
| `ODK_CLIPROXY_URL` | L3 device | runtime.env | runtime/shell/src/opencode-go.js | — | CLIProxyAPI management endpoint. Match the tunnel forwarding port. |
| `ODK_CM5_TARGET` | L2 build | cm5-stage-release.sh | runtime/shell/scripts/cm5-stage-release.sh | cm5 | SSH target alias. |
| `ODK_LINK_BIND` | L3 device | runtime.env | runtime/shell/src/odk-link-service.js | — | Listener address override. |
| `ODK_LINK_CONTROL_CREDENTIAL` | L3 device (sensitive, transitional) | runtime.env | runtime/shell/scripts/odk-link-service.js | Unset | Transitional environment credential. Use ODK_LINK_CONTROL_CREDENTIAL_FILE instead. If absent, the desk accepts reports only. |
| `ODK_LINK_CONTROL_CREDENTIAL_FILE` | L3 device (sensitive) | runtime.env | runtime/shell/scripts/odk-link-service.js | Unset | Preferred control credential file, mode 0600. Match the Console credential. It also authenticates a Personal Agent owner turn, in its own proof domain. |
| `ODK_LINK_PERSONAL_AGENT_DRIVER` | L3 device (development) | runtime.env | runtime/shell/scripts/odk-link-service.js | Unset | Absolute path to the shared Personal Agent fixture. Selecting it replaces the resident source with a labelled development frame source, so a phone can show every design state on request. |
| `ODK_LINK_PERSONAL_AGENT_INTERVAL_MS` | L3 device (development) | runtime.env | runtime/shell/scripts/odk-link-service.js | 0 | Interval for walking the development fixture when no selection file is set. |
| `ODK_LINK_PERSONAL_AGENT_SELECTED` | L3 device (development) | runtime.env | runtime/shell/scripts/odk-link-service.js | Unset | Absolute path to the file naming the state the development source publishes. |
| `ODK_LINK_PORT` | L3 device | runtime.env | runtime/shell/scripts/odk-link-service.js | 8765 | Listener port. Match the Console port. |
| `ODK_LINK_SOCKET` | L3 device | runtime.env | runtime/shell/scripts/odk-link-service.js | Host runtime default | Open DeskOS Link service IPC socket. |
| `ODK_LINK_TOKEN` | L3 device (sensitive, transitional) | runtime.env | runtime/shell/scripts/odk-link-service.js | Unset | Transitional environment reporting token. Other processes of the same user can read it. Prefer ODK_LINK_TOKEN_FILE; the file form takes priority. |
| `ODK_LINK_TOKEN_FILE` | L3 device (sensitive) | runtime.env | runtime/shell/scripts/odk-link-service.js | Unset | Preferred reporting token file, mode 0600. Match the reporting client token. |
| `ODK_HOSTED_PI_SOCKET` | Test | Test process | runtime/shell/src/odk-link-host-adapter.js | Read endpoint.json | Explicit override for isolated operation/tests. Production reads the daemon endpoint descriptor. |
| `ODK_HYDRA_SOURCE` | L3 device | shell drop-in | runtime/shell/src/service.js | esp-now | Select `mqtt` to read from `ODK_HYDRA_MQTT_URL` instead of the default ESP-NOW source. |
| `ODK_HYDRA_MQTT_TOPIC` | L3 device | shell drop-in | runtime/shell/src/service.js | — | Topic prefix for explicit legacy native sources. The default ESP-NOW source ignores this setting. |
| `ODK_HYDRA_MQTT_URL` | L3 device | shell drop-in | runtime/shell/src/service.js | — | Endpoint for explicit legacy native sources. The default ESP-NOW source ignores this setting. |
| `ODK_KIOSK_BIN_DIR` | L2 install | cm5-install.sh → update-runtime.js | runtime/shell/scripts/update-runtime.js | — | Directory for Corepack/pnpm shims. |
| `ODK_KIOSK_DISPLAY` | L2 install | cm5-install.sh → update-runtime.js | runtime/shell/scripts/update-runtime.js | — | Graphical DISPLAY for post-activation smoke. |
| `ODK_KIOSK_HOME` | L2 install | cm5-install.sh → update-runtime.js | runtime/shell/scripts/update-runtime.js | — | Kiosk user home directory. |
| `ODK_KIOSK_NODE_BIN` | L2 install | cm5-install.sh → update-runtime.js | runtime/shell/scripts/update-runtime.js | — | Node directory for the kiosk session. |
| `ODK_KIOSK_UID` | L2 install | cm5-install.sh → update-runtime.js | runtime/shell/scripts/update-runtime.js | — | Kiosk user UID. |
| `ODK_KIOSK_USER` | L2 install | cm5-install.sh → update-runtime.js | runtime/shell/scripts/migrate-runtime.js, runtime/shell/scripts/update-runtime.js | — | User that runs the graphical Shell session. |
| `ODK_KIOSK_XAUTHORITY` | L2 install | cm5-install.sh → update-runtime.js | runtime/shell/scripts/update-runtime.js | — | Graphical session XAUTHORITY. |
| `ODK_LOCATION_REFRESH_MS` | L3 device | runtime.env | runtime/shell/src/device-location.js | 1800000 | Location cache lifetime in milliseconds. Refresh after expiry; zero queries on every weather refresh. |
| `ODK_LOCATION_URL` | L3 device | runtime.env | runtime/shell/src/device-location.js | https://ipwho.is/ | Keyless IP location endpoint. This asks a third party for the host location; see the privacy section. |
| `ODK_MODEL_FSTAB` | L3 device | SSD migration script | runtime/shell/scripts/cm5-migrate-models-to-ssd.sh | /etc/fstab | fstab path. |
| `ODK_MODEL_MIGRATION_LIBRARY` | L3 device | SSD migration script | runtime/shell/scripts/cm5-migrate-models-to-ssd.sh | — | Migration library path. |
| `ODK_MODEL_SSD_MOUNT` | L3 device | SSD migration script | runtime/shell/scripts/cm5-migrate-models-to-ssd.sh | — | SSD mount point. |
| `ODK_MODEL_SSD_ROOT` | L3 device | SSD migration script | runtime/shell/scripts/cm5-migrate-models-to-ssd.sh | — | Model storage root on the SSD. |
| `SSH_ORIGINAL_COMMAND` | L3 host | SSH forced command | integrations/agent-gateway/src/snapshot-cli.cjs | — | SSH supplies the original command. The collector accepts only its fixed snapshot or exact-session request. |
| `ODK_AGENT_GATEWAY_STATE` | L3 host | Gateway environment | integrations/agent-gateway/src/paths.cjs | ~/.local/state/odk/agent-gateway | Private gateway state and socket. The path must remain outside agent roots. |
| `ODK_AGENT_GATEWAY_CONFIG` | L3 host | Gateway environment | integrations/agent-gateway/src/daemon.cjs | ~/.config/odk/agent-gateway.json | Optional gateway project roots and native provider commands. No agent configuration is changed. |
| `ODK_AGENT_GATEWAY_DESKS` | L3 host | Gateway environment | integrations/agent-gateway/src/daemon.cjs | ~/.config/odk/desks.json | Existing desk reporting settings. The gateway reads this file without changing it. |
| `CODEX_HOME` | Native environment | Existing Codex installation | integrations/agent-gateway/src/readers.cjs | ~/.codex | Existing native history and configuration root. The gateway reads it without changing configuration. |
| `CODEX_SQLITE_HOME` | Native child | Gateway process | integrations/agent-gateway/src/native-session.cjs | Gateway private native state | The gateway sets this child-only value. No setting is required on a desk. |
| `CLAUDE_CONFIG_DIR` | Native environment | Existing Claude installation | integrations/agent-gateway/src/readers.cjs | ~/.claude | Existing native history and configuration root. The gateway reads it without changing configuration. |
| `PI_PARENT_SESSION_ID` | Native identity | Parent agent process | integrations/agent-gateway/src/native-session.cjs | Unset in native child | The gateway removes the inherited identity before it starts another native session. |
| `PI_SESSION_ID` | Native identity | Parent agent process | integrations/agent-gateway/src/native-session.cjs | Unset in native child | The gateway removes the inherited identity before it starts another native session. |
| `ODK_PI_SSH_MACHINE` | L3 device | runtime.env | runtime/shell/src/pi-session-backfill.js | — | Explicit reporting-machine binding for the configured read-only conclusion collector. |
| `ODK_PI_SSH_COLLECTOR` | L3 device | shell drop-in | runtime/shell/src/pi-sessions-source.js | — | Absolute collector path on the remote host. |
| `ODK_PI_SSH_HOST` | L3 device | shell drop-in | runtime/shell/src/pi-sessions-source.js | — | Remote Pi collection host. |
| `ODK_PI_SSH_NODE` | L3 device | shell drop-in | runtime/shell/src/pi-sessions-source.js | — | Absolute Node path on the remote host. |
| `ODK_RUNTIME_ROOT` | L2 install | cm5-install.sh | runtime/shell/src/user-app-context.js, runtime/shell/scripts/cm5-acceptance.sh, runtime/shell/scripts/cm5-install.sh, runtime/shell/scripts/cm5-stage-release.sh, runtime/shell/scripts/migrate-runtime.js, runtime/shell/scripts/start-kiosk.sh, runtime/shell/scripts/update-runtime.js | /opt/odk | Root for releases and mutable state. |
| `ODK_STAGING_ID` | L2 build | cm5-stage-release.sh | runtime/shell/scripts/cm5-stage-release.sh | timestamp-$-random | Isolated staging directory identifier. |
| `ODK_STT_PORT` | L3 device | stt-bridge unit (runtime.env override) | integrations/local-stt-bridge/scripts/provision-stt-bridge.sh, integrations/personal-agent/src/main.mjs | 17840 | Single declaration of the local STT port. Personal Agent derives its endpoint from this value. |
| `ODK_WEATHER_LAT` | L3 device | runtime.env | runtime/shell/src/weather-source.js | — | Weather latitude. A valid latitude/longitude pair disables location lookup. |
| `ODK_WEATHER_LON` | L3 device | runtime.env | runtime/shell/src/weather-source.js | — | Weather longitude. A valid latitude/longitude pair disables location lookup. |
| `ODK_WEATHER_PLACE` | L3 device | runtime.env | runtime/shell/src/weather-source.js | — | Weather location name. |
| `ODK_CONFIG_DIR` | L3 device | Operator | runtime/shell/src/plugin-config.js | ~/.config/odk | Shared Plugin CLI and Shell configuration directory. |
| `ODK_NATIVE_KEYRING` | L3 device | Operator | runtime/shell/src/native-plugin-loader.js | — | External publisher policy file for signed Shell startup. See [native startup](NATIVE_PLUGINS.md#service-startup). |
| `USERPROFILE` | Environment | Windows user session | runtime/shell/src/plugin-config.js | — | Find the plugin configuration directory when HOME is absent. |
| `PATH` | Environment | Unit / installer | runtime/shell/scripts/cm5-install.sh | — | Units pin Node and shim directories. Do not depend on an interactive version manager PATH. |
| `PI_AGENT_DIR` | Environment | Pi runtime | runtime/shell/src/pi-sessions.js | ~/.pi/agent | Pi session and authentication directory. |
| `PI_CODING_AGENT_DIR` | Environment | Personal Agent verifier | integrations/personal-agent/scripts/test-agent-runtime-live.mjs | ~/.pi/agent | Pi settings and authentication directory. |
| `ODK_FUTU_SERVICE_REVISION` | L3 device | runtime.env | runtime/shell/src/plugins/desk-runtime.js, integrations/futu-poller/poller.py | dev | Futu revision. The handshake and expected revision use this single declaration. |
| `SystemRoot` | Environment | Windows user session | integrations/personal-agent/src/candidate-checks.mjs | — | Pass through SystemRoot and WINDIR in the minimal Windows coding_check child environment. They are session values, not host configuration. |
| `WINDIR` | Environment | Windows user session | integrations/personal-agent/src/candidate-checks.mjs | — | Pass through with SystemRoot so Windows child processes can resolve system directories. |
| `SERVICE_ID` | External tool | External consumer integrations/futu-poller/poller.py | integrations/futu-poller/poller.py | futu-poller | Service identity. The Shell registry uses this same protocol identity. |
| `WAYLAND_DISPLAY` | Environment | Graphical session | runtime/shell/scripts/verify-release.sh | — | Use the current Wayland session for the native window check. |
| `WEREAD_API_KEY` | L3 device (sensitive) | runtime.env | runtime/shell/src/weread-source.js | — | WeRead synchronization credential. |
| `XDG_RUNTIME_DIR` | Environment | Login session | runtime/shell/src/platform/index.js, runtime/shell/src/service.js, runtime/shell/src/remote-bridge-client.js, integrations/remote-bridge/lib/remote-bridge.js, integrations/personal-agent/src/runtime-channel.mjs, integrations/personal-agent/src/host-paths.mjs | — | Unix IPC/runtime root. The platform names local endpoints; Windows uses token-authenticated named pipes. |
| `XDG_STATE_HOME` | Environment | Login session | runtime/shell/src/platform/index.js, integrations/personal-agent/src/host-paths.mjs | ~/.local/state | Persistent state directory. |
| `ODK_PERSONAL_AGENT_MEM0_CONFIG` | L3 device (sensitive) | Resident service environment | integrations/personal-agent/src/mem0.mjs | Unset | Enable Mem0 with an absolute path to its private configuration file. |
| `ODK_PERSONAL_AGENT_MEM0_PYTHON` | L3 device | Resident service environment | integrations/personal-agent/src/mem0.mjs | Release Mem0 environment | Use an absolute Python path for a separately prepared Mem0 environment. |
| `MEM0_DIR` | Internal | Mem0 worker | integrations/personal-agent/mem0/worker.py | Private worker directory | Store Mem0 data in the worker directory. |
| `MEM0_TELEMETRY` | Internal | Mem0 worker | integrations/personal-agent/mem0/worker.py | false | Disable Mem0 telemetry. |
| `HF_HUB_DISABLE_TELEMETRY` | Internal | Mem0 worker | integrations/personal-agent/mem0/worker.py | 1 | Disable Hugging Face Hub telemetry. |
| `FASTEMBED_CACHE_PATH` | Internal | Mem0 worker | integrations/personal-agent/mem0/worker.py | Worker embedding cache | Store embedding models in the private worker directory. |
| `ODK_AGENT_LIVE_IMAGE` | Test | Live Agent verifier environment | integrations/personal-agent/scripts/test-agent-runtime-live.mjs | node:24-trixie-slim | Select the live verifier image. Core mode requires an explicit image with the locked Mem0 environment. |
| `ODK_AGENT_LIVE_MEM0_PYTHON` | Test | Live Agent verifier environment | integrations/personal-agent/scripts/test-agent-runtime-live.mjs | Unset | Select the Mem0 Python executable in the core verifier image. |

## Weather location and privacy

Set `ODK_WEATHER_LAT`, `ODK_WEATHER_LON` and optional `ODK_WEATHER_PLACE` in `runtime.env` for a fixed location. Valid coordinates disable all location requests.

A host with no location asks a keyless IP location service during weather refresh. The default endpoint is `https://ipwho.is/`. It accepts `loc: "lat,lon"` or `latitude`/`longitude` with `city`. The response remains cached for `ODK_LOCATION_REFRESH_MS` (30 minutes by default). This sends a request to a third party. Configure coordinates to prevent it.

Requests have a three-second timeout. A failed lookup reports Unavailable with a reason. It never blocks rendering or invents a city. The renderer does not perform the lookup.

## Personal Agent capability configuration

The [unified architecture](../../../integrations/personal-agent/docs/UNIFIED_ARCHITECTURE.md) separates host tools, shared Shell, external Personal Agent, reviewed capabilities, and Skills.
On CM5, the resident runs as nonroot `orangepi`.
Host-installed tools and private state remain outside immutable releases.
`ODK_WORKSPACE` identifies a writable checkout, not the active release or the resident conversation directory.

`ODK_PERSONAL_AGENT_CONFIG` selects a private profile configuration.
The personal profile uses `capabilities` for reviewed `didi`, `browser`, and `desktop` declarations.
The [profile contract](../../../integrations/personal-agent/docs/CONTRACT.md#profiles-and-memory) owns its example and file rules.
The host registry defines validation, factories, Skills, lifecycle hooks, and `childAllowed`.
The host also reads earlier top-level declarations.
Duplicate declarations fail, including duplicates across legacy and canonical fields.
The `coding` profile rejects capability declarations.
Configuration cannot select arbitrary factories or native Pi plugins.

`agentPlugins.enabled` selects fixed `experience`, `completion`, `learning`, `catalog`, `mcp`, `subagents`, `intent`, and `remote_conversation` identities.
`learning` and `remote_conversation` require `completion`; `mcp` requires `catalog`.
The [remote conversation contract](../../../integrations/personal-agent/docs/CONTRACT.md#remote-pi-conversation) owns collection, history, and follow-up limits.
These selections identify reviewed DeskOS modules, not arbitrary Pi packages.
Runtime Skills and declarative MCP packages retain their catalog and authorization limits.
Repository `.agents/skills/` files guide coding agents and grant no resident authority.

The host gives each child its own restricted catalog without a second selection request.
Children cannot inherit DiDi, delegate recursively, change identities, alter packages, or invoke core lifecycle mutations.
A permitted browser uses a separate session under the child's private `stateDir`.
The [child contract](../../../integrations/personal-agent/docs/AGENT_TASKS.md) owns identity, storage, completion, and avatar rules.

## Personal Agent judgment and generation

| Variable | Layer | Default | Consumer | Kind | Note |
| --- | --- | --- | --- | --- | --- |
| `XDG_CONFIG_HOME` | device | `~/.config` | integrations/personal-agent/src/overview-preferences.mjs | config | Root for the default Overview preference file on Unix hosts |
| `ODK_OVERVIEW_PREFERENCES_MD` | device | `~/.config/odk/overview-preferences.md` | integrations/personal-agent/src/overview-preferences.mjs | config | Owner Markdown directives for required, private, and excluded sources; mode `0600` |
| `ODK_MODEL_CLIENT_NAME` | device | Open deskOS | integrations/personal-agent/src/model-client-identity.mjs | config | Shared client name for gateway requests; its spaces are escaped for Usage |
| `ODK_JEV_PROVIDER` | device | typesafe | integrations/personal-agent/src/jev-client.mjs | config | Select `typesafe` or `opencode` for saved Intent judgments. Use `disabled` for the configured generation model. |
| `OPENCODE_API_KEY` | device | none | External consumer: Pi ModelRuntime | config | Native Pi OpenCode environment credential; stored credentials take precedence |
| `ODK_PERSONAL_AGENT_MAIN_SSH` | device | none | integrations/personal-agent/src/display-client.mjs | config | Windows display requires the fixed odk-cm5-agent SSH alias |
| `ODK_JEV_MODEL` | device | provider default | integrations/personal-agent/src/jev-client.mjs | config | TypeSafe defaults to jev-latest; OpenCode defaults to jev-1.13; jev-free selects the free model |
| `ODK_JEV_BASE_URL` | device | provider default | integrations/personal-agent/src/jev-client.mjs | config | Optional System One address; remote addresses require HTTPS and use the selected Pi provider credentials |
| `ODK_JEV_TIMEOUT_MS` | device | 10000 | integrations/personal-agent/src/jev-client.mjs | config | Judgment deadline, integer 1000 through 30000 milliseconds |
| `TYPESAFE_API_KEY` | device | none | External consumer: Pi ModelRuntime | config | Private TypeSafe environment credential; never expose its value |
| `ODK_PROACTIVE_GENERATION_TIMEOUT_MS` | device | 90000 | integrations/personal-agent/src/agent.mjs | config | Total generation deadline, integer 1000 through 180000 |
| `ODK_PERSONAL_AGENT_MODEL` | device | none | integrations/personal-agent/src/main.mjs | config | Resident Pi model at startup; absent uses Pi's new-session selection |
| `ODK_HOST_PREFLIGHT_DIR` | development host | `$XDG_STATE_HOME/odk/host-preflight` | runtime/shell/scripts/release-host-preflight.js | config | Receipt directory for the content-digest host test gate |
| `ODK_SKIP_HOST_PREFLIGHT` | development host | none | runtime/shell/scripts/cm5-stage-release.sh | config | Set to 1 to stage without a host test receipt; the device smoke still runs |

## Saved plugin preferences

The [Plugin CLI](../scripts/odk-plugin-cli.js) manages preferences and sends explicit commands to running components.
The desktop service and [MyGo desk](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md#built-in-views) own separate inventories.
Installed Widgets and Apps use the [package catalog](#plugin-package-management).

### Explicit runtime management

Use `odk plugin disable <id> --runtime` to disable an available component.
Use `odk plugin enable <id> --runtime` to enable it.
These operations leave saved preferences unchanged.
[Runtime replacement](RUNTIME_PLUGIN_REPLACEMENT.md) covers separate service activation and restoration commands.

The [inventory resolver](../src/plugin-runtime-management.js) queries the authenticated management endpoints.
Exactly one available inventory must contain the requested ID.
Each inventory permits up to 128 distinct IDs.
Invalid inventories, ambiguous ownership or an unknown ID prevent the change.
An offline independent service does not block a unique owner.

Unix hosts use the following paths under an absolute `XDG_RUNTIME_DIR`.
Windows uses the [Host mapping](../src/platform/index.js) and the shared local channel token.
For example, `renderer-plugin-control` maps to `\\.\pipe\odk-renderer-plugin-control`.

| Owner | Endpoint name | Default Unix path |
| --- | --- | --- |
| Desktop service | `plugin-control` | `odk-plugins/control.sock` |
| MyGo desk | `renderer-plugin-control` | `odk-plugins/renderer-control.sock` |
| Remote Bridge | `remote-plugin-control` | `odk-remote/bridge.sock.control` |
| Resident Personal Agent | `personal-agent-control` | `odk-personal-agent/control.sock` |
| Hosted Pi | `hosted-pi-control` | `odk-hosted-pi/control.sock` |
| Futu Python | `futu-plugin-control` | `odk-futu/control.sock` |

The [service endpoint](../src/plugin-control.js) protects its own control identity.
It checks the resulting lifecycle state before it reports success.
The [desk endpoint](../src/renderer-management.js) accepts `inventory`, `enable` and `disable`.
The service forwards each request over the private connection to the native desk.
Only a matching response from that client completes the request.
The desk refuses changes to an active or pending App.
It reconciles the layout after a change.
A successful receipt confirms the requested state only.

The Bridge accepts transport changes and protects its listener and control identities.
A custom Bridge socket uses the same path with a `.control` suffix.
The resident protects its management channel when service and voice components change.
Hosted Pi keeps management independent of task components.
Stopping its service disconnects existing Consoles.
Firmware uses separate controls.

A timeout, disconnect or invalid receipt can leave the outcome unknown.
Inspect the owner before another change.
The CLI does not replay an uncertain operation.

### Startup preferences

Use `odk plugin enable <id>` or `odk plugin disable <id>` to set a startup preference.
The [configuration module](../src/plugin-config.js) stores `plugins.json` under `ODK_CONFIG_DIR`.
The default directory is `.config/odk` under `HOME`, `USERPROFILE` or the operating system home directory, in that order.

The file has `version: 1` and a `plugins` object keyed by plugin ID.
An entry with `enabled: false` disables that plugin.
`ODK_DISABLED_PLUGINS` adds disabled IDs separated by commas or whitespace.
An explicit saved enable preference cannot override that list.
Each runtime applies the preferences to its own identities at startup.

The [service](../src/service.js) shares the disabled IDs and appearance declarations through `odk-shell-config`.
The [desk](../internal/desk/state.go) applies them when the service connects.
A disabled custom theme falls back to System without deleting the saved selection.
Enabling a theme at runtime cannot load an external declaration that startup skipped.

Required consumers remain blocked when their provider is unavailable.
The Personal Agent can retain its resident channel while the Agent runtime is disabled.
The Remote Bridge can retain its listener while a transport is disabled.
[Futu preferences](../../../integrations/futu-poller/README.md#saved-component-preferences) combine shared disables with Python settings.
Firmware does not read this file.

A missing file keeps the default composition.
The desktop service reports invalid or unreadable configuration and keeps environment disables.
The CLI refuses to overwrite invalid configuration.
The writer locks and reads the current file before each change.
It validates the complete candidate before it replaces the file.
A concurrent writer or failed replacement leaves the previous content intact.
An interrupted writer can leave a lock that later commands cannot reclaim automatically.
A configuration file link retains its existing target.

### Native revision selection records

An ID can have a `native` or `development` record.
The validator rejects an entry with both.
A [signed selection](NATIVE_PLUGINS.md#selection-management) contains the following fields.

| Field | Value |
| --- | --- |
| `revision` | 64 lowercase hexadecimal characters identifying the signed payload |
| `host` | `shell-service` or `shell-ui` |
| `replace` | Boolean replacement flag |
| `grants` | Distinct permission names |
| `trustAcknowledgedAt` | Timestamp of the operator's authorization |
| `previous` | Optional previous record without further history |

Unknown fields in a native record invalidate the configuration.
Selection changes preserve `enabled` and unrelated entries.
Normal startup requires `ODK_NATIVE_KEYRING` for signed selections.
Service plugins and [appearance declarations](#appearance-declarations) have separate validators.

## Plugin diagnosis

Use `odk plugin diagnose [id]` to inspect current lifecycle states.
The [diagnosis channel](../src/plugin-diagnostics.js) reports `scope: shell-service`, the service `plugins` array and any `runtimes` snapshots.
The CLI adds saved `preferences` separately.
A known service ID avoids external runtime probes.

Unix hosts use `odk-plugins/diagnose.sock` under `XDG_RUNTIME_DIR`.
Windows uses `\\.\pipe\odk-plugin-diagnostics` with the local channel token.
Smoke mode and a missing endpoint disable the diagnosis channel.
The channel accepts read-only requests.
It excludes firmware.

Unknown IDs, unavailable requested runtimes, blocked plugins and lifecycle faults cause a nonzero exit status.
The CLI also reports failure for degraded or failed health.
A running plugin can still have stale data.
The [Futu guide](../../../integrations/futu-poller/README.md#negotiated-runtime-diagnosis) defines Python diagnosis.

### Hosted Pi lifecycle snapshots

Hosted Pi reports its listener, service and endpoint under host `personal-agent` and instance `hosted-pi`.
The provider declares `odk:plugin-runtime/personal-agent/hosted-pi/v1`.
Each probe opens a separate connection to the configured endpoint.
The probe cannot submit a task.
The [Hosted Pi contract](../../../integrations/personal-agent/docs/CONTRACT.md#hosted-pi-task-diagnosis) defines its fields and limits.

### Remote Bridge lifecycle snapshots

The Bridge reports its listener and transport states under host `remote-bridge` and instance `bridge`.
The provider declares `odk:plugin-runtime/remote-bridge/v1`.
A separate connection keeps a probe failure independent of navigation.
The [Bridge contract](../../../integrations/remote-bridge/README.md#runtime-diagnosis) defines its requests and reports.
A lifecycle snapshot gives no assurance of physical input.

### Personal Agent lifecycle snapshots

The resident reports through its authenticated connection under host `personal-agent` and instance `resident`.
The provider declares `odk:plugin-runtime/personal-agent/v1`.
The client negotiates support through the status request.
Older residents can retain voice service and report `not-supported`.
The [resident contract](../../../integrations/personal-agent/docs/CONTRACT.md#resident-runtime-diagnosis) defines the protocol.
Lifecycle state does not establish Agent output, transcription or microphone operation.

### Desk lifecycle snapshots

The [UI diagnosis plugin](../src/renderer-diagnostics.js) provides `odk:plugin-runtime/shell-ui/v1`.
The runtime uses host `shell-ui` and instance `shell`.
The [desk inventory](../internal/desk/control.go) reports compiled views and custom themes as `running` or `disabled`.
The version describes the inventory declaration.
It cannot identify a selected palette revision.

Each [UI request channel](../src/ui-requests.js) permits 32 pending requests.
The default diagnosis deadline is 500 milliseconds.
The [report validator](../src/plugin-runtime-report.js) checks host, identity, state, count and size.
A failed or invalid response marks the runtime unavailable.
The report excludes readings and private errors.
UI health remains unknown.
Check layout and interaction separately through the [native tests](PLUGIN_COVERAGE.md#local-checks).

### Source health snapshots

The service discovers optional `odk:plugin-health/<plugin-id>/v1` ports.
The diagnosis channel calls the synchronous `snapshot()` method.
It reports `healthy`, `degraded`, `failed` or `unknown` separately from lifecycle state.
The report can include a bounded reason code and source timestamp.
It excludes reading values and exception text.
An invalid probe fails only that health check.

| Source | Meaning |
| --- | --- |
| [Camera](CAMERA_PLUGIN_CONTRACT.md) | `cached-frame` describes the last frame. Diagnosis starts no capture. |
| [Hydra](HYDRA_PLUGIN_CONTRACT.md) | Source availability does not establish the condition of each plant. |
| [Weather](WEATHER_PLUGIN_CONTRACT.md) | Stale or unconfigured data gives a degraded state. |
| [WeRead](WEREAD_PLUGIN_CONTRACT.md) | A successful empty collection is healthy. |
| [Futu](../src/plugins/readings/futu.js) | The aggregate uses cached service states. Missing services or mixed failures give a degraded state. |

Health reports can include up to 64 components with distinct IDs.
A component cannot contain another component list.
A healthy aggregate requires all reported components to be healthy.
The CLI also checks each component for failure or degradation.
A source without a declared health port reports unknown health.

## Plugin package management

`odk plugin list` requests service diagnosis and the installed Widget and App catalog.
It reports the runtime snapshots, installed packages and saved preferences separately.
A missing diagnosis or catalog channel causes the command to fail.

Use the [package commands](USER_APPLICATIONS.md#install-and-manage) for installed HTML Widgets and Apps.
The application control channel uses `odk-apps/control.sock` under `XDG_RUNTIME_DIR` or the Windows `user-app-control` mapping.
URL installation is unavailable.
The [native CLI](NATIVE_PLUGINS.md#native-cli) manages separate signed selections.

### Development links

Use `odk plugin link <directory> --trust [--replace] [--grant <capability> ...]` for a local selection.
The [development loader](../src/development-plugins.js) reads `manifest.json` up to 16 KiB.
A service plugin requires a relative CommonJS `.js` or `.cjs` entry inside the directory.
The CLI checks the declaration and path without executing the module.
Grant each declared permission exactly once.

The [service contract](AI_PLUGIN_GUIDE.md#service-declaration) defines the factory, ports and supplied context.
Use `--replace` for an existing built-in identity.
The [composition check](RUNTIME_PLUGIN_REPLACEMENT.md#declaration-and-ownership) validates the host, kind and provided interfaces.
Link required development providers before their consumers.
A Camera replacement can retain the source port without the health port.

Reading IDs must use the plugin namespace and remain unique.
A source replacement can retain the built-in readings it owns.
A Futu replacement can retain its service reading IDs.
Source readings cannot use the `package` kind.
Service readings require the `service` kind.
An invalid dynamic update retains the last valid service declarations.

The service checks each link again at startup.
It reports damaged links and checks the remaining dependency graph.
Disabled links and smoke mode skip external code.
Trusted directory changes have process authority on the next load.

Use `odk plugin remove <development-plugin-id>` to remove a development link.
Removal preserves source files and other preferences.
The change takes effect on the next desktop startup.

#### Appearance declarations

A development appearance requires `--trust --replace` for a supported `odk.theme.*` identity.
The [same declaration](NATIVE_PLUGINS.md#appearance-startup) can appear in a signed bundle.
The [validator](../src/appearance-plugins.js) requires host `shell-ui` and kind `surface`.
Keep the original theme ID, port, font list and extra rules.
Declare no entry, dependencies or permissions.
The `tokens` object can override existing color keys with three, four, six or eight hexadecimal digits.

```json
{
  "schemaVersion": 1,
  "id": "odk.theme.pixel",
  "name": "Selected Pixel",
  "version": "2.0.0",
  "kind": "surface",
  "host": "shell-ui",
  "provides": [{ "interface": "odk:theme/pixel/v1" }],
  "requires": [],
  "permissions": [],
  "appearance": {
    "theme": "pixel",
    "name": "Selected Pixel",
    "faces": ["zpix"],
    "extra": "image-rendering:pixelated;",
    "tokens": { "--odk-primary": "#fafafa" }
  }
}
```

The [desk](../internal/desk/appearance.go) uses supported colors through MyGo palette roles.
The [package context](USER_APPLICATIONS.md#appearance-theme-tokens-and-fonts) uses the matching tokens.
The declaration loads no code or external assets.
A rejected selection leaves the packaged appearance available.

## Plugin declaration validation

Use `odk plugin validate <path>` with the path to a local `manifest.json` file.
The [Host validator](../src/plugin-host.js) checks the schema version, ID, name, version, kind, host, ports and permission names.
It does not load an entry module.
A valid declaration gives no assurance of dependency availability, authorization or platform compatibility.
Installed HTML packages use the [package manifest](USER_APPLICATIONS.md).
