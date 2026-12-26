# IOFabrik Community Edition

IOFabrik is a desktop Git client for PLC and HMI projects. Keep editing in your engineering software. Use IOFabrik to see what changed, save a revision locally, and review it with your team on GitHub.

[Download for Windows x64](https://github.com/IOFabrik/IOFabrik-CE/releases/latest) · [User guide](https://iofabrik.com/docs/) · [Developer documentation](docs/HOME.md) · [Discussions](https://github.com/orgs/IOFabrik/discussions)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://iofabrik.com/img/diff-screenshot-dark.png">
  <img src="https://iofabrik.com/img/diff-screenshot-light.png" alt="A Logix Designer rung with a changed operand and a contact moved from a parallel branch into series. Red marks removals and green marks additions.">
</picture>

## Save your first revision

Download `iofabrik-amd64-installer.exe` from the [latest release](https://github.com/IOFabrik/IOFabrik-CE/releases/latest). Review the release notes for verification details and follow the [Windows installation guide](https://iofabrik.com/docs/getting-started/installation/). You can work locally without a GitHub account.

1. In **Getting started**, select **Check supporting tools** to check Git and Git LFS.
2. Select **Choose project folder** and open the folder you already use for your project.
3. If the folder isn't a Git repository yet, select **Set up project**, then **Create Project**. Confirm your name and email if prompted. IOFabrik saves the first snapshot in place, using the folder's ignore rules.
4. Select **Continue to project**. Make a change in your engineering software and save the file.
5. In IOFabrik, review **Changed files**. Select the files you want to save, describe the change, and choose **Save Changes**.

Open **Timeline** to inspect the new revision. Unselected changes stay in your working folder.

To share your work, [connect to GitHub](https://iofabrik.com/docs/getting-started/first-time-setup/connect-accounts/). If the project has no remote repository, select **Set up GitHub** in **Getting started** to create one. Choose **Sync** to share saved revisions and get your team's changes.

## Review a change

- **Logix Designer exports.** Open an `.L5X` file in the **Project Organizer** to inspect routines, tags, and data types. Compare changed ladder rungs in context. Choose **Raw** to check XML that the visual comparison may omit.
- **Drawings and other files.** Compare electrical drawing PDFs, images, and text alongside the controller changes in the same revision.
- **Team reviews.** Open a [Change Request](docs/product/Change%20Requests.md) to review a GitHub pull request. **Diff** shows the author's changes. **Merged Preview** shows the proposed result when IOFabrik can prepare it.

### Share a Studio 5000 preview

You can save an `.ACD` file on its own. To let teammates inspect its logic without Studio 5000, save the file and its complete [preview folder](docs/technical/infrastructure/ACD%20Pairing.md#generating-a-preview) together.

**Generate preview** replaces the entire sibling folder. For example, generating a preview for `Pump.ACD` replaces everything in `Pump.preview/`, including manual edits. Keep other files outside that folder.

Generation requires Windows x64, the .NET 10 x64 runtime, an activated Logix Designer SDK 2.01, and a compatible Studio 5000 Logix Designer installation. Installers after [v0.0.1](https://github.com/IOFabrik/IOFabrik-CE/releases/tag/v0.0.1) include the [LDSDK helper](https://github.com/IOFabrik/LDSDK-Service). IOFabrik takes two Rockwell files from your SDK installation, because it does not ship them. Opening a verified preview requires no SDK.

## Build from source

Follow [Development setup](docs/onboarding/Development%20Setup.md) to install Go, Node.js, Wails, and Task. The frontend installs the pinned [Ladder Visualizer](https://github.com/IOFabrik/ladder-visualizer) revision automatically. See [Build and release](docs/technical/guides/Build%20and%20Release.md) for platform packages and [Testing guide](docs/technical/guides/Testing%20Guide.md) for focused checks.

## Get help

Search [existing issues](https://github.com/IOFabrik/IOFabrik-CE/issues) for known problems. For suspected vulnerabilities, follow the [private reporting instructions](SECURITY.md). Keep credentials and customer project files out of public reports.

## License

IOFabrik Community Edition uses the [GNU Affero General Public License, version 3 or later](LICENSE) (`AGPL-3.0-or-later`). Third-party components retain their own licenses. For an earlier release, see the license that shipped with that version.
