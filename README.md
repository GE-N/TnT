# TnT · Mobile Test Workbench

Local browser UI and Mac runner for iOS UI testing. Author flows on a canvas (or in Maestro YAML), run them on a booted simulator with Maestro, inspect results, and optionally draft flows with Ask AI.

TnT runs only on this computer. The runner binds to `127.0.0.1`, validates local Host/Origin, and requires a session token for launch and artifact operations.

## Set up on a new Mac

Requires macOS, Xcode with an iOS simulator runtime, and Node.js 22.12 or later (verified with 24.7.0). Java 17+ is required for Maestro.

```sh
git clone https://github.com/GE-N/TnT.git && cd TnT
bash scripts/setup.sh           # check, install project-local parts, build
bash scripts/setup.sh --start   # same, then start on http://127.0.0.1:4317
bash scripts/setup.sh --check   # check only, install nothing
```

The script never uses `sudo`, installs nothing system-wide, and does not edit shell files. It installs only inside the repo: exact dependencies with `npm ci`, and Maestro 2.11.0 from the official release into `.tnt/tools/maestro` (SHA-256 verified). It checks, and explains how to fix, macOS, Xcode with an iOS simulator runtime, Node.js 22.12+, and Java 17+, including no-admin options. Downloads respect `HTTPS_PROXY`; behind TLS inspection set `CURL_CA_BUNDLE` and `NODE_EXTRA_CA_CERTS` to your company CA. Use `--port N` to start on another port. It ends with a summary block to paste when asking for help. `npm run setup` runs the same script after `npm` is available.

## Start

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:4317. The terminal prints the address; use `PORT` to choose another port.

On first launch, and later from the workspace menu (**Check this Mac**), the workbench reports what this machine is missing:

- Xcode / `xcrun` (`simctl`)
- Maestro 2.11.0, including Java 17+
- A booted, available iOS simulator
- Whether an AI provider is configured (status only; key values are never read back or shown)

Open Simulator and install your app yourself, then refresh the device list. Select a device, enter or pick its bundle identifier, and launch the app. Confirm **I can see the app** only when the expected app is in the foreground. A successful launch command alone is reported as **Needs confirmation**, not a verified foreground launch.

The UI reports missing devices, tools, apps, invalid identifiers, and command failures. Expand **Launch log** for the evidence. Launch records and captured screens are retained locally under `.tnt/launches/` until you remove them; this directory is ignored by Git and may contain app data visible on-screen. Restarting the server refreshes the session token; refreshing the page establishes the new session.

A bundled **Sample** workspace (Home → Detail) is offered on first run and from **New from sample**. It is a workbench project, not an iOS app binary. You can explore authoring and Ask AI immediately. Running it on a simulator needs an installed app that matches `com.example.Sample`, or you can change the `appId` and selectors to your app.

## What you can do

- **Canvas.** Add screens, actions (tap, input, Back), and checks. Connect screens into an explicit route, including repeated visits of the same screen. A floating inspector edits the selected visit. YAML stays in sync with the graph.
- **Scenarios.** A workspace can hold several scenarios. Run one, run all, or skip a scenario in run-all. Results and evidence stay on this computer.
- **YAML.** Edit a Maestro flow directly when you prefer source. Saving keeps the authored text, including invalid YAML; running validates it and checks the device, installed app, and tool first.
- **Picker.** Refresh the simulator screen, click the screenshot, choose a hierarchy candidate, and save a reviewed tap, input, visible, or not-visible step.
- **Setup and default actions.** An independent setup flow can relaunch the app and run before a scenario. Default actions run at checkpoints you choose.
- **API mocks.** Import a Mockoon 9.10.0 environment, pick a dedicated port (default 4320) and a fallback backend, and attach reusable assertions. TnT does not change the app’s networking; point the app at that port yourself.
- **Ask AI.** Draft or refine a flow from a prompt, with optional diagram intake. Providers: OpenRouter, an OpenAI-compatible endpoint, or GitHub Copilot through your own seat. Configure this in Settings. Ask AI, Settings, and Results keep their current UI.
- **Results.** Outcomes, expected checks, screenshots, and logs for the latest run or batch. The browser polls for a terminal result; live command streaming is not claimed.
- **Workspaces.** Recent work, search, rename, new, save a copy, export and import, autosave, draft recovery, and recoverable Trash on this computer.

Workspaces live under `.tnt/workspaces/<id>`. Each run stores an immutable `flow.yaml`, `snapshot.json`, and `result.json` under `.tnt/runs/<id>`, plus raw Maestro reports and artifacts.

## Production and verification

```sh
npm run typecheck
npm test
npm run build
npm start
```

`npm start` serves the built UI with the same local runner. Stop the development server first if using the same port.

## Stack and tools

React/TypeScript + Vite for the browser; Node.js/TypeScript with the built-in HTTP server for the runner. Dependency versions are exact and the lockfile is committed.

App launch uses Xcode `simctl`. Scenario execution uses Maestro **2.11.0**, verified against its installed CLI, JUnit report, structured command metadata, and failure artifacts. Install this exact version from the [official releases](https://github.com/mobile-dev-inc/Maestro/releases), extract it to `.tnt/tools/maestro`, or set `MAESTRO_BIN` to its executable before starting the workbench. The runner detects Java 17 using `java_home` when `JAVA_HOME` is absent or invalid. Maestro analytics are disabled in runner subprocesses.

The runner invokes fixed Xcode commands through argument arrays with no shell, with a 30-second command timeout and bounded output. Requests cannot provide a program, command, arguments, or filesystem path. Device operations are serialized. A filesystem ownership lock also excludes another runner using the same `.tnt` root.

## Running tests and keeping data local

Optional runtime inputs are a JSON object of uppercase names and string values, passed through Maestro’s `-e` option as `${NAME}`. All values are treated as confidential and omitted from snapshots. Runs with inputs withhold raw logs, evaluated metadata, and screenshots rather than risk publishing transformed or visually rendered secrets. Keep secrets out of authored YAML and out of generated literal input text.

**Cancel run** terminates the owned CLI process group and waits for cleanup before releasing ownership. Runs time out after five minutes. After a crash the runner sweeps unfinished evidence and recorded tool processes on the next start; if ownership was retained, inspect `.tnt/device-ownership.lock`, stop its owned CLI/helpers, and only then remove the stale lock.

Declared reusable flows use flat `.yaml` filenames and the same literal app ID. Other external file references are unsupported.

Picker captures are ephemeral (at most eight), held in memory, and expire after two minutes or a runner restart. Ambiguous selectors cannot be saved until an explicit constraint or index identifies the candidate. Coordinate fallbacks are a deliberate choice and depend on layout.

Trash is stored under `.tnt/trash/<id>` and survives restart. There is no permanent-delete or expiry control in the UI.

Ordinary-run logs and screenshots may contain app data: retain them locally and review before sharing.

## AI settings

Save a provider key in the macOS keychain or for this session only. The workbench reports whether a key is saved; it does not display the key. Copilot authentication is your own `copilot login`, GitHub CLI, or environment — TnT only reads sign-in status. Do not put live keys in the repo or in shell history.

## Limits

- iOS on a local Mac only. You boot the simulator and install the app; TnT does not download runtimes or start Simulator for you.
- Mockoon does not infer or change the app’s API base URL.
- Unsupported or ambiguous Maestro command mappings are not executed as guesses.
- Scenario knowledge (purpose, expected outcome, and related notes) is stored per scenario; richer use of that knowledge in Ask AI is still being extended.

Deeper verification notes for individual features live under [docs/](docs/).
