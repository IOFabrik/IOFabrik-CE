# UI components

Reuse the components in `frontend/src/shared/ui/` before creating new controls.
They combine app-owned components with Radix-based menus, popovers, and tooltips.
Tailwind classes supply styling; `cva`, `clsx`, and `tailwind-merge` handle variants
and class composition.

## Available components

### Form controls

| Component | File | Based On |
|-----------|------|----------|
| `Button` | `button.tsx` | Custom cva variants |
| `ButtonGroup` | `button-group.tsx` | Custom |
| `Input` | `input.tsx` | HTML input + Tailwind |
| `Textarea` | `textarea.tsx` | HTML textarea + Tailwind |
| `Label` | `label.tsx` | HTML label + Tailwind |
| `Select` | `select.tsx` | App-owned control using Popover |
| `Switch` | `switch.tsx` | App-owned button with switch semantics |

### Feedback

| Component | File | Based On |
|-----------|------|----------|
| `Badge` | `badge.tsx` | Custom cva variants |
| `Progress` | `progress.tsx` | App-owned progress indicator |
| `ProgressModal` | `progress-modal.tsx` | App-owned Sync dialog, spinner, and optional logs |
| `Spinner` | `Spinner.tsx` | Custom SVG animation |
| `Toaster` | `sonner.tsx` | sonner library |
| `Tooltip` | `tooltip.tsx` | Radix Tooltip |

### Layout

| Component | File | Based On |
|-----------|------|----------|
| `Card` | `card.tsx` | Custom Tailwind component |
| `Table` | `table.tsx` | HTML table + Tailwind |

### Overlays

| Component | File | Based On |
|-----------|------|----------|
| `AlertDialog` | `alert-dialog.tsx` | Shared app-owned dialog base |
| `ContextMenu` | `context-menu.tsx` | Radix ContextMenu |
| `DropdownMenu` | `dropdown-menu.tsx` | Radix DropdownMenu |
| `Popover` | `popover.tsx` | Radix Popover |

### State displays

| Component | File | Purpose |
|-----------|------|---------|
| `EmptyState` | `EmptyState.tsx` | Empty list/page placeholder |
| `LoadingState` | `LoadingState.tsx` | Loading indicator with message |
| `Skeleton` | `Skeleton.tsx` | Theme-aware shimmer placeholder, static with reduced motion |
| `RecoveryBanner` | `RecoveryBanner.tsx` | Stuck state recovery UI |
| `UndoLastSaveDialog` | `UndoLastSaveDialog.tsx` | Undo Last Save confirmation |

The Change Requests list uses decorative skeleton rows while its first results
load, keeping the filters and table headers visible. Refreshing an existing list
keeps its requests available. A loading status announces the pending update, and
the table exposes `aria-busy` until it finishes.

## Sync progress

`ProgressModal` shows a spinner and a friendly status sentence while Sync runs.
**View logs** expands the live command output; **Hide logs** collapses it.
The dialog keeps completed logs available when they are being read and keeps
failures open until **Close**. Repository completion is independent of dismissal.

Component previews with sample log output:

![Compact Sync status](../../assets/sync-modal-compact.png)

![Expanded Sync logs](../../assets/sync-modal-logs.png)

## Usage pattern

```tsx
import { Button } from '../shared/ui/button';
import { Card, CardHeader, CardTitle, CardContent } from '../shared/ui/card';
import { AlertDialog, AlertDialogTrigger, AlertDialogContent } from '../shared/ui/alert-dialog';

<Card>
    <CardHeader>
        <CardTitle>Project Settings</CardTitle>
    </CardHeader>
    <CardContent>
        <Button variant="default" size="sm">
            Save Changes
        </Button>
    </CardContent>
</Card>
```

## Button variants

```tsx
<Button variant="default">Primary Action</Button>
<Button variant="destructive">Delete</Button>
<Button variant="outline">Secondary</Button>
<Button variant="ghost">Subtle</Button>
<Button variant="secondary">Secondary</Button>

<Button size="sm">Small</Button>
<Button size="default">Default</Button>
<Button size="lg">Large</Button>
<Button size="icon">Icon Only</Button>
```

## Icon usage

Use `lucide-react` and the shared `ICON_SIZES` constants:

```tsx
import { FolderOpen, GitBranch, Settings } from 'lucide-react';
import { ICON_SIZES } from '../shared/constants';

<FolderOpen size={ICON_SIZES.xs} />  // 14px, status indicators
<FolderOpen size={ICON_SIZES.sm} />  // 16px, default
<FolderOpen size={ICON_SIZES.md} />  // 20px, activity bar
<FolderOpen size={ICON_SIZES.lg} />  // 28px, profile avatars
```

Use `lucide-react` for icons. Set sizes with `ICON_SIZES` rather than hardcoded
pixel values, and match the size to its role as shown above.

## Theme integration

Components use theme-aware CSS custom properties:

```css
/* Light mode */
.light { --color-theme-base: #ffffff; --color-theme-primary: #1a1a1a; }

/* Dark mode (default) */
:root { --color-theme-base: #0a0a0a; --color-theme-primary: #e0e0e0; }
```

Use the tokens through Tailwind classes:
```tsx
className="bg-theme-base text-theme-primary border-theme-muted"
```

Related: [Frontend Architecture](Frontend%20Architecture.md) | [Layout System](Layout%20System.md)
