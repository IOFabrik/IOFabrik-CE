# Auto-updater

IOFabrik checks for and installs updates through Wails v3 in production Windows
x64 builds.
`services/app_update_service.go` exposes `GetCurrentVersion()` and
`CheckForUpdates()`. Development builds, macOS, Linux, and Windows ARM64 do not
perform self-updates. Build releases that support updates with the native Windows tasks. The Docker
Windows build is outside the supported update workflow.

## Checking and installing

`main.go` uses `app_update.go` to configure the GitHub provider for `IOFabrik/IOFabrik-CE`,
with `Prerelease: false`, `ChecksumAsset: "SHA256SUMS"`, and the built-in window.
The current version comes from `main.Version`, with surrounding whitespace and
one leading `v` removed.

At startup, the application hook runs a silent `Check()`. A timer repeats the
check every six hours. A mutex serializes manual and background operations. If
a background check finds no release or encounters a provider error, it does not
open a window. The app logs provider errors.

When a check finds a release, it calls `CheckAndInstall()`. Wails opens its
update window, downloads the executable, verifies it and stages it. The user
chooses **Restart & Apply** to replace the running version.

The update does not replace Git, Git LFS, or LDSDK Helper. After an update that
pins another helper version, previews require a run of the full installer.

The **App settings** menu shows the current version and **Check for updates** on
production Windows x64 builds. Wails' skip-version choice lasts only for the
current session. No update preference is persisted in `AppSettings`.

The app leaves Wails' `Config.CheckInterval` unset because its periodic check opens a
window even when the application is current. Shutdown cancels the coordinator
context, stops the timer, and removes the lifecycle subscription.

## Release assets

Stable releases use a `vX.Y.Z` tag and these exact assets:

- `iofabrik-windows-amd64.exe`: signed executable for in-place updates.
- `iofabrik-amd64-installer.exe`: signed NSIS installer for first installation.
- `SHA256SUMS`: SHA-256 hashes of exactly those two files, with their unversioned names.

Wails excludes installer assets when selecting the executable. The provider wrapper
requires a SHA-256 digest from `SHA256SUMS`. Wails beta.16 otherwise treats a
missing checksum asset as optional. Wails verifies downloaded bytes before staging an update.
Authenticode is validated during release preparation; checksum verification is
the application's update verification mechanism. No Ed25519 manifest or
`update.json` feed is used.

Run `scripts/create-release.sh` in Git Bash on Windows. It stages the required
files, calls `verify-release.ps1` to verify timestamped Authenticode signatures
before hashing, and validates the staged checksums. `--validate-only` checks
existing output without rewriting it. After validation, `--upload` creates a
draft on GitHub and publishes it after all three assets upload. See [Build and release](../guides/Build%20and%20Release.md).

## Windows installation metadata

NSIS installs per user under `%LOCALAPPDATA%\IOFabrik\app`. It removes
any legacy `cz-updater.exe` on installation. The application updates
`DisplayVersion` in the per-user uninstall entry at startup after an update;
a missing entry is a no-op. Generated NSIS metadata uses
`Software\Microsoft\Windows\CurrentVersion\Uninstall\IOFabrikIOFabrik`.
Wails derives that final key component by joining the configured company name
and product name. Both values are `IOFabrik`, so the repeated name is the
expected generated key. Version synchronization also checks the legacy
`ControlZebraControlZebra` key for copies updated in place. Only the entry whose
`DisplayIcon` matches the running executable receives the new version.

Running the new installer retires previous shortcuts and registered installs at the known
ControlZebra default locations; custom install locations remain intact.

The app passed a Windows x64 0.0.1 to 0.0.2 update test under its previous branding.
The IOFabrik installer and upgrade still require a native Windows smoke test.

## Verification

```bash
go build ./...
go test . ./services/...
go test ./scripts/publish-release
python3 scripts/test-create-release.py
node --test scripts/generate-windows-version-info.test.mjs
```

On Windows, run `powershell -NoProfile -File scripts/test-verify-release.ps1`
for verifier regression tests. These simulate signature results; they do not
replace verification of real signed release artifacts.

The extracted Windows verification bundle can run all native updater checks in
one command:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\test-updater-windows.ps1
```

Keep `updater.test.exe`, `services.test.exe`, `test-verify-release.ps1`, and
`verify-release.ps1` beside the runner. Use 64-bit Windows PowerShell.

For end-to-end validation on Windows x64:

1. Install version N with NSIS, then publish N+1.
2. Check for updates and choose **Restart & Apply**.
3. Verify that Settings and Installed Apps show N+1, shortcuts launch the app and
   uninstall works.
4. Confirm that a corrupted download fails before replacement and leaves N runnable.
5. Confirm that stable clients do not receive prereleases and no legacy sidecar
   remains.

Use an isolated release source for corruption and prerelease tests. Do not modify
the public stable release.

## Troubleshooting

- A missing **Check for updates** button means the binary is a development build
  or is not running on Windows x64.
- A stable client ignores draft and prerelease releases and versions that are not
  newer than its embedded version.
- A verification-information error means the selected executable has no valid
  SHA-256 entry in `SHA256SUMS`; the current installation remains runnable.
- A missing uninstall registry entry does not block updates. It usually means the
  executable was run without the NSIS installer or came from an older install
  path. Run the current installer to restore the supported Installed Apps entry.

See [AppUpdateService](../backend/services/AppUpdateService.md),
[Build and release](../guides/Build%20and%20Release.md) and
[Installation](../../onboarding/Installation.md) for service, release and setup details.
