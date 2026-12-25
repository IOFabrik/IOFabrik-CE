package services

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

const (
	rebuildACD     = "Line.ACD"
	rebuildContent = "Line.preview/" + acdpair.ContentRoot + "/"
)

func tagXML(name, value string) string {
	return `<?xml version="1.0" encoding="utf-8"?><Tag Name="` + name + `" DataType="DINT"><Data>` + value + `</Data></Tag>`
}

// writeProject writes an ACD with a preview of exactly these files.
func writeProject(t *testing.T, repo, acd string, files map[string]string) {
	t.Helper()
	preview := filepath.Join(repo, "Line.preview")
	if err := os.RemoveAll(preview); err != nil {
		t.Fatal(err)
	}
	writePreviewFixture(t, preview, "routine")
	for name, content := range files {
		writeActionFile(t, repo, rebuildContent+name, []byte(content))
	}
	writeActionFile(t, repo, rebuildACD, []byte(acd))
	manifest := acdpair.Manifest{
		SchemaVersion: acdpair.SchemaVersion,
		Source:        acdpair.File{Path: rebuildACD, Digest: acdpair.HashBytes([]byte(acd))},
		Generator:     acdpair.Generator{HelperVersion: "test", VendorRevision: "0123456789abcdef0123456789abcdef01234567", FormatVersion: 2},
		Files:         previewFixtureInventory(t, preview),
	}
	for _, file := range manifest.Files {
		if file.Path == acdpair.OptionsPath {
			manifest.Generator.ConfigurationSHA256 = file.SHA256
		}
	}
	writeBrowseManifest(t, preview, manifest)
}

func saveProject(t *testing.T, repo, acd string, files map[string]string) string {
	t.Helper()
	writeProject(t, repo, acd, files)
	runGitCmd(t, repo, "add", "-A")
	runGitCmd(t, repo, "commit", "-m", acd)
	return revParse(t, repo, "HEAD")
}

// newProjectRepo saves base on main and feature, then one version on each.
func newProjectRepo(t *testing.T, base, target, source map[string]string) string {
	t.Helper()
	repo := newFeatureBranchRepo(t)
	saveProject(t, repo, "base ACD", base)
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	if source != nil {
		saveProject(t, repo, "feature ACD", source)
	}
	if target != nil {
		runGitCmd(t, repo, "switch", "main")
		saveProject(t, repo, "main ACD", target)
		runGitCmd(t, repo, "switch", "feature")
	}
	return repo
}

func prepareProjects(t *testing.T, repo string, choices ...LocalMergeChoice) (*preparedMerge, string, []ACDRebuild) {
	t.Helper()
	runner := NewCommandRunner().forMergeRead()
	prepared, err := prepareTree(runner, repo, revParse(t, repo, "main"), revParse(t, repo, "feature"), "")
	if err != nil {
		t.Fatal(err)
	}
	tree, failure := prepared.resolveTree(runner, repo, choices, nil)
	if failure != "" {
		t.Fatal(failure)
	}
	projects, err := prepared.rebuilds(runner, repo, tree, [2]string{"main", "feature"})
	if err != nil {
		t.Fatal(err)
	}
	return prepared, tree, projects
}

func TestRebuildPlanSettlesGeneratedFilesWithoutAChoice(t *testing.T) {
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	repo := newProjectRepo(t,
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level},
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level},
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": tagXML("Level", "2")})
	prepared, tree, projects := prepareProjects(t, repo)
	if len(prepared.Conflicts) != 0 || len(prepared.Stages) != 0 {
		t.Fatalf("generated files still need a choice: %v %v", prepared.Conflicts, prepared.Stages)
	}
	if len(prepared.Files) != 1 || prepared.Files[0].Path != rebuildContent+"Tags/Level.xml" ||
		prepared.Files[0].Merged.Ref != prepared.Tree {
		t.Fatalf("unexpected review files: %+v", prepared.Files)
	}
	for _, name := range []string{rebuildACD, "Line.preview/manifest.json"} {
		if revParse(t, repo, tree+":"+name) != revParse(t, repo, "main:"+name) {
			t.Fatalf("%s was not kept from the target branch", name)
		}
	}
	if len(projects) != 1 || projects[0].Project != rebuildACD || projects[0].Blocked != "" || !projects[0].InGit || len(projects[0].Mentions) != 0 {
		t.Fatalf("unexpected rebuild plan: %+v", projects)
	}
}

// recordSource saves the state after a move: the manifest still names the path
// where the preview was generated.
func recordSource(t *testing.T, repo, recorded string) {
	t.Helper()
	preview := filepath.Join(repo, "Line.preview")
	data, err := os.ReadFile(filepath.Join(preview, acdpair.ManifestName))
	if err != nil {
		t.Fatal(err)
	}
	var manifest acdpair.Manifest
	if err := acdpair.Decode(data, &manifest); err != nil {
		t.Fatal(err)
	}
	manifest.Source.Path = recorded
	writeBrowseManifest(t, preview, manifest)
	runGitCmd(t, repo, "commit", "-am", "move project")
}

func TestRebuildPlanFindsAMovedProject(t *testing.T) {
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	for name, recorded := range map[string]string{"moved": "Plant/Former.ACD", "extension case": "Line.acd"} {
		t.Run(name, func(t *testing.T) {
			repo := newProjectRepo(t,
				map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level},
				map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level},
				map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": tagXML("Level", "2")})
			for _, branch := range []string{"main", "feature"} {
				runGitCmd(t, repo, "switch", branch)
				recordSource(t, repo, recorded)
			}
			prepared, _, projects := prepareProjects(t, repo)
			if len(prepared.Conflicts) != 0 {
				t.Fatalf("generated files still need a choice: %v", prepared.Conflicts)
			}
			if len(projects) != 1 || projects[0].Project != rebuildACD || projects[0].Blocked != "" || !projects[0].InGit {
				t.Fatalf("unexpected rebuild plan: %+v", projects)
			}
		})
	}
}

func TestMergeFollowsAProjectThatOneBranchMoved(t *testing.T) {
	repo := newProjectRepo(t, map[string]string{"Tags/Speed.xml": tagXML("Speed", "1")},
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "2")}, nil)
	if err := os.Mkdir(filepath.Join(repo, "Plant"), 0700); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "mv", rebuildACD, "Plant/Moved.ACD")
	runGitCmd(t, repo, "mv", "Line.preview", "Plant/Moved.preview")
	runGitCmd(t, repo, "commit", "-m", "move project")
	prepared, tree, projects := prepareProjects(t, repo)
	if len(prepared.Conflicts) != 0 || len(projects) != 0 {
		t.Fatalf("unexpected review: %v %+v", prepared.Conflicts, projects)
	}
	snapshot, err := readACDTree(t.Context(), NewCommandRunner(), repo, tree)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := acdpair.ValidateGroup(snapshot, "Plant/Moved.ACD"); err != nil {
		t.Fatal(err)
	}
}

// The SDK writes a new creation date into each ACD that it builds.
func TestRebuildPlanSettlesTheDateOfEachNewACD(t *testing.T) {
	const main = "RSLogix5000Content.xml"
	project := func(date, slice, comment string) map[string]string {
		return map[string]string{main: "<RSLogix5000Content>\n<Controller Name=\"Line\" TimeSlice=\"" + slice + "\" ProjectCreationDate=\"" + date + "\">\n" +
			"<Security/>\n<SafetyInfo/>\n<Description>" + comment + "</Description>\n</Controller>\n</RSLogix5000Content>\n"}
	}
	for name, test := range map[string]struct {
		source, merged map[string]string
	}{
		"only the date":      {project("Wed", "20", "old"), project("Tue", "20", "old")},
		"another setting":    {project("Wed", "20", "new"), project("Tue", "20", "new")},
		"the same attribute": {project("Wed", "30", "old"), nil},
	} {
		t.Run(name, func(t *testing.T) {
			target := project("Tue", "20", "old")
			base := project("Mon", "20", "old")
			if test.merged == nil {
				base = project("Mon", "10", "old")
			}
			repo := newProjectRepo(t, base, target, test.source)
			prepared, err := prepareTree(NewCommandRunner(), repo, revParse(t, repo, "main"), revParse(t, repo, "feature"), "")
			if err != nil {
				t.Fatal(err)
			}
			if test.merged == nil {
				if len(prepared.Conflicts) != 1 || !prepared.Files[0].Conflicted || prepared.Files[0].Path != rebuildContent+main {
					t.Fatalf("a real conflict was hidden: %+v", prepared.Files)
				}
				return
			}
			if len(prepared.Conflicts) != 0 || len(prepared.Stages) != 0 {
				t.Fatalf("the date still needs a choice: %v", prepared.Stages)
			}
			if got := runGitOutput(t, repo, "show", prepared.Tree+":"+rebuildContent+main); strings.TrimSpace(got) != strings.TrimSpace(test.merged[main]) {
				t.Fatalf("unexpected merged file:\n%s", got)
			}
			// The review lists what the merge adds to the target branch.
			if test.merged[main] == target[main] {
				if len(prepared.Files) != 0 {
					t.Fatalf("a date is listed as a change: %+v", prepared.Files)
				}
			} else if len(prepared.Files) != 1 || prepared.Files[0].Conflicted || prepared.Files[0].Merged == nil ||
				prepared.Files[0].Merged.State != "present" || prepared.Files[0].Merged.Ref != prepared.Tree {
				t.Fatalf("the merged setting is not in the review: %+v", prepared.Files)
			}
		})
	}
}

func TestRebuildPlanUsesAnExistingACDWhenItMatches(t *testing.T) {
	old, edited := tagXML("Speed", "1"), tagXML("Speed", "2")
	for _, tt := range []struct {
		name           string
		target, source map[string]string
		choices        []LocalMergeChoice
		want           string
	}{
		{"only source changed", nil, map[string]string{"Tags/Speed.xml": edited}, nil, "feature ACD"},
		{"target saved without edits", map[string]string{"Tags/Speed.xml": old}, map[string]string{"Tags/Speed.xml": edited}, nil, "feature ACD"},
		{"source saved without edits", map[string]string{"Tags/Speed.xml": edited}, map[string]string{"Tags/Speed.xml": old}, nil, "main ACD"},
		{"incoming chosen", map[string]string{"Tags/Speed.xml": edited}, map[string]string{"Tags/Speed.xml": tagXML("Speed", "3")},
			[]LocalMergeChoice{{Path: rebuildContent + "Tags/Speed.xml", Side: "incoming"}}, "feature ACD"},
		{"current chosen", map[string]string{"Tags/Speed.xml": edited}, map[string]string{"Tags/Speed.xml": tagXML("Speed", "3")},
			[]LocalMergeChoice{{Path: rebuildContent + "Tags/Speed.xml", Side: "current"}}, "main ACD"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			repo := newProjectRepo(t, map[string]string{"Tags/Speed.xml": old}, tt.target, tt.source)
			_, tree, projects := prepareProjects(t, repo, tt.choices...)
			if len(projects) != 0 {
				t.Fatalf("offered an unnecessary rebuild: %+v", projects)
			}
			if got := runGitOutput(t, repo, "show", tree+":"+rebuildACD); got != tt.want {
				t.Fatalf("ACD = %q, want %q", got, tt.want)
			}
			snapshot, err := readACDTree(t.Context(), NewCommandRunner(), repo, tree)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := acdpair.ValidateGroup(snapshot, rebuildACD); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestRebuildPlanNamesAnOutdatedPreview(t *testing.T) {
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	for _, branch := range []string{"main", "feature"} {
		for _, change := range []string{"ACD", "preview"} {
			t.Run(branch+" "+change, func(t *testing.T) {
				repo := newProjectRepo(t,
					map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level},
					map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level},
					map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": tagXML("Level", "2")})
				runGitCmd(t, repo, "switch", branch)
				if change == "ACD" {
					commitFileAt(t, repo, rebuildACD, "later save", "save ACD only")
				} else {
					commitFileAt(t, repo, rebuildContent+"Routine.xml", "edited by hand", "edit preview")
				}
				runGitCmd(t, repo, "switch", "feature")
				_, _, projects := prepareProjects(t, repo)
				if len(projects) != 1 || !strings.Contains(projects[0].Blocked, rebuildACD+" on "+branch+" ") {
					t.Fatalf("outdated preview was not named: %+v", projects)
				}
				service := newTestIntegrationService(t)
				review := service.PrepareLocalMergeReview(repo, "feature", "main")
				if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.State != "applied" {
					t.Fatalf("an outdated preview blocked the merge: %+v", result)
				}
			})
		}
	}
}

func TestRebuildPlanListsDeletedNamesStillInUse(t *testing.T) {
	limit, level := tagXML("MAX_COUNT", "9"), tagXML("Level", "1")
	unused := tagXML("Unused", "1")
	repo := newProjectRepo(t,
		map[string]string{"Tags/MAX_COUNT.xml": limit, "Tags/Level.xml": level, "Tags/Unused.xml": unused},
		map[string]string{"Tags/Level.xml": level},
		map[string]string{"Tags/MAX_COUNT.xml": limit, "Tags/Level.xml": level, "Tags/Unused.xml": unused,
			"Programs/Main/Fill.xml": `<Routine Name="Fill">GEQ(Level,Max_Count) MAX_COUNT_2 UnusedTag</Routine>`})
	prepared, tree, _ := prepareProjects(t, repo)
	runner, names := NewGitService().runner.forMergeRead(), [2]string{"main", "feature"}
	plan := prepared.plan(runner, repo, tree, names)
	if !plan.Success || len(plan.Projects) != 1 || plan.Projects[0].Blocked != "" || len(plan.Projects[0].Unchecked) != 0 {
		t.Fatalf("an intended deletion blocked the rebuild: %+v", plan)
	}
	mentions := plan.Projects[0].Mentions
	if len(mentions) != 1 || mentions[0].Name != "MAX_COUNT" || !slices.Equal(mentions[0].Files, []string{"Programs/Main/Fill.xml"}) {
		t.Fatalf("unexpected mentions: %+v", mentions)
	}
	// An unfinished search is only a missing warning. Name it, and go on.
	for _, unreadable := range []string{tree + ":" + rebuildContent + "Programs/Main/Fill.xml", prepared.Bases[0] + ":" + rebuildContent + "Tags/MAX_COUNT.xml"} {
		object := revParse(t, repo, unreadable)
		name := filepath.Join(repo, ".git", "objects", object[:2], object[2:])
		if err := os.Rename(name, name+".away"); err != nil {
			t.Fatal(err)
		}
		plan := prepared.plan(runner, repo, tree, names)
		if !plan.Success || len(plan.Projects) != 1 || !slices.Equal(plan.Projects[0].Unchecked, []string{uncheckedDeletedNames}) {
			t.Fatalf("an unfinished search was not named: %+v", plan)
		}
		if err := os.Rename(name+".away", name); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRebuildPlanNamesAnUnexplainedMissingFile(t *testing.T) {
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	repo := newProjectRepo(t,
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level},
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level},
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level, "Tags/New.xml": tagXML("New", "1")})
	prepared, tree, _ := prepareProjects(t, repo)
	runner := NewCommandRunner().forMergeRead()
	for name, want := range map[string]string{
		"Tags/Level.xml": "Tags/Level.xml", "Tags/New.xml": "Tags/New.xml",
		"RSLogix5000Content.xml": acdpair.RootPath,
	} {
		incomplete, failure := writeReviewedTree(runner, repo, tree, map[string]localMergeEntry{rebuildContent + name: {}})
		if failure != "" {
			t.Fatal(failure)
		}
		projects, err := prepared.rebuilds(runner, repo, incomplete, [2]string{"main", "feature"})
		if err != nil || len(projects) != 1 || !strings.HasPrefix(projects[0].Blocked, want+" is missing") {
			t.Fatalf("missing %s was not named: %+v %v", name, projects, err)
		}
	}
}

func TestRebuildPlanSupportsAnACDOutsideGit(t *testing.T) {
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	repo := newFeatureBranchRepo(t)
	writeActionFile(t, repo, ".gitignore", []byte("*.ACD\n"))
	saveProject(t, repo, "base ACD", map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level})
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	saveProject(t, repo, "feature ACD", map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": tagXML("Level", "2")})
	runGitCmd(t, repo, "switch", "main")
	saveProject(t, repo, "main ACD", map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level})
	runGitCmd(t, repo, "switch", "feature")
	_, _, projects := prepareProjects(t, repo)
	if len(projects) != 1 || projects[0].Project != rebuildACD || projects[0].InGit || projects[0].Blocked != "" {
		t.Fatalf("unexpected rebuild plan: %+v", projects)
	}
}

func TestRebuildPlanLeavesADeletedACDToTheEngineer(t *testing.T) {
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	repo := newProjectRepo(t,
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level},
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level}, nil)
	runGitCmd(t, repo, "rm", "-r", rebuildACD, "Line.preview")
	runGitCmd(t, repo, "commit", "-m", "delete project")
	prepared, err := prepareTree(NewCommandRunner(), repo, revParse(t, repo, "main"), revParse(t, repo, "feature"), "")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{rebuildACD, "Line.preview/manifest.json"} {
		if _, found := prepared.Conflicts[name]; !found {
			t.Fatalf("%s was settled without a choice", name)
		}
	}
}

// Two branches can rebuild the ACD without a logic change, and only one of them
// changes the preview record in a way that conflicts.
func TestMergeTakesTheACDAndItsRecordFromOneBranch(t *testing.T) {
	speed := map[string]string{"Tags/Speed.xml": tagXML("Speed", "1")}
	repo := newProjectRepo(t, speed, nil, nil)
	record := filepath.Join(repo, "Line.preview", "manifest.json")
	saveProject(t, repo, "feature ACD", speed)
	runGitCmd(t, repo, "switch", "main")
	// The same ACD, recorded by another helper version.
	writeProject(t, repo, "base ACD", speed)
	data, err := os.ReadFile(record)
	if err != nil {
		t.Fatal(err)
	}
	var manifest acdpair.Manifest
	if err := acdpair.Decode(data, &manifest); err != nil {
		t.Fatal(err)
	}
	manifest.Generator.HelperVersion = "later"
	writeBrowseManifest(t, filepath.Dir(record), manifest)
	runGitCmd(t, repo, "commit", "-am", "generate the preview again")
	runGitCmd(t, repo, "switch", "feature")
	prepared, tree, projects := prepareProjects(t, repo)
	if len(projects) != 0 || len(prepared.Files) != 0 {
		t.Fatalf("unexpected review: %+v %+v", projects, prepared.Files)
	}
	snapshot, err := readACDTree(t.Context(), NewCommandRunner(), repo, tree)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := acdpair.ValidateGroup(snapshot, rebuildACD); err != nil {
		t.Fatal(err)
	}
}

// main was merged without a new ACD, so only its project files are newer.
func TestMergeIntoAnOutOfDateProjectKeepsItsACD(t *testing.T) {
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	repo := newProjectRepo(t,
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level}, nil,
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": tagXML("Level", "2")})
	runGitCmd(t, repo, "switch", "main")
	commitFileAt(t, repo, rebuildContent+"Tags/Speed.xml", tagXML("Speed", "2"), "merge without a new ACD")
	runGitCmd(t, repo, "switch", "feature")
	_, tree, projects := prepareProjects(t, repo)
	if len(projects) != 1 || !strings.HasSuffix(projects[0].Blocked, "Merge without a new ACD, then select Rebuild ACD on main.") {
		t.Fatalf("the engineer was told to replace the newer project files: %+v", projects)
	}
	for _, name := range []string{rebuildACD, "Line.preview/manifest.json"} {
		if revParse(t, repo, tree+":"+name) != revParse(t, repo, "main:"+name) {
			t.Fatalf("%s was not kept from the target branch", name)
		}
	}
}

// One branch changed only the project files and the other only the ACD. Git
// merges both without a conflict, but that ACD contains neither change set.
func TestMergeNeverPairsFilesWithTheOtherACD(t *testing.T) {
	speed := map[string]string{"Tags/Speed.xml": tagXML("Speed", "1")}
	for files, acd := range map[string]string{"main": "feature", "feature": "main"} {
		t.Run("files from "+files, func(t *testing.T) {
			repo := newProjectRepo(t, speed, nil, nil)
			runGitCmd(t, repo, "switch", files)
			commitFileAt(t, repo, rebuildContent+"Tags/Speed.xml", tagXML("Speed", "2"), "merge without a new ACD")
			runGitCmd(t, repo, "switch", acd)
			commitFileAt(t, repo, rebuildACD, "later save", "save the ACD only")
			runGitCmd(t, repo, "switch", "feature")
			_, tree, projects := prepareProjects(t, repo)
			// A rebuild would lose what only the newer ACD contains.
			if len(projects) != 1 || !strings.Contains(projects[0].Blocked, "Select Generate preview on "+acd) {
				t.Fatalf("the merge does not name the newer ACD: %+v", projects)
			}
			for _, name := range []string{rebuildACD, "Line.preview/manifest.json"} {
				if revParse(t, repo, tree+":"+name) != revParse(t, repo, "main:"+name) {
					t.Fatalf("%s was not kept from the target branch", name)
				}
			}
		})
	}
}

// The ACD check lists every file of both branches, and that list is limited.
func TestMergeWorksWhenTheACDCheckCannotReadABranch(t *testing.T) {
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	repo := newProjectRepo(t,
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level},
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level}, nil)
	commitFileAt(t, repo, "notes.txt", "notes", "unrelated save")
	runner, name := NewCommandRunner(), strings.Repeat("n", 240)
	folder := func(listing string) string {
		return strings.TrimSpace(runner.RunGitWithStdin(repo, listing, "mktree").Stdout)
	}
	var listing strings.Builder
	blob := revParse(t, repo, "HEAD:notes.txt")
	for i := range maxComparisonMetadataBytes / (4 * len(name)) {
		fmt.Fprintf(&listing, "100644 blob %s\t%06d%s\n", blob, i, name)
	}
	many := folder(listing.String())
	for range 3 {
		many = folder("040000 tree " + many + "\t" + name + "\n")
	}
	tree := folder(runGitOutput(t, repo, "ls-tree", "main") + "040000 tree " + many + "\tmany\n")
	runGitCmd(t, repo, "update-ref", "refs/heads/main", strings.TrimSpace(
		runGitOutput(t, repo, "commit-tree", tree, "-p", "main", "-m", "add many files")))
	service := newTestIntegrationService(t)
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" {
		t.Fatalf("the merge is not available: %+v", review.Status)
	}
	prepared, err := prepareTree(runner, repo, revParse(t, repo, "main"), revParse(t, repo, "feature"), "")
	if err != nil {
		t.Fatal(err)
	}
	if projects, err := prepared.rebuilds(runner.forMergeRead(), repo, prepared.Tree, [2]string{"main", "feature"}); err == nil {
		t.Fatalf("an unreadable branch was reported as checked: %+v", projects)
	}
	if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.State != "applied" {
		t.Fatalf("the ACD check blocked the merge: %+v", result)
	}
	if got := runGitOutput(t, repo, "show", "main:notes.txt"); got != "notes" {
		t.Fatalf("notes = %q", got)
	}
}

// main saved its ACD and one project file without a new preview, so the ACD
// needs a decision and the record follows it.
func TestMergeRecordFollowsTheChosenACD(t *testing.T) {
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	repo := newProjectRepo(t,
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level}, nil,
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": tagXML("Level", "2")})
	runGitCmd(t, repo, "switch", "main")
	commitFileAt(t, repo, rebuildACD, "later save", "save the ACD only")
	commitFileAt(t, repo, rebuildContent+"Tags/Speed.xml", tagXML("Speed", "2"), "edit the preview")
	runGitCmd(t, repo, "switch", "feature")
	for side, branch := range map[string]string{"current": "main", "incoming": "feature"} {
		_, tree, _ := prepareProjects(t, repo, LocalMergeChoice{Path: rebuildACD, Side: side})
		for _, name := range []string{rebuildACD, "Line.preview/manifest.json"} {
			if revParse(t, repo, tree+":"+name) != revParse(t, repo, branch+":"+name) {
				t.Fatalf("%s does not come from %s", name, branch)
			}
		}
	}
}

func TestRestoreAlsoRestoresTheACD(t *testing.T) {
	files := func(speed, level string) map[string]string {
		return map[string]string{"Tags/Speed.xml": tagXML("Speed", speed), "Tags/Level.xml": tagXML("Level", level)}
	}
	repo := newProjectRepo(t, files("1", "1"), nil, files("1", "2"))
	undo := revParse(t, repo, "HEAD")
	commitFileAt(t, repo, rebuildContent+"Tags/Speed.xml", tagXML("Speed", "2"), "merge without a new ACD")
	runner := NewCommandRunner().forMergeRead()
	prepared, err := prepareTree(runner, repo, revParse(t, repo, "HEAD"), revParse(t, repo, "main"), undo)
	if err != nil {
		t.Fatal(err)
	}
	tree, failure := prepared.resolveTree(runner, repo, nil, nil)
	if failure != "" {
		t.Fatal(failure)
	}
	if got := runGitOutput(t, repo, "show", tree+":"+rebuildACD); got != "base ACD" {
		t.Fatalf("ACD = %q", got)
	}
}
