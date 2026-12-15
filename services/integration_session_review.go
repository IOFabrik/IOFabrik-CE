package services

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"

	"iofabrik/internal/acdpair"
)

// New Sync reviews use isolated stages. Interrupted merges retain the
// previously staged resolutions in the project's index.
type SessionReview struct {
	Revision     string              `json:"revision"`
	Files        []SessionReviewFile `json:"files"`
	SelectedPath string              `json:"selectedPath"`
	Error        string              `json:"error,omitempty"`
	Ended        bool                `json:"ended,omitempty"`
	Draft        bool                `json:"draft,omitempty"`
}

type SessionReviewFile struct {
	Path       string               `json:"path"`
	Conflicted bool                 `json:"conflicted"`
	Base       SessionReviewVersion `json:"base"`
	Current    SessionReviewVersion `json:"current"`
	Incoming   SessionReviewVersion `json:"incoming"`
	Choice     string               `json:"choice,omitempty"`
}

type SessionReviewVersion struct {
	Mode        string `json:"mode,omitempty"`
	Path        string `json:"path,omitempty"`
	State       string `json:"state"`
	Ref         string `json:"ref"`
	Fingerprint string `json:"fingerprint"`
}

func externalOperationInProgress(git gitAdminPathRunner, repo string) bool {
	names, err := gitAdminPaths(git, repo, "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "SQUASH_MSG", "BISECT_START")
	if err != nil {
		return true
	}
	for _, name := range names {
		if _, err := os.Stat(name); !os.IsNotExist(err) {
			return true
		}
	}
	return false
}

const reviewChanged = "The project changed outside this review. Restore the original files and branch, then reopen the review."
const reviewUnreadable = "Could not verify the files for this review. Check the project and try again."

// Status alone cannot distinguish edits to an already conflicted file. Include
// the actual bytes of every unmerged path and the complete staged object list.
func reviewRevision(git gitAdminPathRunner, repo string) (string, error) {
	index := git.RunGit(repo, "ls-files", "--stage", "-z")
	status := git.RunGit(repo, "status", "--porcelain=v1", "--no-renames", "-z", "--untracked-files=all")
	if !index.Success || !status.Success {
		return "", fmt.Errorf(reviewUnreadable)
	}
	hash := sha256.New()
	io.WriteString(hash, index.Stdout)
	for _, line := range strings.Split(status.Stdout, "\x00") {
		if line == "" {
			continue
		}
		if len(line) < 4 || !utf8.ValidString(line) {
			return "", fmt.Errorf(reviewUnreadable)
		}
		code, name := line[:2], line[3:]
		if !strings.Contains(code, "U") && code != "AA" && code != "DD" {
			if code[1] != ' ' {
				return "", fmt.Errorf(reviewChanged)
			}
			continue
		}
		fmt.Fprintf(hash, "\x00%s\x00", name)
		if err := hashReviewFile(hash, repo, name, false); err != nil {
			return "", err
		}
	}
	return fmt.Sprintf("%x", hash.Sum(nil)), nil
}

const missingReviewFile = "missing"

func hashReviewFile(hash io.Writer, repo, name string, checkout bool) error {
	file := filepath.Join(repo, filepath.FromSlash(name))
	info, err := os.Lstat(file)
	// A file at this exact path is absent on the directory side of
	// a tracked file/directory replacement. Hash its children separately.
	if os.IsNotExist(err) || checkout && (comparisonPathAbsent(err) || err == nil && info.IsDir()) {
		io.WriteString(hash, missingReviewFile)
		return nil
	}
	if err != nil || !info.Mode().IsRegular() {
		return fmt.Errorf(reviewUnreadable)
	}
	f, err := os.Open(file)
	if err != nil {
		return fmt.Errorf(reviewUnreadable)
	}
	defer f.Close()
	fmt.Fprintf(hash, "%d %d:", info.Mode(), info.Size())
	if _, err := io.Copy(hash, f); err != nil {
		return fmt.Errorf(reviewUnreadable)
	}
	return nil
}

func reviewIndexDigest(git gitAdminPathRunner, repo string) string {
	entries := git.RunGit(repo, "ls-files", "--stage", "-z")
	if !entries.Success {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(entries.Stdout)))
}

// Git may stop after checking out only some paths (for example, when a
// controller is open in another program). Record original bytes only where
// they differ from the selected tree. Each path must match one of the two.
func pendingReviewFiles(git gitAdminPathRunner, repo, tree string) (map[string]string, error) {
	diff := git.RunGit(repo, "diff", "--name-only", "--no-renames", "--no-ext-diff", "--no-textconv", "-z", tree, "--")
	if !diff.Success {
		return nil, fmt.Errorf(reviewUnreadable)
	}
	files := make(map[string]string)
	for _, name := range strings.Split(diff.Stdout, "\x00") {
		if name == "" {
			continue
		}
		hash := sha256.New()
		if !utf8.ValidString(name) || hashReviewFile(hash, repo, name, true) != nil {
			return nil, fmt.Errorf(reviewUnreadable)
		}
		files[name] = fmt.Sprintf("%x", hash.Sum(nil))
	}
	return files, nil
}

func matchesPendingCheckout(git gitAdminPathRunner, session integrationSession) bool {
	repo := session.OpenProjectPath
	if session.PreparedTree == "" || session.PreparedIndex == "" || reviewIndexDigest(git, repo) != session.PreparedIndex {
		return false
	}
	if session.Plan != nil {
		runner, ok := git.(*CommandRunner)
		if !ok || session.MergeIdentity == "" {
			return false
		}
		index, err := gitAdminPath(git, repo, "index")
		if err != nil {
			return false
		}
		draft, cleanup, err := reviewIndex(runner, index)
		if err != nil {
			return false
		}
		defer cleanup()
		if err := trackCheckoutAdditions(draft, session); err != nil {
			return false
		}
		git = draft
	}
	extra := git.RunGit(repo, "ls-files", "--others", "--exclude-standard", "-z")
	remaining, err := pendingReviewFiles(git, repo, session.PreparedTree)
	if !extra.Success || extra.Stdout != "" || err != nil {
		return false
	}
	for name, digest := range remaining {
		if session.PreparedFiles[name] != digest {
			return false
		}
	}
	return true
}

func validateReviewOrigin(git gitAdminPathRunner, session integrationSession) error {
	repo := session.OpenProjectPath
	if externalOperationInProgress(git, repo) {
		return fmt.Errorf(reviewChanged)
	}
	if session.Plan == nil || session.MergeIdentity != "" {
		// Once Git has started the merge, its pinned parents still identify
		// a safe cancellation even if another fetch moves the upstream.
		return validateRecoveryMerge(git, session)
	}
	if mergeInProgress(git, repo) || strings.TrimSpace(git.RunGit(repo, "symbolic-ref", "-q", "HEAD").Stdout) != session.SourceRef ||
		strings.TrimSpace(git.RunGit(repo, "rev-parse", "--verify", "HEAD^{commit}").Stdout) != session.FeatureOIDBeforeMerge {
		return fmt.Errorf(reviewChanged)
	}
	return validateSyncUpstream(git, session)
}

func validateSyncUpstream(git gitAdminPathRunner, session integrationSession) error {
	upstream := git.RunGit(session.OpenProjectPath, "rev-parse", "--verify", session.RemoteDestinationRef+"^{commit}")
	if !upstream.Success || strings.TrimSpace(upstream.Stdout) != session.RemoteDestinationOID {
		return fmt.Errorf("Shared changes moved since this review started. Cancel this Sync and start a new one.")
	}
	return nil
}

func validateSessionReview(git gitAdminPathRunner, session integrationSession) error {
	if !sessionUsesOpenProject(session) || session.Review == nil || session.Review.Revision == "" ||
		(session.State != integrationStateNeedsDecisions && session.State != integrationStateReady && session.State != integrationStateFailed && !(session.Plan != nil && session.State == integrationStateApplying)) {
		return fmt.Errorf("This review is no longer active. Reopen the project and check its status.")
	}
	if err := validateReviewOrigin(git, session); err != nil {
		return err
	}
	if session.Plan != nil && session.MergeIdentity != "" && session.PreparedIndex != "" {
		if !matchesPendingCheckout(git, session) {
			return fmt.Errorf(reviewChanged)
		}
		return nil
	}
	revision, err := reviewRevision(git, session.OpenProjectPath)
	if (err != nil || revision != session.Review.Revision) && !matchesPendingCheckout(git, session) {
		return fmt.Errorf(reviewChanged)
	}
	return nil
}

// Group only generated files owned by an ACD. An unrelated file in the
// preview directory must never be replaced by an ACD choice.
func reviewOwner(name string, owners map[string]string) string {
	for dir := path.Dir(name); dir != "." && dir != "/"; dir = path.Dir(dir) {
		if source := owners[dir]; source != "" && acdpair.Owned(strings.TrimPrefix(name, dir+"/")) {
			return source
		}
	}
	return name
}

type reviewInputs struct {
	trees        [3]*gitACDSnapshot
	refs         [3]string
	stages       map[string]map[int]unmergedStage
	owners       map[string]string
	renames      map[string][3]string
	incompatible [3]map[string]bool
}

func readReviewInputs(runner *CommandRunner, session integrationSession) (reviewInputs, error) {
	var in reviewInputs
	repo := session.OpenProjectPath
	git := *runner
	git.localRead = true
	if replacements := git.RunGit(repo, "for-each-ref", "--count=1", "--format=%(refname)", "refs/replace"); !replacements.Success || replacements.Stdout != "" {
		return in, fmt.Errorf(reviewUnreadable)
	}
	base := git.RunGit(repo, "merge-base", "--all", session.FeatureOIDBeforeMerge, session.RemoteDestinationOID)
	if !base.Success || len(strings.Fields(base.Stdout)) != 1 {
		return in, fmt.Errorf(reviewUnreadable)
	}
	in.refs = [3]string{strings.TrimSpace(base.Stdout), session.FeatureOIDBeforeMerge, session.RemoteDestinationOID}
	in.owners = make(map[string]string)
	for i, ref := range in.refs {
		tree, err := readACDTree(context.Background(), &git, repo, ref)
		if err != nil {
			return in, fmt.Errorf(reviewUnreadable)
		}
		in.trees[i] = tree
		for name := range tree.files {
			if acdpair.Eligible(path.Base(name)) {
				root := acdpair.Preview(name)
				if prev, ok := in.owners[root]; ok && prev != name {
					return in, fmt.Errorf(reviewUnreadable)
				}
				in.owners[root] = name
			}
		}
	}
	var records []string
	if session.Plan != nil {
		records = session.Plan.Stages
	} else {
		unmerged := git.RunGit(repo, "ls-files", "--unmerged", "-z")
		if !unmerged.Success {
			return in, fmt.Errorf(reviewUnreadable)
		}
		records = strings.Split(unmerged.Stdout, "\x00")
	}
	files, err := parseUnmergedEntries(records)
	if err != nil {
		return in, fmt.Errorf(reviewUnreadable)
	}
	in.stages = make(map[string]map[int]unmergedStage)
	for _, file := range files {
		in.stages[file.path] = file.stages
	}
	in.findReviewRenames(&git, repo)
	// Older sessions can have a partially resolved ACD group. A whole-file
	// choice must agree with every member already staged by the older build.
	if (sessionIsMergeRecovery(session) || session.PushIdentity == "") && len(in.owners) != 0 {
		resolved, err := priorMergeDecisions(&git, repo)
		if err != nil {
			return in, err
		}
		for side := 1; side <= 2; side++ {
			diff := git.RunGit(repo, "diff", "--cached", "--name-only", "--no-ext-diff", "--no-renames", "-z", in.refs[side])
			if !diff.Success {
				return in, fmt.Errorf(reviewUnreadable)
			}
			in.incompatible[side] = map[string]bool{}
			for _, name := range strings.Split(diff.Stdout, "\x00") {
				if name != "" && in.stages[name] == nil && (resolved == nil || resolved[name]) {
					in.incompatible[side][reviewOwner(name, in.owners)] = true
				}
			}
		}
	}
	return in, nil
}

// Git puts the three stages of a rename/edit conflict at the new path.
// Only follow a rename when every stage matches its original tree exactly.
func (in *reviewInputs) findReviewRenames(git *CommandRunner, repo string) {
	in.renames = make(map[string][3]string)
	for side := 1; side <= 2; side++ {
		other := 3 - side
		needed := false
		for name, stages := range in.stages {
			if len(stages) == 3 && in.trees[0].objects[name] == "" && in.trees[side].objects[name] != "" && in.trees[other].objects[name] == "" {
				needed = true
				break
			}
		}
		if !needed {
			continue
		}
		changes, err := (&GitService{runner: git}).comparisonFiles(context.Background(), repo, in.refs[0], in.refs[side])
		if err != nil {
			continue
		}
		for _, change := range changes {
			old, name := change.OldPath, change.Path
			if change.Status != "renamed" || len(in.stages[name]) != 3 || !utf8.ValidString(old) ||
				in.stages[old] != nil || in.trees[other].objects[name] != "" ||
				acdpair.Eligible(path.Base(old)) || acdpair.Eligible(path.Base(name)) ||
				reviewOwner(old, in.owners) != old || reviewOwner(name, in.owners) != name {
				continue
			}
			paths := [3]string{old, old, old}
			paths[side] = name
			valid := true
			for i, source := range paths {
				stage := in.stages[name][i+1]
				if stage.oid != in.trees[i].objects[source] || stage.mode != in.trees[i].files[source].Mode {
					valid = false
				}
			}
			if valid {
				in.renames[name] = paths
			}
		}
	}
}

// AUTO_MERGE records Git's automatic result. Resolve-undo entries also
// identify staged conflicts where choosing ours left the same binary bytes.
// Without that baseline, conservatively protect every staged group member.
func priorMergeDecisions(git *CommandRunner, repo string) (map[string]bool, error) {
	auto := git.RunGit(repo, "rev-parse", "--verify", "--quiet", "AUTO_MERGE^{tree}")
	if !auto.Success {
		return nil, nil
	}
	changed := git.RunGit(repo, "diff", "--cached", "--name-only", "--no-ext-diff", "--no-renames", "-z", strings.TrimSpace(auto.Stdout))
	undo := git.RunGit(repo, "ls-files", "--resolve-undo", "-z")
	files, err := parseUnmergedEntries(strings.Split(undo.Stdout, "\x00"))
	if !changed.Success || !undo.Success || err != nil {
		return nil, fmt.Errorf(reviewUnreadable)
	}
	resolved := make(map[string]bool)
	for _, name := range strings.Split(changed.Stdout, "\x00") {
		resolved[name] = true
	}
	for _, file := range files {
		resolved[file.path] = true
	}
	return resolved, nil
}

func (in *reviewInputs) version(name string, i int, verify bool) SessionReviewVersion {
	tree := in.trees[i]
	merged := name
	v := SessionReviewVersion{State: "unavailable", Ref: in.refs[i]}
	if paths, renamed := in.renames[merged]; renamed {
		name, v.Path = paths[i], paths[i]
	}
	v.Fingerprint = tree.objects[name]
	if verify && in.incompatible[i][name] {
		return v
	}
	entry, present := tree.files[name]
	if stages, ok := in.stages[merged]; ok {
		stage, exists := stages[i+1]
		if exists != present || exists && (stage.oid != v.Fingerprint || stage.mode != entry.Mode) {
			return v
		}
	}
	if !present {
		v.State = "absent"
		v.Fingerprint = "absent"
		return v
	}
	if v.Fingerprint == "" || entry.Size < 0 || (entry.Mode != "100644" && entry.Mode != "100755") {
		return v
	}
	if verify {
		if entry.Size <= 1024 {
			data, err := tree.Read(name)
			if err != nil {
				return v
			}
			d, pointer, err := acdpair.LFSPointer(data)
			if err != nil {
				return v
			}
			if pointer {
				if _, err := (&GitService{runner: tree.runner}).verifiedLocalLFSPayload(context.Background(), tree.repo, d, false); err != nil {
					return v
				}
			}
		} else {
			// A partial clone may lack unrelated ACDs. Verify only this
			// object, streaming and checking its Git identity.
			ctx, cancel := context.WithTimeout(tree.ctx, tree.runner.Timeout)
			defer cancel()
			if _, err := tree.hashBlobs(ctx, map[string]int64{v.Fingerprint: entry.Size}, nil); err != nil {
				return v
			}
		}
	}
	v.State = "present"
	v.Mode = entry.Mode
	return v
}

func captureSessionReview(runner *CommandRunner, session *integrationSession) error {
	if session.Review != nil {
		if err := validateSessionReview(runner, *session); err != nil || session.Review.Files != nil {
			return err
		}
	}
	if err := validateReviewOrigin(runner, *session); err != nil {
		return err
	}
	repo := session.OpenProjectPath
	if session.Plan == nil {
		identity, err := mergeIdentity(runner, repo)
		if err != nil {
			return fmt.Errorf(reviewUnreadable)
		}
		session.MergeIdentity = identity
	}
	// A new Sync has no prior user decisions. Until its first checkpoint,
	// only Git's own automatic merge can establish the original contents.
	// Older recovery records deliberately retain their staged resolutions.
	if session.Plan == nil && session.Review == nil && sessionIsDefaultSync(*session) && session.PushIdentity != "" {
		undo := runner.RunGit(repo, "ls-files", "--resolve-undo", "-z")
		if !undo.Success || undo.Stdout != "" || !runner.RunGit(repo, "diff", "--quiet", "--no-ext-diff", "--no-textconv", "AUTO_MERGE^{tree}", "--").Success {
			return fmt.Errorf("The original Sync files could not be verified. Finish or cancel the merge in Git, then reopen this project.")
		}
	}
	stamp, err := reviewRevision(runner, repo)
	if err != nil {
		return err
	}
	// Even if inspection fails, the original revision still permits a safe
	// cancel. Nil files distinguish incomplete evidence from an empty merge.
	session.Review = &SessionReview{Revision: stamp}
	in, err := readReviewInputs(runner, *session)
	if err != nil {
		return err
	}
	changed := make(map[string]bool)
	resultDiff := []string{"--cached", in.refs[1]}
	if session.Plan != nil {
		resultDiff = []string{in.refs[1], session.Plan.Tree}
	}
	for _, args := range [][]string{{in.refs[0], in.refs[2]}, resultDiff} {
		diff := runner.RunGit(repo, append([]string{"diff", "--name-only", "--no-ext-diff", "--no-renames", "-z"}, args...)...)
		if !diff.Success {
			return fmt.Errorf(reviewUnreadable)
		}
		for _, name := range strings.Split(diff.Stdout, "\x00") {
			if name == "" {
				continue
			}
			if !utf8.ValidString(name) {
				return fmt.Errorf(reviewUnreadable)
			}
			changed[reviewOwner(name, in.owners)] = false
		}
	}
	for _, paths := range in.renames {
		delete(changed, paths[0])
	}
	for name := range in.stages {
		changed[reviewOwner(name, in.owners)] = true
	}
	review := &SessionReview{Revision: stamp, Files: []SessionReviewFile{}}
	for name, conflict := range changed {
		file := SessionReviewFile{Path: name, Conflicted: conflict, Base: in.version(name, 0, false), Current: in.version(name, 1, conflict), Incoming: in.version(name, 2, conflict)}
		review.Files = append(review.Files, file)
	}
	sort.Slice(review.Files, func(i, j int) bool {
		a, b := review.Files[i], review.Files[j]
		if a.Conflicted != b.Conflicted {
			return a.Conflicted
		}
		return a.Path < b.Path
	})
	if len(review.Files) > 0 {
		review.SelectedPath = review.Files[0].Path
	}
	session.Review = review
	return validateSessionReview(runner, *session)
}

func (session integrationSession) isSyncDraft() bool {
	return sessionIsDefaultSync(session) && session.Plan != nil && session.MergeIdentity == "" &&
		(session.State == integrationStateNeedsDecisions || session.State == integrationStateApplying)
}

// A terminal or a crash after merge --abort can leave only the record.
// Dismissal is metadata-only. Never abort a replacement operation.
func reviewEnded(git gitAdminPathRunner, session integrationSession) bool {
	owner, removed := reviewLocation(git, session)
	if removed {
		return true
	}
	if !sameWorkingCopy(owner, session.OpenProjectPath) || session.isSyncDraft() {
		return false
	}
	if !sessionUsesOpenProject(session) || (session.State != integrationStateNeedsDecisions && session.State != integrationStateReady && session.State != integrationStateFailed && session.State != integrationStateApplying) {
		return false
	}
	repo := session.OpenProjectPath
	heads, err := readMergeHeads(git, repo)
	if err != nil || len(heads) != 0 || externalOperationInProgress(git, repo) {
		return false
	}
	unmerged := git.RunGit(repo, "ls-files", "--unmerged", "-z")
	return unmerged.Success && unmerged.Stdout == "" && git.RunGit(repo, "rev-parse", "--verify", "HEAD^{commit}").Success
}

func (review *SessionReview) choicesComplete() bool {
	if review == nil || review.Files == nil {
		return false
	}
	for _, file := range review.Files {
		if file.Conflicted && file.Choice == "" {
			return false
		}
	}
	return true
}

func (version SessionReviewVersion) needsRefresh() bool {
	// Older reviews did not record the executable bit.
	return version.State == "unavailable" || version.State == "present" && version.Mode == ""
}

// Availability may improve after downloading a missing local LFS object.
// Re-read only pinned versions, never worktree content or new branch tips.
func refreshReviewVersions(git *CommandRunner, session integrationSession) error {
	if session.PreparedTree != "" {
		return nil
	}
	var inputs reviewInputs
	for index := range session.Review.Files {
		file := &session.Review.Files[index]
		if !file.Conflicted || !file.Current.needsRefresh() && !file.Incoming.needsRefresh() {
			continue
		}
		if inputs.trees[0] == nil {
			var err error
			inputs, err = readReviewInputs(git, session)
			if err != nil {
				return err
			}
		}
		file.Current, file.Incoming = inputs.version(file.Path, 1, true), inputs.version(file.Path, 2, true)
	}
	return nil
}

// GetSessionReview returns immutable file identities, including when a later
// external edit has paused the operation. Only the selected diff is loaded.
func (s *IntegrationSessionService) GetSessionReview(id string) SessionReview {
	session, err := s.store.load(id)
	if err != nil {
		return SessionReview{Error: reviewUnreadable, Files: []SessionReviewFile{}}
	}
	release := sharedRepositoryCoordinator.lockRepo(session.OpenProjectPath)
	defer release()
	session, err = s.store.load(id)
	if err != nil || !sessionUsesOpenProject(session) {
		return SessionReview{Error: reviewUnreadable, Files: []SessionReviewFile{}}
	}
	if _, removed := reviewLocation(s.git, session); removed {
		return SessionReview{Ended: true, Error: removedOwnerMessage, Files: []SessionReviewFile{}}
	}
	if session.Review == nil {
		message := session.Error
		if message == "" {
			message = reviewUnreadable
		}
		return SessionReview{Error: message, Files: []SessionReviewFile{}, Ended: reviewEnded(s.git, session), Draft: session.isSyncDraft()}
	}
	review := *session.Review
	review.Draft = session.isSyncDraft()
	if review.Files == nil {
		review.Files = []SessionReviewFile{}
	}
	if err := validateSessionReview(s.git, session); err != nil {
		review.Error = err.Error()
		review.Ended = reviewEnded(s.git, session)
	} else if err := refreshReviewVersions(s.git, session); err != nil {
		review.Error = err.Error()
	}
	return review
}

// SaveSessionChoice persists selection and whole-file preferences only. An
// empty choice clears the preference. "select" leaves the preference intact.
func (s *IntegrationSessionService) SaveSessionChoice(id, revision, name, choice, previous string) OperationResult {
	session, release, err := s.lockSession(id, false)
	if err != nil {
		return failedOp(reviewActionError(err))
	}
	defer release()
	if session.Review == nil || session.Review.Revision != revision || session.PreparedTree != "" && choice != "select" {
		return failedOp(reviewChanged)
	}
	if err := validateSessionReview(s.git, session); err != nil {
		return failedOp(err.Error())
	}
	if choice != "select" {
		if err := refreshReviewVersions(s.git, session); err != nil {
			return failedOp(err.Error())
		}
	}
	for i := range session.Review.Files {
		file := &session.Review.Files[i]
		if file.Path != name {
			continue
		}
		wasReady := session.Review.choicesComplete()
		if choice != "select" {
			if file.Choice != previous {
				return failedOp("This file's choice changed in another window. Check the latest choice and try again.")
			}
			if !file.Conflicted || !(choice == "" || choice == "current" && file.Current.State != "unavailable" || choice == "incoming" && file.Incoming.State != "unavailable") {
				return failedOp("This version is unavailable. Choose a verified version.")
			}
			file.Choice = choice
		}
		session.Review.SelectedPath = name
		if err := s.store.save(session); err != nil {
			return failedOp("Could not save your choice. Check local storage and try again.")
		}
		if wasReady != session.Review.choicesComplete() {
			s.emit(session)
		}
		return successOp("Review saved.")
	}
	return failedOp("This file is not part of this review.")
}
