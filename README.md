# Trackify Sender Desktop

Send email campaigns from your own computer through your own SMTP mailboxes, with
Trackify open & click tracking, unsubscribe links and suppression sync.

- **Magic setup:** "Connect to Trackify" opens trackify.email/desktop/connect with a code to approve.
- **Mailboxes:** your own SMTP (Gmail/Workspace, Outlook/365, Hostinger, Brevo, Amazon SES…), tested before saving.
- **Campaigns:** paste or import CSV, personalise with `{{first_name}}`, `{{name}}`, `{{email}}`, any CSV column, `{{unsubscribe}}`.
- **Sending:** per-mailbox hourly/daily limits, rotation, random delay, pause/resume, live log, CSV export.
- **Compliance built in:** unsubscribe link + one-click header, postal address footer, consent confirmation,
  account suppression list (unsubscribes and bounces) synced with Trackify.

## Security
- Window runs with `contextIsolation`, `sandbox`, no Node integration, strict CSP, navigation blocked.
- Only a fixed list of actions is exposed (`src/preload.js`), each validated in `src/main.js`.
- Trackify token and SMTP passwords are encrypted with the OS keychain (Electron `safeStorage`) and never shown to the window.
- The app only talks to Trackify's API over HTTPS and to the SMTP servers you add.

## Build installers (GitHub Actions)
1. Create a GitHub repository (public is fine: no secrets are in this code).
2. Upload this folder's contents (including the hidden `.github` folder).
3. Go to **Releases → Draft a new release**, create tag `v1.0.0`, publish.
4. The **Actions** tab builds `Trackify-Sender-Setup.exe` (Windows) and `Trackify-Sender.dmg` (macOS) in ~10 minutes
   and attaches them to the release.
5. Copy the two download links into **Trackify Admin → Settings**: `desktop_windows_url`, `desktop_mac_url`, `desktop_version`.

Without code-signing certificates the installers are unsigned: Windows shows "Windows protected your PC" → *More info → Run anyway*;
macOS: right-click the app → *Open*. Add certificates later as repository secrets (`CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`,
`APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) to remove the warnings.

## Run locally
```
npm install
npm start
```
