# Testing guide

Use Go tests for backend behavior and Vitest for frontend behavior. This guide
shows where tests live, how to run them, and how to isolate external tools and
Wails bindings.

## Backend testing with Go

### Running tests

```bash
# All tests
go test ./services/... -v

# With coverage
go test ./services/... -coverprofile=coverage.out && go tool cover -html=coverage.out

# Specific service
go test ./services/ -run TestGitService -v

# Short mode (skip slow tests)
go test ./services/... -short
```

### Test organization

Keep test files beside the code they exercise:
```text
services/
├── git_service.go
├── git_service_test.go       # Tests for GitService
├── settings_service.go
├── settings_service_test.go  # Tests for SettingsService
├── runner.go
├── runner_test.go            # Tests for CommandRunner
└── ...
```

### Test helpers

Reuse `createTestRepo(t)` and `cleanupTestRepo(t, path)` from
[`git_service_test.go`](../../../services/git_service_test.go). The setup helper
initializes an empty repository and configures a test identity. It does not
create a commit. Add the files and initial history required by the test.

Replace `MyMethod` in this template with the service method under test:

```go
func TestMyMethod(t *testing.T) {
    repo := createTestRepo(t)
    defer cleanupTestRepo(t, repo)

    service := NewGitService()
    result := service.MyMethod(repo)

    if !result.Success {
        t.Errorf("expected success, got: %s", result.Error)
    }
}
```

### Test categories

| Category | Pattern | Example |
|----------|---------|---------|
| Unit tests | Test individual methods | CommandRunner parsing |
| Integration tests | Require real git repo | GitService commit workflow |
| CLI-dependent | Skip if CLI missing | `t.Skip("git not found")` |
| Table-driven | Multiple inputs/outputs | Status parsing, branch listing |

### Table-driven test example

```go
func TestParseGitStatus(t *testing.T) {
    tests := []struct {
        name     string
        input    string
        expected string
    }{
        {"modified file", " M", "modified"},
        {"untracked file", "??", "untracked"},
        {"staged addition", "A ", "added"},
    }

    for _, tt := range tests {
        t.Run(tt.name, func(t *testing.T) {
            if result := parseGitStatus(tt.input); result != tt.expected {
                t.Errorf("parseGitStatus(%q) = %q, want %q", tt.input, result, tt.expected)
            }
        })
    }
}
```

### GitHub integration tests

The service tests use an HTTP fixture for GitHub responses and disposable Git
repositories for clone and publication. Use the
[GitHub App pilot](../../onboarding/GitHub%20App%20Setup.md#build-and-test-a-pilot)
to verify account access, token refresh, and packaged Git and Git LFS.

### Current test coverage

Service tests cover repository operations, settings, filesystem access, command
execution, LFS, and other backend behavior. Read the test files beside a service
for its current cases. A test count does not describe which workflows are covered.

## Frontend testing with Vitest

### Running tests

```bash
cd frontend && npm test
```

### Configuration

The configuration in `frontend/vitest.config.ts` uses:

- Test framework: Vitest
- Environment: jsdom
- Setup file: `src/shared/test/setup.ts`
- Time limits: 30 seconds for a test, and 10 seconds for a Testing Library lookup
  such as `findByRole`. Viewers load on demand, so avoid shorter limits in tests.

### Test files

```text
frontend/src/
├── domain/
│   ├── auth/context/AuthContext.test.tsx
│   └── repo/context/RepoContext.identity.test.tsx
├── features/
│   └── auth/components/GitHubDeviceFlowModal.test.tsx
└── viewers/
    ├── registry/viewer-registry.test.ts
    └── components/shared/ViewerRenderer.test.tsx
```

### Frontend test patterns

Replace `MyComponent` and its expected text with the component under test.
Test interactions through the rendered controls:

```tsx
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

describe('MyComponent', () => {
    it('renders correctly', () => {
        render(<MyComponent />);
        expect(screen.getByText('Expected Text')).toBeInTheDocument();
    });

    it('handles click', () => {
        const onClick = vi.fn();
        render(<MyComponent onClick={onClick} />);
        fireEvent.click(screen.getByRole('button'));
        expect(onClick).toHaveBeenCalled();
    });
});
```

### Mocking Wails bindings

```tsx
vi.mock('../../bindings/iofabrik/services/gitservice', () => ({
    Status: vi.fn().mockResolvedValue({ changedFiles: [], hasChanges: false }),
    CommitAll: vi.fn().mockResolvedValue({ success: true }),
}));
```

## Writing useful tests

Name each test after an observable result. Assert the result returned to a caller
or shown to a user, and include relevant failure cases. Use shared helpers such
as `createTestRepo()` for repository setup.

Use `t.Skip()` when an optional CLI dependency is missing, with a message that
names the missing tool. Review skipped tests before treating a workflow as
validated. Frontend tests in jsdom do not validate the Wails desktop layout or
platform clipboard behavior.

For the existing PLC browsing procedure and pending comparison qualification,
see [PLC viewer qualification](../testing/PLC%20Viewer%20Qualification.md).

Related: [Adding a New Service](Adding%20a%20New%20Service.md) | [Build and Release](Build%20and%20Release.md)
