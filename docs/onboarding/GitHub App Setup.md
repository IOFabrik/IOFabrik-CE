# Set up the IOFabrik GitHub App

The desktop app uses a GitHub App user access token for GitHub API calls and Git over HTTPS. Users authorize the app in their browser. A repository owner or organization administrator installs the app and chooses which repositories it can access.

## Register the app

1. Open the publishing organization's **Settings > Developer settings > GitHub Apps**.
2. Select **New GitHub App**. Enter the app name and its public homepage.
3. Enable **Device Flow** and keep user access token expiration enabled. Leave the callback URL and installation-time OAuth prompt unset. The desktop app uses the device flow for sign-in and refresh.
4. For a pilot, disable **Webhook > Active**. Choose **Only on this account** for an organization-only pilot.
5. Set the repository permissions below. Create the app and copy its public **Client ID**.

- **Metadata** with **Read-only** access for identifying repositories and listing them.
- **Contents** with **Read and write** access for clone, fetch, push, and Git LFS over HTTPS.
- **Pull requests** with **Read and write** access for Change Requests.
- **Repository creation** with **Read and write** access for creating repositories. Use this permission when available. GitHub also accepts **Administration** with **Read and write** access for the creation endpoints.

GitHub requires **Workflows** write permission to push changes to files under `.github/workflows`. Add it only if supporting that workflow is part of the rollout.

The desktop integration needs the public Client ID. Keep client secrets, private keys, and webhook secrets out of desktop builds. [Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) · [Choose permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app#choosing-permissions-for-git-access) · [Repository endpoints](https://docs.github.com/en/rest/repos/repos)

## Build and test a pilot

1. Set `IOFABRIK_GITHUB_APP_CLIENT_ID` to the pilot Client ID in your development environment. The desktop app reads it at startup.
2. For a distributable build, pass the same variable to the build. The build injects it as `-X iofabrik/services.GitHubAppClientID=<client-id>`.
3. Install the app on a test account or organization. Use selected repositories for the first checks.
4. In IOFabrik, select **Connect to GitHub**. Open the verification page, enter the device code, and authorize the app.
5. Verify repository browsing and the default branch. Clone a private repository with an LFS file, fetch a remote change, and push a local change. Confirm the selected repository works and a private repository outside the installation stays inaccessible.
6. Open a Change Request. Verify the review status, changed files, and duplicate handling. Cancel a second sign-in and confirm sign-out clears the local connection.
7. Test publication in both an eligible personal account and an organization. Verify that the installation grants access to the new repository before the first push. For a selected-repositories installation, add the new repository to the installation and use **Sync** if the first push cannot proceed.
8. Verify refresh after token expiration, and reconnect after revoking the user's authorization in GitHub settings. Run these checks on Windows with the packaged Git and Git LFS. Repeat on supported macOS and Linux builds before release.

GitHub limits access to the intersection of the user's access and the app installation. GitHub can return a successful sign-in with no repository installations. New connections use HTTPS. Existing SSH remotes continue to use SSH credentials. [Device flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app#using-the-device-flow-to-generate-a-user-access-token) · [Token refresh](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens)

## Roll out to other GitHub accounts

1. Make the production GitHub App installable on **Any account**. Share the [IOFabrik Desktop install link](https://github.com/apps/iofabrik-desktop/installations/new) with users.
2. Install the app separately on each personal account or organization that owns the private repositories you want to use. Choose **All repositories** or **Only select repositories** for each installation. An organization owner may need to approve access.
3. In IOFabrik Desktop, select **Connect to GitHub** and authorize the app. In **Browse GitHub**, use **Set up repository access** or **Manage repository access** to open GitHub. Choose your repositories there. The list reloads when you return to IOFabrik Desktop. You can also select **Refresh repositories**. GitHub uses the signed-in user's permissions together with the installation's access.
4. Before release, test the installer with a GitHub account outside IOFabrik. Verify sign-in, browsing, clone, and Sync on one disposable personal repository and one in a separate organization.

[Share a GitHub App by install link](https://docs.github.com/en/apps/sharing-github-apps/sharing-your-github-app#sharing-your-github-app-via-an-install-link) · [Choose repository access](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party#installing-a-github-app)

## Register and test an OAuth pilot

Register a separate OAuth App for the desktop pilot. Users authorize it during GitHub device sign-in.

1. In GitHub, open your profile menu and select **Your organizations**.
2. Select **Settings** for **IOFabrik**, then open **Developer settings > OAuth apps**.
3. Select **New OAuth App** or **Register a new application**.
4. Enter **IOFabrik Desktop Pilot** in **Application name**.
5. Enter `https://iofabrik.com` in both **Homepage URL** and **Authorization callback URL**. The registration form requires a callback URL. The desktop Device Flow uses GitHub's verification page.
6. Select **Enable Device Flow**. If **Expire user access tokens** appears, leave it enabled.
7. Select **Register application**. Copy only the public **Client ID**. Keep the client secret out of the desktop app and build configuration.

[Register an OAuth app](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app) · [Device Flow and token refresh](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)

Set `IOFABRIK_GITHUB_OAUTH_CLIENT_ID` to the pilot Client ID before starting a development build. Set the same variable when building a distributable pilot to embed the Client ID in the executable. A configured OAuth Client ID takes precedence if both IDs are present. For a Windows amd64 pilot, run the repository's Windows task in your build environment.

```bash
export IOFABRIK_GITHUB_OAUTH_CLIENT_ID=YOUR_PUBLIC_CLIENT_ID
task windows:build ARCH=amd64 CGO_ENABLED=0
```

In **Clone Project > Browse GitHub**, select **Connect GitHub Account** and authorize the pilot. It requests `repo` and `read:org` for repository and organization access and `offline_access` for token refresh. Use a test account outside IOFabrik. Verify that the list includes a disposable private personal repository and a disposable private organization repository. Clone both over HTTPS and verify Sync on a test branch.

If an organization restricts OAuth apps, request approval after authorizing the pilot.

1. In GitHub, open **Settings > Applications > Authorized OAuth Apps**.
2. Select the pilot app and choose **Request access** next to the organization.
3. Select **Request approval from owners**. An organization owner approves the request under **Settings > OAuth app policy**.
4. Return to **Browse GitHub** in IOFabrik Desktop and select **Refresh repositories**.

[Request organization approval](https://docs.github.com/en/account-and-profile/how-tos/organization-membership/requesting-organization-approval-for-oauth-apps) · [Approve the request](https://docs.github.com/en/organizations/managing-oauth-access-to-your-organizations-data/approving-oauth-apps-for-your-organization)
