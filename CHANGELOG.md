# Changelog

## 0.2.9

- Read Claude reset times again: newer Claude Code `/usage` output appends progress text such as `· 4h 29m of 5h` after the reset time.

## 0.2.8

- Recommend the model whose remaining quota would be lost soonest, ranking usable headroom per hour until its longest window resets, so refilling 5-hour windows no longer dominate.
- Treat a banked reset that expires before the weekly reset as the deadline for current headroom, and suggest using it up before redeeming.
- Warn in the recommendation when a redeemable reset expires within a day.
- Raise the smallest UI text to 11px.

## 0.2.7

- Rename Agent Timer to Quota Dial and add the tagline “AI usage and resets at a glance.”

## 0.2.6

- Save preferences and Claude offers to a versioned settings file that can be backed up or moved.
- Import preferences and offers from existing installations on first launch.

## 0.2.5

- Request macOS notification permission when expiry reminders are enabled.

## 0.2.4

- Update countdown labels in place and skip visual timer updates while the window is hidden.
- Avoid repeatedly polling an elapsed quota window and stagger heavy provider checks to reduce peak memory.

## 0.2.3

- Add opt-in desktop reminders for expiring redeemable resets.
- Edit saved Claude reset types and expiration dates in place.
- Test branch changes and build tagged DMG and Debian artifacts with GitHub Actions.

## 0.2.2

- Add a saved choice between used and remaining percentages in quota rings.

## 0.2.1

- Show the device-local scheduled reset time below each countdown.
- Preserve reset instants through UTC, including Claude CLI dates with named time zones and copied EET/EEST expiry text.
- Load provider icons from installed macOS apps and document local development, release builds, and data storage.

## 0.2.0

- Show individual Codex banked resets and their expiration times when the App Server provides them.
- Save and remove Claude reset offers copied from Settings → Usage.
- Consider expiring offers, natural reset timing, and quota restored in the model recommendation.
- Add System, Light, and Dark appearance settings and use the Codex and Claude application icons.
- Build installers from a clean, tagged Git snapshot and include the source commit in the app.

## 0.1.0

- Introduce automatic CLI detection, quota rings, and reset countdowns for Codex, Claude Code, and Grok Build.
- Recommend a model by its quota headroom and provide a pin control.
- Build an Apple Silicon DMG and amd64 Debian package.
