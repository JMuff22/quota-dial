# Agent Timer

Agent Timer is a desktop widget for comparing AI subscription quotas. It shows how much of each provider's allowance you've used, when it resets, and which signed-in model has the most headroom.

Use the selector next to **Usage windows** to show the percentage used or remaining. Quota windows show a countdown and the reset's date, time, and time zone on the current device. The app uses UTC timestamps for comparisons and for saved reset offers, so the countdown follows the same instant if you travel or change time zones. Click **Pin** to keep the widget above other windows, or choose **System**, **Light**, or **Dark** in the toolbar.

## Install

- **macOS 13 or later** on Apple Silicon. Open the `.dmg` and drag Agent Timer to Applications. Local release builds are ad-hoc signed and unnotarized.
- **Debian or Ubuntu desktop** on amd64. Run `sudo apt install ./Agent-Timer-0.2.5-amd64.deb` from the directory containing the package.

Install and sign in to the provider CLIs you want to track. Agent Timer checks at launch and every five minutes while open. The refresh button lets you check sooner.

## Provider connections

| Provider | Setup | Data shown |
| --- | --- | --- |
| Codex | Run `codex login` and select ChatGPT | Usage windows and banked resets from the [Codex App Server](https://learn.chatgpt.com/docs/app-server). Some CLI versions report a reset count with fewer expiry rows. |
| Claude Code | Run `claude auth login` | Usage from the CLI's English `/usage` screen in safe mode. If Claude asks to trust a folder, open Claude Code normally in a folder you trust, then refresh Agent Timer. |
| Grok Build | Run `grok login` | The included subscription credit pool from the installed CLI. Availability depends on the CLI version and subscription. |

Claude publishes one-off offer expirations in [Settings → Usage](https://claude.ai/settings/usage). Click **Add Claude reset** and paste an expiry such as `Dec 11, 12:00 AM GMT+2` or `11 Dec, 00:00 EET`. A date without a time zone is taken in the device's local zone. Use **Edit** to fix a saved expiry or reset type. Remove the saved entry after redemption.

**Expiry reminders** are off by default. Choose **1 hour before** or **24 hours before** under **Redeemable resets**. Keep Agent Timer running for reminders. On macOS, allow notifications when prompted after enabling reminders. If you previously declined, allow Agent Timer in System Settings → Notifications. Agent Timer can remind you about saved Claude offers and Codex offers with a reported expiry. The widget also shows when offers are due soon.

Recommendations compare the tightest reported usage window for each available model. Ties favor an earlier scheduled reset. A redeemable offer can change the recommendation if it expires within 48 hours or the model is blocked, and the app estimates it would restore at least 30 percentage points before the relevant window resets on its own. Redeem offers directly in provider settings.

## Privacy

Agent Timer reuses the sign-ins managed by the installed provider CLIs. The app asks those CLIs for quota data and creates no model prompts. Saved Claude offers and interface preferences stay in local Electron storage. Agent Timer has no telemetry or server of its own. On macOS it loads provider icons from the apps installed on the device and otherwise shows letter icons.

## Develop

Install Git, Node.js 22.12 or later, and npm. From the project root:

```sh
npm ci
npm test
npm start
```

Run `npm start -- --demo` to preview the widget with sample data and no active provider sign-ins.

## Build a release

Release builds require a clean Git checkout at a `vMAJOR.MINOR.PATCH` tag. The build exports that commit's tracked files, installs the locked dependencies, runs the tests, and takes the app and installer version from the tag. Hover over the app footer version to see the source commit.

```sh
git switch --detach v0.2.5
# On macOS, using the macOS disk image and signing tools.
npm run build:mac -- --arm64
# For an amd64 Debian package.
npm run build:linux -- --x64
```

Installers appear in `dist/`. The first build downloads Electron and the packaging tools. On macOS, build on the host rather than in a sandbox that restricts Apple DiskImages. If a user npm configuration causes an `EALLOWSCRIPTS` error during the build, rerun with `npm_config_userconfig=/dev/null`.

GitHub Actions runs tests on branch pushes and pull requests. Pushing a version tag builds the Apple Silicon DMG and amd64 Debian package after the tests pass. The installers are available as artifacts in the workflow run and can be attached to a GitHub Release.

See the [changelog](CHANGELOG.md) for release history.
