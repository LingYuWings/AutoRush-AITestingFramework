<div align="center">

# AutoRush AI Tester

**A local-first test workbench for Web, Android, Windows desktop and HTTP APIs — with natural-language test cases executed by an AI agent.**

English | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)
![Node.js 20.19+](https://img.shields.io/badge/Node.js-20.19%2B-339933?logo=nodedotjs&logoColor=white)
![Platform: Windows](https://img.shields.io/badge/Platform-Windows-0078D4?logo=windows&logoColor=white)

</div>

---

## What is AutoRush?

AutoRush brings test cases, test plans, model-driven execution and run evidence into one workflow on your own machine.

Describe what to do and what you expect in plain language, or write precise structured steps. AutoRush runs them through the matching driver (browser, phone, desktop window or HTTP), checks the result against your expectation, and produces a report with step-by-step evidence.

- **Write tests the way you think.** A natural-language step such as *"Log in as the demo user and check that the order list is visible"* is carried out by a model that observes the page, picks one action at a time and verifies the expected result.
- **One plan, many platforms.** A single plan can mix Web, Android, desktop and API cases and run them in sequence against the targets you configure.
- **Evidence you can review.** Every step keeps screenshots, HTTP receipts or the model's decision trace. Reports export to JSON, HTML and JUnit XML.
- **Local and in your control.** The console and its API use loopback by default, with SQLite storage on your computer. Android Wi-Fi pairing uses a separate WSS listener that you enable in the console. Target access is configurable, and model endpoints can be local (llama.cpp, Ollama, LM Studio…) or any compatible remote service.

## Supported platforms

| Platform | Driver | Highlights |
| --- | --- | --- |
| **Web** | Playwright · Chromium | Headed or headless, locating, clicking, typing, selecting, waiting, screenshots |
| **Android** | AutoRush Portal app | QR-code pairing over USB or Wi-Fi, automatic reconnect, accessibility actions, live screen via ADB H.264 |
| **Windows desktop** | PyAutoGUI | Targets a chosen window, checks focus, clicks, keys, scrolls, pixel assertions |
| **HTTP API** | Built-in client | Collections, environments, auth, assertions, variable extraction, Postman / cURL import |

## How it works

```mermaid
flowchart LR
    Case["Test case<br/>natural language or structured"] --> Plan["Test plan<br/>targets + model budget"]
    Plan --> Mode{Execution mode}
    Mode -->|natural language| Agent["Model observes DOM / a11y tree / screenshot<br/>and picks one action at a time"]
    Mode -->|structured| Steps["Explicit actions and assertions"]
    Agent --> Driver["Web · Android · Desktop · API drivers"]
    Steps --> Driver
    Driver --> Evidence["Screenshots · HTTP receipts · decision trace"]
    Evidence --> Report["Report<br/>JSON · HTML · JUnit"]
```

1. **Write** a case in the console and save it as a draft.
2. **Approve** it. Approved versions are frozen, and later edits become a new draft version.
3. **Plan.** Pick approved cases, set the targets (URL, device, window, API environment) and, for natural-language cases, a verified model and its budget.
4. **Run** the plan once its pre-flight checks pass.
5. **Review** the report: pass / fail / error / blocked / skipped per case, with evidence for every step.

Natural-language runs are bounded by timeouts, round limits, cancellation and no-progress detection, and every model action is validated by the driver before it runs.

## Feature tour

- **Console**: a React web console, also available as an Electron desktop app, with light and dark themes.
- **Case management**: natural-language and structured modes, filtering by platform, versioning, approval and recoverable deletion.
- **Case import**: upload UTF-8 Markdown or XMind from **Case management → Import cases**, review source locations, edit candidates and create selected drafts in one batch. Download the Markdown template in the dialog or start from [`standard-cases.markdown`](examples/imports/standard-cases.markdown). Missing expectations and ambiguous source content need review; imports never approve or execute cases automatically. Failed batches roll back, and retrying a submission does not create duplicates.
- **Single-case debugging**: run a saved case from its list row, or use the editor's **Debug current content** action without saving. Configure targets and the model in the debug panel, inspect live progress, stop the run and review step evidence. The latest 20 debug records are separate from formal plans and reports; debugging does not save or approve the case.
- **API workbench**: a request editor with tabs, nested folders, environments and `{{variables}}`. It also has a collection runner with CSV/JSON data-driven iterations and a searchable run history. Any request or collection can be saved as an API test case.
- **Android devices**: pair a phone by scanning a QR code, reconnect after interruptions and watch the screen live. Configure a custom ADB path in System Settings.
- **Model settings**: discover local model servers, fetch model lists and verify text and vision capabilities.
- **[Optional team mode](examples/team/README.markdown)** adds isolated projects, membership roles, case assignments and reviews, defect and notification integrations, and Jenkins, GitHub Actions and GitLab CI triggers. Team projects run Web and API tests. Local mode remains the default.

## Quick start

**Requirements:** Python 3.11+ (3.12 recommended) · Node.js 20.19+ or 22.12+ · a model service for natural-language runs (no model weights are bundled).

### Windows

```powershell
git clone https://github.com/LingYuWings/AutoRush-AITestingFramework.git
cd AutoRush-AITestingFramework
py -3.12 -m venv .venv-dev

# First run: installs backend, frontend and Chromium, then starts everything.
.\script\windows\start.ps1 -Install `
  -WebHosts "127.0.0.1,localhost" `
  -LlmHosts "127.0.0.1,localhost"
```

Windows desktop automation is enabled by default and needs an interactive desktop session. Use `-DesktopAutomation:$false` to disable it. Stop any running backend before changing the desktop setting, which is read at startup. You can drop `-Install` on later runs.

For Electron development on Windows, run `.\script\windows\start-electron.ps1`. It starts the backend, Vite hot reload, and the desktop window with renderer DevTools. Use `-NoDevTools` to leave them closed, `-MainInspectorPort 9229` to attach a Node debugger to the Electron main process on `127.0.0.1:9229`, or `-CheckOnly` to verify dependencies without starting. If the default ports are occupied, pass `-FrontendPort 5174 -BackendPort 8001`. The launcher prints the log directory and stops its services when you close the app.

To build the Windows x64 installer, install the development dependencies above, run `.\.venv-dev\Scripts\python.exe -m pip install pyinstaller`, then run `.\script\windows\release.ps1` or `npm --prefix frontend run electron:dist`. The installer in `frontend/release/` includes the Python backend and Playwright Chromium. The installed app starts its own loopback backend on port `18000` and keeps its data under the Electron user-data directory. See `logs/backend.log` in that directory if the backend fails to start. Model weights and Android USB platform tools are configured separately.

When the verified local Qwen runtime and weights are installed under `artifacts/`, the Windows launcher enables on-demand loading for the saved `autorush-vision-2b`, `autorush-vision-4b` and `autorush-vision-8b` configurations at `http://127.0.0.1:8080/v1`. If that endpoint is offline, a plan or case-debug run starts an owned model process. Runs using the same profile share it, and the last run to finish or cancel releases the process and its GPU memory. Finish the current runs before starting a different owned profile. Existing external model servers keep their own lifecycle. The standalone `scripts/start-local-vision.ps1` launcher unloads idle weights after 30 seconds by default, configurable with `-IdleSeconds`.

### Linux and macOS

From the cloned repository, create the virtual environment and run the entry point for your OS. Bash and curl are required.

```bash
python3 -m venv .venv-dev
export AUTORUSH_ALLOWED_WEB_HOSTS=127.0.0.1,localhost
export AUTORUSH_ALLOWED_LLM_HOSTS=127.0.0.1,localhost
bash script/linux/start.sh --install  # Linux
# bash script/macos/start.sh --install  # macOS
```

On later runs, omit `--install` and open the console URL shown in the terminal. On Linux, if Chromium reports missing system libraries, install them with `.venv-dev/bin/python -m playwright install-deps chromium`. Native desktop automation is available on Windows.

### Local service addresses

| Service | Address |
| --- | --- |
| Console | <http://127.0.0.1:5173/> |
| API docs | <http://127.0.0.1:8000/docs> |
| Health check | <http://127.0.0.1:8000/health> |

API testing allows any HTTP(S) host by default for the local operator. To restrict it, enter a comma-separated list in **System Settings → Network → API host allowlist**, set `AUTORUSH_ALLOWED_API_HOSTS`, or pass `-ApiHosts` on Windows. Restart the backend to apply the list. Web and model hosts have separate allowlists.

System Settings groups network access, local storage and logs, execution, models, and integrations. Saved startup settings apply the next time the project launcher or bundled Electron backend starts. Explicit launcher arguments and environment variables take precedence. Source launchers store overrides in the ignored `autorush.settings.json` at the workspace root, and bundled Electron uses its user-data directory. `AUTORUSH_CONFIG_PATH` can select a different file. Secrets remain in the launch environment.

### Start with the in-app tutorial

Open **Tools → Tutorial** in the console sidebar for the test workflow and the prerequisites for each execution platform. Select **Guided tours** to choose from 12 tours covering the eight main pages, grouped under **Getting started**, **Test Workflow**, **API Testing**, and **Devices and configuration**. Use **End-to-end test workflow** to go from writing a case to reviewing a report.

Each step highlights a real control. The guide card and curved pointer move with the highlight as you use **Previous**, **Next**, or the left and right arrow keys. Press **Esc** to return to the tutorial. The tours respect your system's reduced-motion preference.

### Run the equipment request demo

Start the demo target from the repository root.

```bash
python demo/serve.py
```

With AutoRush running, open a second terminal and run `python demo/run_flow.py --headed`. The walkthrough creates and approves two structured cases, runs a plan, and exports a report with screenshots and HTTP evidence. See the [demo guide](demo/README.md) for ports and report locations.

A small in-memory demo service is included for experimenting with the API workbench and API test plans:

```powershell
python examples/local_api_service.py --port 8765
```

Sample case definitions for every platform are in [`examples/`](examples/).

### Android Portal

The Android Portal app and a demo app live in [`android/portal/`](android/portal/). Build them with:

```powershell
.\scripts\setup-android.ps1 -AcceptSdkLicense   # read and accept the Android SDK licence first
.\scripts\build-android.ps1
```

Built APKs and their SHA-256 checksums are saved in the local `release/` directory: `autorush-portal-debug.apk` (Portal) and `autorush-fixture-debug.apk` (demo app). This directory is ignored by Git; these are debug builds, not production releases.

#### Pair a phone

To pair over Wi-Fi, connect the computer and phone to the same local network.

1. In the console, open **Android Devices → Connect to local pairing service**.
2. Select **Remote WSS → Same Wi-Fi · Run WSS on this computer**. If the listener is stopped, select **Start local WSS service**.
3. Enter the package names allowed for testing and select **Generate pairing QR code**. Scan the code in Portal, confirm the pairing, and enable its accessibility service before running UI tests.
4. Once the device appears online in the console, copy its device ID into an Android test plan.

For USB pairing, connect the phone and accept its USB debugging prompt. In **Android Devices**, connect to the local pairing service, choose **Local USB**, select the authorised device and generate the pairing QR code. To connect through an existing remote server, select **Remote WSS → Existing domain and TLS service** and enter that server's `wss://` endpoint.

#### Automatic reconnect

- **On the phone**, Portal 0.5.2 retries saved USB, local Wi-Fi and remote WSS connections while auto-reconnect (**自动回连**) is enabled. A manual disconnect pauses retries until you connect again. After a phone reboot or force stop, open Portal to resume the saved pairing.
- **On the PC**, the local WSS listener starts again with the backend once you enable it in **Android Devices**. If you enabled the listener before this update, start it once in the updated console to save that preference. Keep the pairing database and TLS identity files so existing phones can reconnect. If the local address changes, Portal can rediscover the listener through mDNS when the network allows multicast traffic between the phone and PC. It checks the saved server identity before reusing the device credential.
- **Over USB**, the backend restores the tunnel when an authorised ADB device matches the saved Portal identity. If an older USB pairing fails to recover after reconnecting the cable, pair the phone again to record its ADB binding.

#### Configure ADB

AutoRush looks for ADB in the project or app installation and common Android SDK locations, then checks `PATH`. If ADB lives elsewhere, set **System Settings → Execution → ADB path** to the absolute path of the ADB executable, its `platform-tools` folder, or the SDK root. The Electron app can browse for a file or folder. Restart the backend through the project launcher, or restart the packaged app, to apply the setting. You can also set `AUTORUSH_ADB_PATH` in the launch environment.

For an existing source checkout, reinstall the backend package in your project virtual environment to pick up the LAN discovery dependency. On Windows, run `.\.venv-dev\Scripts\python.exe -m pip install -e .\backend`.

## Project layout

```text
backend/          FastAPI service, case contracts, runners, model integration and platform drivers
frontend/         React console and Electron shell
android/portal/   Android Portal and demo app
script/           Windows, Linux and macOS launchers
scripts/          Android build, APK verification and local model tools
examples/         Sample cases and a local demo API service
demo/             Equipment request app and an end-to-end test walkthrough
```

Databases, reports, screenshots, logs, models and credentials are generated locally and kept out of version control.

## Acknowledgements

The Android connection and screen-mirroring design draws on ideas from [Smart-AI-Bot](https://github.com/rejigtian/Smart-AI-Bot). AutoRush is built on open-source projects including Playwright, PyAutoGUI, FastAPI and React.

## License

Released under the [MIT License](LICENSE). Third-party components are subject to their own licences.
