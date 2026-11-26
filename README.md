# Agent Timer

Agent Timer is a compact desktop window for AI subscription quotas. Each ring shows the percentage used and a reset countdown. Hover over a countdown for its local date and time. **Pin** keeps the window above other apps. Agent Timer checks quota on launch and every five minutes. Use the refresh button to check sooner.

On macOS, open the DMG and drag Agent Timer into Applications. The local build uses an ad-hoc signature. On Debian or Ubuntu, use `sudo apt install ./Agent-Timer-0.2.0-amd64.deb`.

## Provider connections

Agent Timer reuses each CLI's existing sign-in and reads quota without sending model prompts.

- **Codex** reads usage and earned resets through the local [Codex App Server](https://learn.chatgpt.com/docs/app-server). Sign in with `codex login` and select ChatGPT. The server can return a balance with fewer expiry rows.
- **Claude Code** reads the English `/usage` screen in the CLI's safe mode. Sign in with `claude auth login`. If Agent Timer reports a trust prompt, open Claude Code normally in a folder you trust, then refresh. Claude publishes one-off offer expirations in [Settings → Usage](https://claude.ai/settings/usage). Click **Add Claude reset** and paste the expiry, for example `Dec 11, 12:00 AM GMT+2`. Remove the entry after redemption.
- **Grok Build** reads the included subscription-credit pool through the installed Grok CLI. Sign in with `grok login`. The billing extension can vary across CLI versions.

The recommendation compares the tightest reported quota window for each model. On a tie it favors an earlier scheduled reset. A banked reset can change the recommendation when it expires within 48 hours or the model is blocked. The app estimates whether the offer would restore at least 30 percentage points in the tightest window and whether that window would reset on its own first. Recommendations that depend on redeeming an offer are conditional. Redeem offers in provider settings.

The provider icons are sized from the installed Codex and Claude macOS application assets. They identify the respective products.

## Builds

Requires Node.js 22.12 or newer. Use `npm ci` and `npm test` for development. Run `npm start -- --demo` for a preview with sample usage.

Release builds require a clean checkout at a tag in the form `vMAJOR.MINOR.PATCH`. The build archives that exact commit, installs from the lockfile, runs the tests, and derives the app and installer version from the tag. Hover over the version in the app footer to see the source commit.

- On macOS, run `npm run build:mac -- --arm64` for the Apple Silicon DMG.
- Run `npm run build:linux -- --x64` for the amd64 Debian package.

See the [changelog](CHANGELOG.md) for version history.
