# Constants reference

`frontend/src/shared/constants/index.ts` defines shared navigation IDs, icon
sizes, file-status values and Explorer tab types. Import these definitions
instead of repeating their values in components. The source file contains the
complete declarations.

## VIEWS

The [view registry](../frontend/Layout%20System.md) and
[LayoutContext](../frontend/Context%20Providers.md#layoutcontext) use these IDs:

```tsx
export const VIEWS = {
    EXPLORER: 'explorer',
    GETTING_STARTED: 'getting-started',
    REVIEWS: 'reviews',
    REPO_SETTINGS: 'repo-settings',
    SETTINGS: 'settings',
    DEBUG: 'debug',
} as const;

export type ViewType = typeof VIEWS[keyof typeof VIEWS];
```

## ICON_SIZES

Use `ICON_SIZES` for `lucide-react` icons.

| Key | Pixels | Typical use |
| --- | --- | --- |
| `xs` | 14 | Status indicators and inline icons |
| `sm` | 16 | Most UI controls |
| `md` | 20 | Activity bar and prominent actions |
| `lg` | 28 | Profile avatars and main visual elements |

## FILE_STATUS

`FILE_STATUS` defines the Git file-status values. `FILE_STATUS_COLORS` maps those
values to Tailwind text classes.

| Constant | Value | Color class |
| --- | --- | --- |
| `ADDED` | `added` | `text-green-400` |
| `MODIFIED` | `modified` | `text-yellow-400` |
| `DELETED` | `deleted` | `text-red-400` |
| `RENAMED` | `renamed` | `text-blue-400` |
| `UNTRACKED` | `untracked` | `text-gray-400` |

`FileStatusType` is the union of these values. `EXTENSION_COLORS` supplies
file-icon colors by extension.

## Settings and welcome navigation

`SETTINGS_CATEGORIES` contains `general`, `git-config` and `integrations`.
`REPO_SETTINGS_CATEGORIES` defines the repository settings sections.

`WELCOME_CATEGORIES` defines the navigation shown when no repository is open:

| ID | Label |
| --- | --- |
| `recent-projects` | Recent Projects |
| `new-project` | New Project |
| `clone-project` | Clone Project |
| `open-folder` | Open Folder |

Each entry implements `SettingsCategory` with `id`, `name` and `description`
fields. `WelcomeCategoryId` derives its type from `WELCOME_CATEGORIES`.

## ExplorerTab

`ExplorerTab` describes a file browser, file, diff or commit tab. Its required
fields are `id`, `title` and `type`. Optional fields include `filePath`,
`isPinned`, `viewerId`, `diffContext` and `commitContext`.

```tsx
export const FILE_BROWSER_TAB: ExplorerTab = {
    id: 'file-browser',
    title: 'File Browser',
    type: 'file-browser',
    isPinned: true,
};
```

`diffContext.type` is `working` or `commit`. Working-file context can include
`relativePath`, `absolutePath` and `status`. Commit context can include
`commitHash`, `parentHash` and `oldPath`. The context is nested in `ExplorerTab`;
the constants file does not export a separate `DiffContext` interface.

`TIMELINE_HEIGHT` sets the default Explorer Timeline height to 160 pixels and
its limits to 80 and 320 pixels.

## Project setup state

`PROJECT_STATES` defines the states derived from repository detection, file
status and remotes. `PROJECT_STATE_CONFIGS` maps each state to its title,
subtitle and optional action label. `ProjectState` and `ProjectStateConfig`
provide the corresponding types.

See [Frontend architecture](../frontend/Frontend%20Architecture.md),
[Layout system](../frontend/Layout%20System.md) and
[UI components](../frontend/UI%20Components.md) for how components use these
constants.
