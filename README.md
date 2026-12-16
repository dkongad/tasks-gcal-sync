# Tasks to Google Calendar

A simple Obsidian Plugin that automatically detects dated tasks in your Obsidian vault and sync them to Google Calendar through your own private Google Apps Script.

## Features

- **Flexible task syntax**
  - Obsidian Tasks emoji dates: `📅 2026-12-16` (due), `⏳ 2026-12-16` (scheduled), `🛫 2026-12-16` (start)
  - Dataview inline fields: `[due:: 2026-12-16]`, `(scheduled:: 2026-12-16)`, `[start:: 2026-12-16]`
  - Plain ISO dates: `- [ ] Submit report 2026-12-16` (ignores completion `✅` and creation `➕` dates)
  - Optional times: time ranges (`14:00-15:00`, `⏰ 09:00 - 10:30`, `@14:00-15:00`) or single start times (`📅 2026-12-16 14:30`, `⏰ 14:30`, `@14:30`) using a configurable default duration
- **Duplicate-free**: Each event is associated with an unique taskID.
- **Define your own scope**: Sync your whole vault or limit to specific folders and/or tags.
- **Flexible triggers**: Sync on demand via the command palette, an optional button, on vault startup, on a fixed interval, or at specific daily times.
- **Desktop and mobile support**


## Setup (1-3 minutes)

### Step 1: Deploy your Google Apps Script

You host the small sync endpoint in your own Google account using [`apps-script/Code.gs`](apps-script/Code.gs):

1. Open [Google Apps Script](https://script.google.com) and select **New project**.
2. Replace the default contents of `Code.gs` with the full contents of [`apps-script/Code.gs`](apps-script/Code.gs) from this repository and save.
3. Configure your secret token (choose either method):
   - **Automatic**: Select `generateSyncToken` in the toolbar dropdown and click **Run**. Authorize Google Calendar access when prompted, then copy the generated `SYNC_TOKEN` from the execution log (or from **Project Settings → Script Properties**).
   - **Manual**: Open **Project Settings** (gear icon) → **Script Properties** → **Add script property** with Property `SYNC_TOKEN` and a strong random password as Value.
4. *(Recommended)* In **Project Settings**, check **Show "appsscript.json" manifest file in editor** or verify that the project's **Time zone** matches your Google Calendar time zone so all-day events land on the expected date.
5. Select **Deploy → New deployment**:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone** *(required so Obsidian can send POST requests; every request is authenticated using your `SYNC_TOKEN`)*
6. Select **Deploy**, authorize your account if prompted, and copy the **Web app URL** (ends with `/exec`).

> **Note:** Never share or commit your personal `SYNC_TOKEN` or Web app URL.

### Step 2: Configure the plugin in Obsidian

1. Open **Settings → Community plugins** and enable **Tasks to Google Calendar**.
2. Open **Settings → Tasks to Google Calendar** and fill in:
   - **Web app URL**: Paste the `/exec` URL from Step 1.
   - **Secret token**: Paste your `SYNC_TOKEN`.
   - **Target calendar name**: Enter a calendar name (default: `Obsidian Tasks`; created automatically if it does not exist) or `primary` for your default Google Calendar.
3. Select **Test connection** to confirm Obsidian can reach your script and access the target calendar.
4. Optionally configure **Folders to scan**, **Tag filter**, **Completed tasks**, **Delete removed tasks**, **Default event duration**, **Auto-sync schedule** (fixed interval or specific times of day), **Sync on startup**, and **Show ribbon icon**.
5. Run **Tasks to Google Calendar: Sync tasks now** from the Command Palette or click the calendar icon in the left ribbon.

## Installation

### From Community Plugins 

1. Open **Settings → Community plugins → Browse**.
2. Search for **Tasks to Google Calendar**.
3. Select **Install**, then **Enable**.

### Using BRAT (beta testing)

1. Install the [BRAT](https://github.com/TfTHacker/obsidian42-brat) plugin.
2. Open **Settings → BRAT → Add Beta plugin**.
3. Enter `https://github.com/dkongad/tasks-gcal-sync` and select **Add Plugin**.

### Manual installation

1. Download `main.js` and `manifest.json` from the latest GitHub release.
2. Copy both files into `<your-vault>/.obsidian/plugins/tasks-gcal-sync/`.
3. Reload Obsidian and enable **Tasks to Google Calendar** under **Settings → Community plugins**.

## Privacy & network disclosure

- **External service used**: This plugin communicates only with the **Google Apps Script Web App URL** that you personally deploy in your own Google account (`https://script.google.com/macros/s/.../exec`).
- **When network requests occur**: Requests are made only when you manually run a sync, select **Test connection**, or enable **Sync on startup** / an **Auto-sync schedule** (fixed interval or daily times). No network requests occur if the plugin is unconfigured.
- **Data transmitted**: Only the extracted task fields matching your configured filters—task title, date/time, completion status, inline tags, source file path and line number, and a deterministic task ID—along with your configured target calendar name and `SYNC_TOKEN`. Full note contents and unmatched files are never sent.
- **No third parties or telemetry**: No data is sent to the plugin author or any third-party analytics or relay service.
- **Local storage**: Your Web app URL and secret token are stored locally in `<your-vault>/.obsidian/plugins/tasks-gcal-sync/data.json`. Do not commit `data.json` to public repositories.

## Development

```bash
npm install
npm run dev      # Watch mode
npm run build    # Type-check + production bundle (main.js)
npm run lint     # Run ESLint with eslint-plugin-obsidianmd
```

## License

Released under the [MIT License](LICENSE).

## Acknowledgments

This effort was supported in part by complimentary access to Google Antigravity to accelerate development workflows. 

