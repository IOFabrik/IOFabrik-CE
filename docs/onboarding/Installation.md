# Install IOFabrik on Windows

> Install, update, or remove the supported Windows x64 application.

Download `iofabrik-amd64-installer.exe` from the
[latest IOFabrik release](https://github.com/IOFabrik/IOFabrik-CE/releases/latest).
The installer is for Windows x64. The separately published
`iofabrik-windows-amd64.exe` is the application update artifact; use the
installer for your first installation.

1. Open the downloaded installer and review the license agreement.
2. Follow the installer steps. The default location is
   `%LOCALAPPDATA%\IOFabrik\app` for your Windows account.
3. Launch **IOFabrik** from the Start menu or desktop shortcut.
4. Complete the in-app setup for the project tools you need.

Keep Windows security protection enabled. If Windows blocks the installer,
check that it came from the official release and review its digital signature
in the file's Properties. Contact support if the signature is missing or invalid.

## Prepare for ACD previews

**Generate preview** and **Rebuild ACD** need these programs on the same computer:

- Studio 5000 Logix Designer in the version of your project
- Logix Designer SDK 2.01, activated
- .NET 10 x64 runtime

You can install them before or after IOFabrik. IOFabrik takes two Rockwell files
from the SDK installation when you first generate a preview or rebuild an ACD.
You do not need these programs to open a preview.

## Get updates

Production Windows x64 builds check for stable releases at startup and every
six hours. To check manually, select the **App settings** gear at the bottom
left, then select **Check for updates**.
The update window shows download and verification progress. Choose
**Restart & Apply** when the update is ready.

An update from this window replaces only the application. If **Generate preview**
then reports that the preview tools are missing or changed, download and run the
latest installer.

A skipped version is remembered until the application exits. Development builds
and other platforms do not self-update. Older versions that use the retired
release feed should be upgraded by running the current installer.

## Uninstall

Remove IOFabrik from Windows **Settings**, then **Apps**, then **Installed apps**.
The uninstaller offers an optional action to remove user data; select it only
if you also want to remove application settings and local tool data.

Related: [Auto-updater](../technical/infrastructure/Auto-Updater.md) | [Build and release](../technical/guides/Build%20and%20Release.md)
