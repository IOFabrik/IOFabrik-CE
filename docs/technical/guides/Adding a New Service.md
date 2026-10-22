# Adding a new service

Add a service only after checking `services/` and the generated bindings for an
existing method. This guide covers service registration, event wiring, bindings,
and tests.

## Prerequisites

- A working Go development environment
- Read [Backend Architecture](../backend/Backend%20Architecture.md) and [Services Index](../backend/Services%20Index.md)
- The `wails3` CLI installed

## Steps

### 1. Create the service file

Create `services/myservice.go`. This is a template: replace `some-command` with
the operation's actual Git command. Keep external commands inside `CommandRunner`
and return `OperationResult` for mutations. Queries should return typed data.
Remove the `app` field, import, and `SetApp` method if the service emits no events:

```go
package services

import "github.com/wailsapp/wails/v3/pkg/application"

// MyService handles <description>.
type MyService struct {
    runner *CommandRunner
    app    *application.App // Only if you need to emit events
}

// NewMyService creates a new MyService instance.
func NewMyService() *MyService {
    return &MyService{
        runner: NewCommandRunner(),
    }
}

// SetApp wires the Wails app for event emission.
// Only implement this if your service needs to emit events.
func (s *MyService) SetApp(app *application.App) {
    s.app = app
}

// DoSomething performs <operation>.
// Exported methods become TypeScript bindings automatically.
func (s *MyService) DoSomething(repoPath string, param string) OperationResult {
    result := s.runner.RunGit(repoPath, "some-command", param)
    if !result.Success {
        return failedOp("The operation failed. Check the project and try again.")
    }
    return successOp("Operation completed")
}
```

### 2. Register in main.go

Add the service to the `Services` slice in `main.go`:

```go
app := application.New(application.Options{
    Services: []application.Service{
        // ... existing services
        application.NewService(services.NewMyService()),
    },
})
```

If the service emits events, keep its instance and call `SetApp()` after creating
the application:

```go
myService := services.NewMyService()
// ... in Services: application.NewService(myService),
// After app := application.New(...)
myService.SetApp(app)
```

### 3. Register any events

If your service emits events, register them in `main.go`:

```go
application.RegisterEvent[services.MyEventPayload]("my-event-name")
```

### 4. Generate bindings

```bash
task common:generate:bindings
```

`task dev` also regenerates bindings. Never edit `frontend/bindings/` by hand.

### 5. Use in frontend

Import the generated binding:

```tsx
import { DoSomething } from '../../bindings/iofabrik/services/myservice';
import type { OperationResult } from '../../bindings/iofabrik/services/models';

const result = await DoSomething(repoPath, "param");
if (result.success) {
    toast.success(result.message);
} else {
    toast.error(result.error);
}
```

Before showing an error, translate CLI output into a plain-language message with
a recovery action. The backend example uses a fixed message for illustration.
Use the operation's actual failure categories in a real service.

### 6. Write tests

Create `services/myservice_test.go`. Cover the expected result and failure cases;
use table-driven tests when the method accepts several input forms:

```go
package services

import "testing"

func TestDoSomething(t *testing.T) {
    repo := createTestRepo(t)
    defer cleanupTestRepo(t, repo)

    service := NewMyService()
    result := service.DoSomething(repo, "test-param")

    if !result.Success {
        t.Errorf("Expected success, got error: %s", result.Error)
    }
}
```

## Checklist

- [ ] Service struct with a `NewMyService()` constructor
- [ ] `CommandRunner` used for CLI commands
- [ ] `OperationResult` return for mutations
- [ ] Registered in `main.go` `Services` slice
- [ ] `SetApp()` wired when the service emits events
- [ ] Any emitted events registered
- [ ] Bindings generated
- [ ] Tests written
- [ ] Documentation page created in `docs/technical/backend/services/`

Related: [Backend Architecture](../backend/Backend%20Architecture.md) | [Services Index](../backend/Services%20Index.md) | [Testing Guide](Testing%20Guide.md)
