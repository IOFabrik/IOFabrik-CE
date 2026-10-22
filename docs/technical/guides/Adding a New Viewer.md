# Adding a new viewer

Add a file viewer to the registry when a format needs its own display. Add a
diff viewer separately if the format also needs a comparison view.

## Prerequisites

- Understanding of [Viewer System](../frontend/Viewer%20System.md)
- Familiarity with [Frontend Architecture](../frontend/Frontend%20Architecture.md)

## Steps for a file viewer

### 1. Create the viewer component

Create `frontend/src/viewers/components/file/MyFormatViewer.tsx`:

```tsx
import { memo } from 'react';
import type { ViewerProps } from '../../registry/viewer-registry';

function MyFormatViewer({ filePath }: ViewerProps) {
    // Load and display file content
    return (
        <div className="flex flex-col h-full">
            <div className="flex-1 overflow-auto p-4">
                {/* Render file content */}
            </div>
        </div>
    );
}

export default memo(MyFormatViewer);
```

### 2. Register the viewer

Edit `frontend/src/viewers/registry/builtins.ts`:

```tsx
import { lazy } from 'react';
import { registerViewer } from './viewer-registry';
import { FileCode } from 'lucide-react';

// Lazy load for heavy viewers
const MyFormatViewer = lazy(() => import('../components/file/MyFormatViewer'));

registerViewer({
    id: 'my-format',
    name: 'My Format Viewer',
    icon: FileCode,
    component: MyFormatViewer,
    canHandle: (fileName) => {
        const ext = fileName.toLowerCase().split('.').pop();
        return ['myext', 'myformat'].includes(ext || '');
    },
    priority: 0,    // Higher = checked first
    builtIn: true,   // Cannot be unregistered
});
```

### 3. Add a diff viewer if needed

Create `frontend/src/viewers/components/diff/MyFormatDiffViewer.tsx` and register
it in `diff-builtins.tsx`. Diff components and their `canHandle` functions receive
`DiffRenderRequest`, not `ViewerProps`. Check `diff-registry.ts` and use the
existing request adapters to preserve working-tree, commit, and ref comparisons.

## canHandle function

Return `true` from `canHandle` for files the viewer supports. Match extensions
without regard to case, or inspect the optional content bytes:

```tsx
// Simple extension matching
canHandle: (fileName) => fileName.toLowerCase().endsWith('.myext')

// Multiple extensions
canHandle: (fileName) => {
    const ext = fileName.toLowerCase().split('.').pop();
    return ['ext1', 'ext2', 'ext3'].includes(ext || '');
}

// Magic number detection (for binary files)
canHandle: (fileName, contentPeek) => {
    if (fileName.endsWith('.mybin')) return true;
    if (contentPeek && contentPeek[0] === 0x89 && contentPeek[1] === 0x50) return true;
    return false;
}
```

## Priority

- The registry checks higher priorities first.
- Text, image, and PDF file viewers use priority 0.
- L5X and 3D file viewers use priority 10.
- `UnsupportedViewer` uses priority -1000 as the fallback.
- To override an existing viewer, use a priority higher than that viewer.

Diff viewers have their own priorities. Check `diff-builtins.tsx` before
registering a replacement.

## Lazy loading

Use `React.lazy()` for viewers with large dependencies, as the PDF, 3D, and L5X
viewers do:

```tsx
const HeavyViewer = lazy(() => import('../components/file/HeavyViewer'));
```

The viewer renderer wraps lazy components in `<Suspense>` with a loading spinner.

## ViewerProps

```tsx
interface ViewerProps {
    filePath: string          // Absolute path to the file
    contentPeek?: Uint8Array  // First N bytes for content detection
}
```

To read file content, use the [FileSystemService](../backend/services/FileSystemService.md) bindings:
```tsx
import { ReadTextFile, ReadFileBase64 } from '../../../bindings/iofabrik/services/filesystemservice';
```

## Checklist

- [ ] Viewer component created in `viewers/components/file/`
- [ ] Registered in `builtins.ts` with correct `canHandle` and priority
- [ ] Uses `React.lazy()` when it has large dependencies
- [ ] Uses `memo()` where stable props allow the viewer to skip renders
- [ ] Error boundary handles failures gracefully
- [ ] A diff viewer created and registered when needed
- [ ] Tested with sample files

Related: [Viewer System](../frontend/Viewer%20System.md) | [Frontend Architecture](../frontend/Frontend%20Architecture.md) | [FileSystemService](../backend/services/FileSystemService.md)
