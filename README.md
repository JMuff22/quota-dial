# Agent Timer

Agent Timer is a compact desktop window for AI subscription quotas. A ring shows the percentage used in each reported window. The reset countdown has the local date and time on hover. **Pin** keeps the window above other apps. The refresh button checks immediately, and the app also checks every five minutes while it is open.

On macOS, open the DMG and drag Agent Timer into Applications. The local build uses an ad-hoc signature. On Debian or Ubuntu, use `sudo apt install ./Agent-Timer-0.1.0-amd64.deb`.

## Provider connections

Agent Timer looks for the provider CLIs at launch. It reuses each CLI's existing sign-in and makes quota requests without sending model prompts.

- **Codex** uses the local Codex App Server. Sign in with `codex login` and select ChatGPT.
- **Claude Code** reads the English `/usage` screen in the CLI's safe mode. Sign in with `claude auth login`. If Agent Timer reports a trust prompt, open Claude Code normally in a folder you trust, then refresh.
- **Grok Build** reads the included subscription-credit pool through the installed Grok CLI. Sign in with `grok login`. The billing extension can vary across CLI versions.

The recommendation compares the smallest remaining percentage across each model's reported quota windows. When two candidates tie, an earlier reset wins. The result reflects reported headroom. Plans use different allowance sizes and units.

## Builds

Requires Node.js 22.12 or newer. Run `npm ci`, then `npm test`.

- macOS DMG on macOS with `npm run build:mac`. Pass `-- --arm64` or `-- --x64` to select the architecture.
- Debian package with `npm run build:linux -- --x64`.
- Developer preview with `npm start -- --demo` to show sample windows.
