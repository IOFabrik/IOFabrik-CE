# User-facing terminology

> Use labels that automation engineers can understand without Git training.

Use these terms in buttons, toasts, errors, tooltips, and documentation shown to app users. Technical documentation can name the underlying Git operation when developers need it.

## Operation labels

| User label | Operation | Backend method | Notes |
|------------|--------------|----------------|-------|
| **Save Changes** | Save selected whole files using a temporary index | `GitService.CommitFiles()` | All changed files are selected by default. Unselected changes stay pending. Also applies to Branch and save. |
| **Restore** on a saved snapshot | Prepare the inverse of one save | `IntegrationSessionService.StartRestore()` | Review the changes, then choose **Save restore** to save them locally. |
| **Restore** in a History file row | `git restore --source=<snapshot> --worktree -- <file>` | `GitService.RestoreFileAtCommit()` | Restore exact historical contents for review before saving; blocked if that file has unsaved changes. Missing historical paths and restoration across renames are out of scope. |
| **Sync** | Bring in shared changes and share saved work on the same branch. | `ProgressService.SyncWithProgress()` | Save changes before Sync. Confirm first publication. After a conflict review, save the result locally before sharing it. |
| **Keep local** | Close a saved Sync without sharing. | `IntegrationSessionService.CancelSession(id, "saved")` | The saved result stays on this computer. |
| **Close without ACD** | Close a saved Sync whose new ACD could not be written. | `IntegrationSessionService.CancelSession(id, "without-acd")` | Offered only after a failed attempt. Requires confirmation. The merge stays saved, but the new ACD is not. |
| **Rewind** | Reset to `HEAD` and clean untracked files | `GitService.ResetHardHead()` | Discard uncommitted work and return to the last saved snapshot. Requires confirmation. |
| **Undo last save** | `git reset --soft HEAD~1` | `GitService.ResetSoftHead()` | Remove the latest save and keep its changes staged for editing. Requires confirmation. |
| **Discard changes** | Restore one file from `HEAD`, or delete a new file | `GitService.DiscardFile()` | Permanently remove the unsaved changes to one file. Requires confirmation. |
| **Merge** | Save the whole reviewed branch as one squash commit | `IntegrationSessionService.ApplyLocalMergeReview()` | Saves on the selected local target and keeps the source checked out |
| **Rebuild ACD** | Build a new ACD from merged project files | `PreviewGenerationService.BuildACD()` | The engineer opens a copy in Studio 5000, runs Verify, and selects **Yes, I verified it** before IOFabrik saves the ACD. |
| **Merge without ACD** | Save a merge and keep the existing ACD | `IntegrationSessionService.ApplyLocalMergeReview()`, `IntegrationSessionService.FinishSession()` | The ACD is then marked **Out of date: rebuild needed**. |
| **New Task** / **New Branch** | `git checkout -b <name>` | `GitService.CreateBranchAndCheckout()` | Create a new line of work |
| **Switch Task** | `git checkout <branch>` | `GitService.CheckoutBranch()` | Move to a different line of work |
| **Saved Work** | `git stash` | `GitService.StashAndSwitchBranch()` | Temporarily set aside changes |
| **Connect to GitHub** | GitHub App device authorization | `GitHubService.AuthLoginStart()` | GitHub authentication |
| **Create Change Request** | GitHub pull request API | `GitHubService.CreateChangeRequest()` | Submit a task for team review. See [Change Requests](Change%20Requests.md) |

## Concept mapping

| Git concept | IOFabrik term | Where used |
|-------------|-------------------|-----------|
| Repository | Project | Welcome screen, TopBar |
| Commit | Save / Saved change | Explorer, History |
| Branch | Task / Line of work | Branch modal, TopBar |
| Fetch and integrate | Bring in shared changes | Sync |
| Push | Share saved work | Sync |
| Stage | Hidden | Save Changes saves the selected whole files |
| Merge conflict | Conflicting changes | File review |
| Stash | Saved Work | Branch modal |
| Remote | Cloud / GitHub | Settings, publish modal |
| Clone | Download Project | Welcome screen |
| HEAD | Latest save | Implicit |
| Pull request | Change Request | Reviews view, Explorer |

## Conflict review labels

Each conflict requires one whole-file choice. **Keep this version** selects
the file from the displayed side. If that side deletes the file, the choice
removes it when the review is saved.

For Sync, **Current** is the local file and **Incoming** is the shared version.
For Restore, **Current** is the file at the branch tip and **Incoming** is the
version before the selected save. For local Merge, the target branch supplies
**Current** and the source branch supplies **Incoming**.

## Error messages

Explain what happened and what the user can do next. Translate CLI errors before displaying them. These examples show the change in wording:

| Technical message | Plain-language explanation |
|---|---|
| `HEAD is detached at 3fa2b1c` | You're viewing an older version of this project. |
| `Merge conflict in src/main.go` | Some files have conflicting changes that need your attention. |
| `Cannot fast-forward` | Your project has changes that need to be synced. |
| `fatal: not a git repository` | This folder isn't set up as a project yet. Would you like to create one? |

Add the recovery action that matches the workflow, such as opening Conflict Review or setting up the folder as a project. Do not suggest an action the current screen cannot perform.

## Check new text

- [ ] Does it avoid unexplained Git jargon?
- [ ] Would a PLC engineer understand it without Git training?
- [ ] Does it match the terms in this guide?
- [ ] Does an error explain what happened and what to do next?

Related: [Product overview](Product%20Overview.md) | [Explorer feature](../technical/frontend/features/Explorer%20Feature.md)
