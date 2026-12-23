# Adding a new view

A view needs an ID, a main page, and navigation. Add a sidebar component only if
the view needs one. Register each part in the existing layout components.

## Prerequisites

- Understanding of [Layout System](../frontend/Layout%20System.md) and [Frontend Architecture](../frontend/Frontend%20Architecture.md)
- Familiarity with [LayoutContext](../frontend/Context%20Providers.md#layoutcontext)

## Steps

### 1. Define the view ID

Add to `frontend/src/shared/constants/index.ts`:

```tsx
export const VIEWS = {
    // ... existing views
    MY_VIEW: 'my-view',
} as const;
```

### 2. Create the sidebar view component

Create `frontend/src/features/my-feature/components/MyFeatureView.tsx`:

```tsx
import { memo } from 'react';

function MyFeatureView() {
    return (
        <div className="flex flex-col h-full">
            <div className="px-4 py-3 border-b border-shell-divider">
                <h2 className="text-sm font-semibold text-theme-primary">My Feature</h2>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
                {/* Sidebar content */}
            </div>
        </div>
    );
}

export default memo(MyFeatureView);
```

### 3. Create main area page component

Create `frontend/src/features/my-feature/pages/MyFeaturePage.tsx`:

```tsx
import { memo } from 'react';

function MyFeaturePage() {
    return (
        <div className="flex flex-col h-full p-6">
            <h1 className="text-xl font-bold text-theme-primary mb-4">My Feature</h1>
            {/* Main content */}
        </div>
    );
}

export default memo(MyFeaturePage);
```

### 4. Create page index

Create `frontend/src/features/my-feature/pages/index.ts`:

```tsx
export { default as MyFeaturePage } from './MyFeaturePage';
```

### 5. Register in view registry

Edit `frontend/src/widgets/layout/view-registry.ts`:

```tsx
import { MyFeaturePage } from '../../features/my-feature/pages';

export const VIEW_REGISTRY: Partial<Record<ViewType, ComponentType>> = {
    // ... existing views
    [VIEWS.MY_VIEW]: MyFeaturePage,
};
```

### 6. Register the sidebar view

Add `MyFeatureView` to `VIEW_CONFIG` in
`frontend/src/widgets/layout/Sidebar.tsx` under `VIEWS.MY_VIEW`.

### 7. Add ActivityBar icon

Edit `frontend/src/widgets/layout/ActivityBar.tsx`:

```tsx
import { Wrench } from 'lucide-react';

// In the nav items array:
{
    id: VIEWS.MY_VIEW,
    icon: Wrench,
    label: 'My Feature',
}
```

### 8. Organize the feature files

Use the feature directory convention and omit unused directories:

```text
features/my-feature/
├── README.md
├── components/
│   ├── MyFeatureView.tsx
│   └── README.md
├── hooks/
│   └── README.md
└── pages/
    ├── MyFeaturePage.tsx
    ├── index.ts
    └── README.md
```

## Checklist

- [ ] View ID defined in constants
- [ ] Sidebar view component created
- [ ] Main area page component created
- [ ] Page index file created
- [ ] Registered in view registry
- [ ] Sidebar dispatches to new view
- [ ] ActivityBar icon added
- [ ] Use `memo()` where stable props allow the component to skip renders
- [ ] Uses existing Tailwind styles and theme classes

Related: [Layout System](../frontend/Layout%20System.md) | [Frontend Architecture](../frontend/Frontend%20Architecture.md) | [UI Components](../frontend/UI%20Components.md)
