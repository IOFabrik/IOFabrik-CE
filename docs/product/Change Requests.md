# Change Requests

> Ask your team to review saved work before it becomes part of another branch.

A Change Request lets a teammate inspect your work and approve it before merging it into the destination you choose. IOFabrik uses GitHub pull requests for this review.

## Connect your project

Your project must have a direct connection to its own GitHub project. Sign in with **Connect to GitHub**. Projects without a GitHub connection and projects copied from someone else's GitHub project cannot use Change Requests in this release.

If a requirement is missing, **Create Change Request** is disabled. Hover over the button to see what to fix.

## Prepare your work

Before creating a request:

- Save all changes.
- Sync the current branch to GitHub so nothing is waiting to be shared.
- Choose a destination branch that differs from the current branch. You can submit work from any branch, including the project default.

If work still needs to be synced, IOFabrik offers **Sync** as the next step. Creating a Change Request does not share pending work automatically.

## Create the request

Open **Create Change Request** from the next-step panel in Explorer or from the **Reviews** view.

| Field | What to enter |
|---|---|
| Title | A short description, such as "Update mixer sequence". This field is required. |
| Description | Optional notes about what changed and why. |
| From branch | The current branch. You cannot change it in this form. |
| Into branch | The destination for the reviewed work. |

IOFabrik suggests the project default as the destination when it is available on GitHub and differs from the current branch. Otherwise, the destination starts blank and you must choose one. An unknown default or a default that exists only on this computer does not prevent you from creating a request.

Your choice applies to this request. It stays fixed if the project default changes. If the destination disappears, choose **Refresh branches** and select an available destination. IOFabrik does not publish a missing destination automatically.

Choose **Create Request** to submit or **Cancel** to close the form.

## Review the result

After submission, IOFabrik opens **Reviews** with the new request selected. If an open request already exists for the current branch, IOFabrik opens that request instead of creating a duplicate.

The overview shows a short excerpt from the author's description when available, the main review or merge status, and a count of the changed project files. Expand **Request details** for the full description, source and target branches, review status, merge readiness, author, and requested reviewers.

Choose **Browse changed files** to focus the file list. The button highlights the sidebar border and opens the sidebar if it is hidden. Select a file to see its comparison and revision. Choose **Back to overview** to return to the same request. The file viewers support ladder logic, images, PDFs, and 3D models.

When an ACD and files in its matching preview folder change together, **Changed files** lists the ACD and shows how many preview files are hidden. To inspect those files, turn on **Show ACD preview changes** in **App settings** and expand the preview group under the ACD. Preview-only changes and changes with an uncertain match stay in the file list. Once the merge result is available, each conflicted preview file appears separately, even when **Show ACD preview changes** is off.

## Compare a file

**Diff** shows what the source branch changed since the branches split. In this example, the author turned on `IncludeSpeed` in the batch report.

![Diff shows the change from false to true for IncludeSpeed.](../assets/change-request-source-diff.png)

**Merged Preview** shows the result for the selected file, including edits from the target branch. Here the target changed the line to `Mixer 2`. The preview includes that edit and the author's change to `IncludeSpeed`.

![Merged Preview shows Mixer 2 and IncludeSpeed enabled in the same file.](../assets/change-request-merged-preview.png)

A clean file can have a preview even if another file has a conflict or GitHub returned a partial list. If a required ACD preview file has a conflict, the ACD row flags it and the viewer explains why the result is unavailable.

For a conflict, compare **Changes from** each branch against the same starting version. Choose **Open on GitHub** to discuss the changes, submit a review, resolve conflicts, or merge.

IOFabrik checks both branches when you open the request and when you return to the app. **Out of date** means a branch changed. Choose **Refresh review** to load the latest revisions. If the check or refresh fails, you can keep reading the captured files. If GitHub closes or merges the request, the open review still shows the captured revisions.

Related: [User-facing terminology](User-Facing%20Terminology.md) | [Product overview](Product%20Overview.md)
