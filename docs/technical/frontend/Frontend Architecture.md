# Frontend architecture

The React and TypeScript application lives in `frontend/src/` and uses Vite for
development and production builds. This page explains directory ownership and
shared frontend conventions.

## Directory structure

The frontend groups user workflows by feature. Shared domain state, layout, and
viewers have separate directories:

```text
frontend/src/
├── app/               # Application bootstrap
│   ├── App.tsx        # Root component and session hydration
│   ├── main.tsx       # Entry point (React root, viewer registration)
│   ├── bootstrap/     # Startup logic
│   └── providers/     # Provider wrappers (Auth, Repo)
│
├── domain/            # Business logic (non-UI)
│   ├── auth/          # Supabase auth context & services
│   └── repo/          # Git state machine (RepoContext, queries, commands)
│
├── features/          # User-facing feature modules
│   ├── auth/          # Account UI and GitHub device flow
│   ├── debug/         # Debug logging view & page
│   ├── explorer/      # File browser, commit flow, diff viewer
│   ├── history/       # Timeline, commit details, and Git graph
│   ├── merge/         # Merge workflow, conflict resolution
│   ├── profile/       # User profile view
│   ├── repo-settings/ # Repository settings
│   ├── settings/      # App settings menu and dialogs
│   └── welcome/       # Welcome screen, project creation, clone
│
├── shared/            # Cross-cutting reusables
│   ├── constants/     # VIEWS, ICON_SIZES, FILE_STATUS, etc.
│   ├── hooks/         # useWindowSize, useLoginTheme
│   ├── runtime/       # Browser utils, Wails event helpers
│   ├── ui/            # shadcn-style Radix primitives
│   └── utils/         # gitHelpers, path utils, misc
│
├── viewers/           # Pluggable file/diff viewer system
│   ├── registry/      # Viewer routing (registry, builtins, cache)
│   └── components/    # Viewer components (file/, diff/, shared/)
│
├── widgets/           # Higher-level layout components
│   └── layout/        # Application shell
│
└── context/           # Context facade barrel (re-exports)
```

## Feature module convention

Use this structure when a feature needs these parts. Omit directories the
feature does not use:

```text
features/<feature>/
├── README.md          # Feature overview
├── components/        # UI components
│   └── README.md
├── hooks/             # Feature-specific hooks
│   └── README.md
├── pages/             # Main area pages
│   ├── index.ts       # Page exports
│   └── README.md
└── panels/            # Optional sidebar panels
    └── README.md
```

## Component categories

| Category | Location | Purpose |
|----------|----------|---------|
| Pages | `features/<feature>/pages/` | Main area content rendered by the view registry |
| Views | `features/<feature>/components/` | Sidebar view content |
| Modals | `features/<feature>/components/` or `widgets/layout/` | Dialog overlays |
| UI components | `shared/ui/` | Shared controls, dialogs, and Radix-based components with Tailwind styles |
| Layout widgets | `widgets/layout/` | Application shell components, including TopBar and Sidebar |
| Viewers | `viewers/components/` | File and diff viewers |

## Styling

Use Tailwind CSS v4 classes and the shared theme tokens for styling.

Theme tokens are defined in `index.css`:
```css
:root {
    --color-theme-base: #0a0a0a;
    --color-theme-primary: #e0e0e0;
    --color-theme-muted: #888888;
    --color-theme-surface: #1e1e1e;
}
```

Use theme classes, Tailwind utilities, and `cva` variants as needed:
```tsx
// Theme-aware classes
className="bg-theme-base text-theme-primary"

// Status text, and a solid button
className="text-theme-error"
className="bg-theme-action text-white hover:bg-theme-action-hover"

// Component variants (cva)
const buttonVariants = cva("inline-flex items-center ...", {
    variants: { size: { sm: "h-8 px-3", md: "h-10 px-4" } }
});
```

`npm run lint` rejects fixed palette classes such as `text-red-400`, because they
do not follow the theme.

Reuse the components in `shared/ui/`. They include app-owned form and dialog
components and Radix-based menus, popovers, and tooltips. Check the existing
component API before adding a dependency.

Use `lucide-react` icons and the shared size constants:
```tsx
import { FolderOpen } from 'lucide-react';
<FolderOpen size={ICON_SIZES.md} />  // 20px

// Size constants: xs=14, sm=16, md=20, lg=28
```

## Wails bindings

Generated TypeScript bindings live in `frontend/bindings/iofabrik/services/`.
Regenerate them after an exported Go service interface changes. Never edit them
by hand.

Import pattern:
```tsx
import { CommitAll } from '../../bindings/iofabrik/services/gitservice';
import type { OperationResult } from '../../bindings/iofabrik/services/models';
```

Run from the repository root:
```bash
task common:generate:bindings
```

## Performance patterns

| Pattern | When to Use | Example |
|---------|-------------|---------|
| `React.memo()` | Components receiving stable props | `export default memo(FileListItem)` |
| `useCallback` | Event handlers passed as props | `const handleClick = useCallback(...)` |
| `useMemo` | Derived/computed state | `const sortedFiles = useMemo(...)` |
| `@tanstack/react-virtual` | Large scrolling lists | `SimpleFileBrowser` |
| `React.lazy()` | Viewers with large dependencies | PDF viewer, 3D viewer |

## Notification system

Use `sonner` for toasts. Show a plain-language result and a concrete recovery
action for failures. Translate CLI failures in the backend before displaying
`OperationResult.error`:
```tsx
import { toast } from 'sonner';
toast.success("Changes saved");
toast.error("Sync failed. Check your connection and try again.");
toast.info("New updates available");
```

Next: [Layout System](Layout%20System.md) | [Context Providers](Context%20Providers.md) | [UI Components](UI%20Components.md) | [Viewer System](Viewer%20System.md)
