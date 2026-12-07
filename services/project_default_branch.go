package services

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
)

// ProjectDefaultBranchPreference is personal to this project and origin.
// Legacy fields are migrated to a subordinate fallback on first access.
type ProjectDefaultBranchPreference struct {
	FallbackBranch    string `json:"fallbackBranch,omitempty"`
	FallbackOrigin    string `json:"fallbackOrigin,omitempty"`
	FallbackBound     bool   `json:"fallbackBound,omitempty"`
	ManualBranch      string `json:"manualBranch,omitempty"`
	AutomaticBranch   string `json:"automaticBranch,omitempty"`
	AutomaticOrigin   string `json:"automaticOrigin,omitempty"`
	InitializedBranch string `json:"initializedBranch,omitempty"`
}

type ProjectDefaultBranchSource string

const (
	ProjectDefaultSourceNone     ProjectDefaultBranchSource = "none"
	ProjectDefaultSourceGitHub   ProjectDefaultBranchSource = "github"
	ProjectDefaultSourceFallback ProjectDefaultBranchSource = "fallback"
)

type ProjectDefaultBranchIdentity string

const (
	ProjectDefaultKnown   ProjectDefaultBranchIdentity = "known"
	ProjectDefaultUnknown ProjectDefaultBranchIdentity = "unknown"
)

type ProjectDefaultFallbackStatus string

const (
	ProjectDefaultFallbackNone        ProjectDefaultFallbackStatus = "none"
	ProjectDefaultFallbackAvailable   ProjectDefaultFallbackStatus = "available"
	ProjectDefaultFallbackUnavailable ProjectDefaultFallbackStatus = "unavailable"
)

// ProjectDefaultBranchResult separates identity, provenance, lookup diagnostics,
// and local refs. Known identity does not promise an operation can execute.
type ProjectDefaultBranchResult struct {
	OriginIdentity   string                       `json:"originIdentity"`
	Identity         ProjectDefaultBranchIdentity `json:"identity"`
	Source           ProjectDefaultBranchSource   `json:"source"`
	FallbackBranch   string                       `json:"fallbackBranch"`
	FallbackStatus   ProjectDefaultFallbackStatus `json:"fallbackStatus"`
	HasLocalRef      bool                         `json:"hasLocalRef"`
	EffectiveBranch  string                       `json:"effectiveBranch"`
	OriginRepository string                       `json:"originRepository"`
	LookupStatus     string                       `json:"lookupStatus"`
	LookupMessage    string                       `json:"lookupMessage"`
	Choices          []string                     `json:"choices"`
}

// Services can be constructed independently (including by initialization), so
// serialize personal-config read/modify/write across service instances.
var projectDefaultBranchMu sync.Mutex

// originGitHubRepository extracts the repository name from a github.com remote.
func originGitHubRepository(remote string) string {
	if strings.HasPrefix(remote, "git@") {
		remote = "ssh://" + strings.Replace(remote, ":", "/", 1)
	}
	parsed, err := url.Parse(remote)
	if err != nil || !strings.EqualFold(parsed.Hostname(), "github.com") ||
		(parsed.Scheme != "https" && parsed.Scheme != "http" && parsed.Scheme != "ssh" && parsed.Scheme != "git") {
		return ""
	}
	path := strings.TrimSuffix(strings.Trim(parsed.Path, "/"), ".git")
	parts := strings.Split(path, "/")
	if len(parts) != 2 || !isValidGitHubOwner(parts[0]) || !isValidGitHubRepoName(parts[1]) {
		return ""
	}
	return strings.Join(parts, "/")
}

func (r *RepositorySettingsService) projectDefaultOrigin(repoPath string) (string, string) {
	remote := r.runner.RunGit(repoPath, "config", "--get", "remote.origin.url")
	if !remote.Success {
		return "", ""
	}
	origin := strings.TrimSpace(remote.Stdout)
	return origin, originGitHubRepository(origin)
}

func (r *RepositorySettingsService) projectDefaultChoices(repoPath string) []string {
	choices := make(map[string]bool)
	refs := r.runner.RunGit(repoPath, "for-each-ref", "--format=%(refname)", "refs/heads/", "refs/remotes/origin/")
	if refs.Success {
		for _, ref := range strings.Split(strings.TrimSpace(refs.Stdout), "\n") {
			if strings.HasPrefix(ref, "refs/heads/") {
				choices[strings.TrimPrefix(ref, "refs/heads/")] = true
			} else if strings.HasPrefix(ref, "refs/remotes/origin/") && ref != "refs/remotes/origin/HEAD" {
				choices[strings.TrimPrefix(ref, "refs/remotes/origin/")] = true
			}
		}
	}
	// An imported unborn branch is offered as an explicit choice, never inferred
	// as the default. Initialized or explicitly selected unborn names can supply a fallback.
	if unborn := r.projectUnbornBranch(repoPath); unborn != "" {
		choices[unborn] = true
	}
	result := make([]string, 0, len(choices))
	for name := range choices {
		result = append(result, name)
	}
	sort.Strings(result)
	return result
}

func (r *RepositorySettingsService) projectUnbornBranch(repoPath string) string {
	if r.runner.RunGit(repoPath, "rev-parse", "--verify", "HEAD").Success {
		return ""
	}
	head := r.runner.RunGit(repoPath, "symbolic-ref", "--quiet", "HEAD")
	if head.Success && strings.HasPrefix(strings.TrimSpace(head.Stdout), "refs/heads/") {
		return strings.TrimPrefix(strings.TrimSpace(head.Stdout), "refs/heads/")
	}
	return ""
}

func (r *RepositorySettingsService) projectDefaultUsable(repoPath, branch string, allowUnborn bool) bool {
	if branch == "" || !r.runner.RunGit(repoPath, "check-ref-format", "refs/heads/"+branch).Success {
		return false
	}
	for _, ref := range []string{"refs/heads/" + branch, "refs/remotes/origin/" + branch} {
		if r.runner.RunGit(repoPath, "show-ref", "--verify", "--quiet", ref).Success {
			return true
		}
	}
	return allowUnborn && r.projectUnbornBranch(repoPath) == branch
}

// Store no remote credentials, including for non-GitHub origins.
func projectDefaultOriginIdentity(origin, repository string) string {
	if repository != "" {
		return "github:" + strings.ToLower(repository)
	}
	if origin == "" {
		return ""
	}
	return fmt.Sprintf("remote:%x", sha256.Sum256([]byte(origin)))
}

func reconcileProjectDefault(config RepoPersonalConfig, origin, repository string) RepoPersonalConfig {
	p := &config.DefaultBranch
	identity := projectDefaultOriginIdentity(origin, repository)
	if p.ManualBranch != "" || p.InitializedBranch != "" {
		p.FallbackBranch = p.ManualBranch
		p.FallbackOrigin = identity
		if p.ManualBranch != "" && p.AutomaticOrigin != "" {
			p.FallbackOrigin = "github:" + strings.ToLower(p.AutomaticOrigin)
		}
		if p.ManualBranch == "" {
			p.FallbackBranch, p.FallbackOrigin = p.InitializedBranch, ""
		}
		p.FallbackBound = true
		p.ManualBranch, p.InitializedBranch = "", ""
	}
	if p.FallbackBound && p.FallbackOrigin != identity {
		p.FallbackBranch, p.FallbackOrigin, p.FallbackBound = "", "", false
	}
	if repository == "" || !strings.EqualFold(p.AutomaticOrigin, repository) {
		p.AutomaticBranch, p.AutomaticOrigin = "", ""
	}
	return config
}

func (r *RepositorySettingsService) resolveProjectDefault(repoPath string, config RepoPersonalConfig, origin, repository string) ProjectDefaultBranchResult {
	preference := reconcileProjectDefault(config, origin, repository).DefaultBranch
	result := ProjectDefaultBranchResult{
		Identity: ProjectDefaultUnknown, Source: ProjectDefaultSourceNone,
		OriginIdentity:   projectDefaultOriginIdentity(origin, repository),
		OriginRepository: repository, LookupStatus: "not-requested", Choices: r.projectDefaultChoices(repoPath),
		FallbackBranch: preference.FallbackBranch, FallbackStatus: ProjectDefaultFallbackNone,
	}
	if preference.FallbackBranch != "" {
		result.FallbackStatus = ProjectDefaultFallbackUnavailable
		if r.projectDefaultUsable(repoPath, preference.FallbackBranch, true) {
			result.FallbackStatus = ProjectDefaultFallbackAvailable
		}
	}
	if preference.AutomaticBranch != "" && r.runner.RunGit(repoPath, "check-ref-format", "refs/heads/"+preference.AutomaticBranch).Success {
		result.EffectiveBranch, result.Source = preference.AutomaticBranch, ProjectDefaultSourceGitHub
		result.LookupStatus = "cached"
	} else if result.FallbackStatus == ProjectDefaultFallbackAvailable {
		result.EffectiveBranch, result.Source = preference.FallbackBranch, ProjectDefaultSourceFallback
	}
	if result.EffectiveBranch != "" {
		result.Identity = ProjectDefaultKnown
		result.HasLocalRef = r.projectDefaultUsable(repoPath, result.EffectiveBranch, false)
	}
	return result
}

// GetProjectDefaultBranch validates persisted identity locally without network
// access. Use it at action entry points; discovery is reserved for open/refresh.
func (r *RepositorySettingsService) GetProjectDefaultBranch(repoPath string) ProjectDefaultBranchResult {
	projectDefaultBranchMu.Lock()
	defer projectDefaultBranchMu.Unlock()
	return r.projectDefaultBranch(repoPath, false)
}

// RefreshProjectDefaultBranch explicitly discovers origin's GitHub default and
// retains successful identity for offline use. Fallbacks remain subordinate.
func (r *RepositorySettingsService) RefreshProjectDefaultBranch(repoPath string) ProjectDefaultBranchResult {
	projectDefaultBranchMu.Lock()
	defer projectDefaultBranchMu.Unlock()
	return r.projectDefaultBranch(repoPath, true)
}

func (r *RepositorySettingsService) projectDefaultBranch(repoPath string, refresh bool) (result ProjectDefaultBranchResult) {
	config, err := r.readRepoPersonalConfig(repoPath)
	origin, repository := r.projectDefaultOrigin(repoPath)
	result = r.resolveProjectDefault(repoPath, config, origin, repository)
	if err != nil {
		result.LookupStatus = "settings-error"
		result.LookupMessage = "Personal settings could not be read. Check the project folder and try again."
		return result
	}
	updated := reconcileProjectDefault(config, origin, repository)
	if updated != config {
		if saved := r.writeRepoPersonalConfig(repoPath, updated); !saved.Success {
			result.LookupStatus, result.LookupMessage = "settings-error", saved.Error
			return result
		}
		config = updated
	}
	if !refresh {
		return result
	}
	// Revalidate origin and fallback refs after every lookup, even failed ones.
	defer func() {
		status, message := result.LookupStatus, result.LookupMessage
		currentOrigin, currentRepository := r.projectDefaultOrigin(repoPath)
		updated := reconcileProjectDefault(config, currentOrigin, currentRepository)
		if updated != config {
			if saved := r.writeRepoPersonalConfig(repoPath, updated); !saved.Success {
				status, message = "settings-error", saved.Error
			}
		}
		result = r.resolveProjectDefault(repoPath, updated, currentOrigin, currentRepository)
		result.LookupStatus, result.LookupMessage = status, message
	}()
	if repository == "" {
		result.LookupStatus = "not-github"
		result.LookupMessage = "No GitHub default is known. You can choose a local fallback in Repository Settings."
		return result
	}
	service := NewGitHubService()
	ctx, cancel := service.githubAuthContext()
	defer cancel()
	client, err := service.githubClient(ctx)
	if err != nil {
		result.LookupStatus = "unavailable"
		result.LookupMessage = "GitHub's default could not be checked. Check your connection and sign-in, then refresh."
		return result
	}
	owner, name, _ := strings.Cut(repository, "/")
	var metadata struct {
		Repository struct {
			NameWithOwner string          `json:"nameWithOwner"`
			DefaultBranch json.RawMessage `json:"defaultBranchRef"`
		} `json:"repository"`
	}
	const query = `query($owner: String!, $name: String!) {
		repository(owner: $owner, name: $name) { nameWithOwner defaultBranchRef { name } }
	}`
	if err := queryGitHubGraphQL(ctx, client, query, map[string]any{"owner": owner, "name": name}, &metadata); err != nil {
		result.LookupStatus = "unavailable"
		result.LookupMessage = "GitHub's default could not be checked. Check your connection and sign-in, then refresh."
		return result
	}
	var branch struct {
		Name string `json:"name"`
	}
	// Only explicit null is authoritative evidence of an empty repository.
	rawDefault := metadata.Repository.DefaultBranch
	noDefault := string(rawDefault) == "null"
	if !validGitHubRepositoryName(metadata.Repository.NameWithOwner) ||
		json.Unmarshal(rawDefault, &branch) != nil ||
		(!noDefault && !r.runner.RunGit(repoPath, "check-ref-format", "refs/heads/"+branch.Name).Success) {
		result.LookupStatus = "invalid-response"
		result.LookupMessage = "GitHub's default could not be read. Try refreshing again."
		return result
	}
	currentOrigin, currentRepository := r.projectDefaultOrigin(repoPath)
	if projectDefaultOriginIdentity(currentOrigin, currentRepository) != projectDefaultOriginIdentity(origin, repository) {
		result.LookupStatus, result.LookupMessage = "origin-changed", "The project's connection changed. Refresh to check its default branch."
		return result
	}
	updated = config
	updated.DefaultBranch.AutomaticBranch = branch.Name
	updated.DefaultBranch.AutomaticOrigin = repository
	if saved := r.writeRepoPersonalConfig(repoPath, updated); !saved.Success {
		result.LookupStatus, result.LookupMessage = "settings-error", saved.Error
		return result
	}
	config = updated
	result.LookupStatus = "github"
	if noDefault {
		result.LookupStatus, result.LookupMessage = "no-default", "GitHub reports no default branch. You can choose a local fallback in Repository Settings."
	}
	return result
}

// SetProjectDefaultBranch stores an exact fallback after one UI confirmation.
// A known GitHub default cannot be overridden. No checkout or remote is changed.
func (r *RepositorySettingsService) SetProjectDefaultBranch(repoPath, branch, expectedOrigin string) OperationResult {
	projectDefaultBranchMu.Lock()
	defer projectDefaultBranchMu.Unlock()
	config, err := r.readRepoPersonalConfig(repoPath)
	if err != nil {
		return failedOp("Personal settings could not be read. Check the project folder and try again.")
	}
	origin, repository := r.projectDefaultOrigin(repoPath)
	if projectDefaultOriginIdentity(origin, repository) != expectedOrigin {
		return failedOp("The project's connection changed. Refresh Repository Settings and try again.")
	}

	config = reconcileProjectDefault(config, origin, repository)
	if r.resolveProjectDefault(repoPath, config, origin, repository).Source == ProjectDefaultSourceGitHub {
		return failedOp("GitHub's default is already known and takes precedence. Refresh Repository Settings to see it.")
	}
	if !r.projectDefaultUsable(repoPath, branch, true) {
		return failedOp("That branch is unavailable. Refresh the project and choose an available branch.")
	}
	config.DefaultBranch.FallbackBranch = branch
	config.DefaultBranch.FallbackOrigin = projectDefaultOriginIdentity(origin, repository)
	config.DefaultBranch.FallbackBound = true
	return r.writeRepoPersonalConfig(repoPath, config)
}

// ClearProjectDefaultFallback removes the preference without requiring a replacement.
func (r *RepositorySettingsService) ClearProjectDefaultFallback(repoPath, expectedOrigin string) OperationResult {
	projectDefaultBranchMu.Lock()
	defer projectDefaultBranchMu.Unlock()
	config, err := r.readRepoPersonalConfig(repoPath)
	if err != nil {
		return failedOp("Personal settings could not be read. Check the project folder and try again.")
	}
	origin, repository := r.projectDefaultOrigin(repoPath)
	if projectDefaultOriginIdentity(origin, repository) != expectedOrigin {
		return failedOp("The project's connection changed. Refresh Repository Settings and try again.")
	}

	config = reconcileProjectDefault(config, origin, repository)
	config.DefaultBranch.FallbackBranch, config.DefaultBranch.FallbackOrigin, config.DefaultBranch.FallbackBound = "", "", false
	return r.writeRepoPersonalConfig(repoPath, config)
}

func (r *RepositorySettingsService) recordInitializedDefaultBranch(repoPath, branch string) OperationResult {
	projectDefaultBranchMu.Lock()
	defer projectDefaultBranchMu.Unlock()
	config, err := r.readRepoPersonalConfig(repoPath)
	if err != nil {
		return failedOp("The new project's settings could not be saved. Check the project folder and try again.")
	}
	origin, repository := r.projectDefaultOrigin(repoPath)
	config.DefaultBranch.FallbackBranch = branch
	config.DefaultBranch.FallbackOrigin = projectDefaultOriginIdentity(origin, repository)
	config.DefaultBranch.FallbackBound = true
	return r.writeRepoPersonalConfig(repoPath, config)
}

func writePersonalConfigAtomic(directory, destination string, data []byte, replace func(string, string) error) error {
	file, err := os.CreateTemp(directory, personalConfigTempPattern)
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if _, err := file.Write(data); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return replace(file.Name(), destination)
}
