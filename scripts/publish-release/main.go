// publish-release uploads the validated assets prepared by create-release.sh.
package main

import (
	"context"
	"flag"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/google/go-github/v93/github"
)

const releaseOwner = "IOFabrik"
const releaseRepo = "IOFabrik-CE"

var stableVersion = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)

var assetNames = []string{"iofabrik-windows-amd64.exe", "iofabrik-amd64-installer.exe", "SHA256SUMS"}

func main() {
	version := flag.String("version", "", "stable release version without v")
	directory := flag.String("directory", "", "validated release directory")
	notesFile := flag.String("notes-file", "", "release notes file")
	flag.Parse()

	if err := run(*version, *directory, *notesFile); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(version, directory, notesFile string) error {
	if !stableVersion.MatchString(version) || directory == "" || notesFile == "" {
		return fmt.Errorf("provide the stable version, validated release directory, and notes file")
	}
	token := strings.TrimSpace(os.Getenv("GITHUB_TOKEN"))
	if token == "" {
		return fmt.Errorf("set GITHUB_TOKEN to a maintainer token with Contents write access")
	}
	notes, err := os.ReadFile(notesFile)
	if err != nil {
		return fmt.Errorf("read release notes: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	client, err := newReleaseClient(token)
	if err != nil {
		return fmt.Errorf("configure GitHub release client: %w", err)
	}
	releaseURL, err := publish(ctx, client, "v"+version, directory, string(notes))
	if err != nil {
		return err
	}
	fmt.Printf("Published release %s: %s\n", version, releaseURL)
	return nil
}

func newReleaseClient(token string) (*github.Client, error) {
	client := &http.Client{
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	return github.NewClient(github.WithHTTPClient(client), github.WithAuthToken(token))
}

func publish(ctx context.Context, client *github.Client, tag, directory, notes string) (string, error) {
	type releaseAsset struct {
		name string
		file *os.File
		size int64
	}
	assets := make([]releaseAsset, 0, len(assetNames))
	for _, name := range assetNames {
		file, err := os.Open(filepath.Join(directory, name))
		if err != nil {
			return "", fmt.Errorf("open release asset %s: %w", name, err)
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil {
			return "", fmt.Errorf("inspect release asset %s: %w", name, err)
		}
		if !info.Mode().IsRegular() || info.Size() == 0 {
			return "", fmt.Errorf("release asset %s must be a nonempty file", name)
		}
		assets = append(assets, releaseAsset{name, file, info.Size()})
	}

	refName := "refs/tags/" + tag
	ref, _, err := client.Git.GetRef(ctx, releaseOwner, releaseRepo, refName)
	if err != nil {
		return "", fmt.Errorf("verify GitHub tag %s: %w", tag, err)
	}
	tagSHA := ref.GetObject().GetSHA()
	if ref.GetRef() != refName || tagSHA == "" {
		return "", fmt.Errorf("GitHub did not return the exact tag %s", tag)
	}

	page := &github.ListOptions{PerPage: 100}
	for {
		releases, response, err := client.Repositories.ListReleases(ctx, releaseOwner, releaseRepo, page)
		if err != nil {
			return "", fmt.Errorf("check existing GitHub releases: %w", err)
		}
		for _, release := range releases {
			if release.GetTagName() == tag {
				return "", fmt.Errorf("a release already exists for %s. Inspect %s before retrying", tag, release.GetHTMLURL())
			}
		}
		if response.NextPage == 0 {
			break
		}
		page.Page = response.NextPage
	}

	draft, _, err := client.Repositories.CreateRelease(ctx, releaseOwner, releaseRepo, github.CreateReleaseRequest{
		TagName: tag,
		Name:    github.Ptr("IOFabrik " + tag),
		Body:    github.Ptr(notes),
		Draft:   github.Ptr(true),
	})
	if err != nil {
		return "", fmt.Errorf("create draft for %s. Check GitHub Releases before retrying: %w", tag, err)
	}
	draftURL := draft.GetHTMLURL()
	if !draft.GetDraft() || draft.GetID() == 0 || draft.GetTagName() != tag {
		return "", fmt.Errorf("GitHub did not confirm the draft. Inspect %s before retrying", draftURL)
	}

	for _, asset := range assets {
		uploaded, _, err := client.Repositories.UploadReleaseAsset(ctx, releaseOwner, releaseRepo,
			draft.GetID(), &github.UploadOptions{Name: asset.name}, asset.file)
		if err != nil {
			return "", fmt.Errorf("upload %s. Inspect draft %s before retrying: %w", asset.name, draftURL, err)
		}
		if uploaded.GetName() != asset.name || uploaded.GetSize() != int(asset.size) || uploaded.GetState() != "uploaded" {
			return "", fmt.Errorf("GitHub did not confirm upload of %s. Inspect draft %s before retrying", asset.name, draftURL)
		}
	}

	ref, _, err = client.Git.GetRef(ctx, releaseOwner, releaseRepo, refName)
	if err != nil || ref.GetRef() != refName || ref.GetObject().GetSHA() != tagSHA {
		return "", fmt.Errorf("GitHub tag %s could not be verified before publication. Inspect draft %s", tag, draftURL)
	}

	release, _, err := client.Repositories.UpdateRelease(ctx, releaseOwner, releaseRepo, draft.GetID(), github.UpdateReleaseRequest{
		Draft: github.Ptr(false),
	})
	if err != nil {
		return "", fmt.Errorf("publish %s. Check release %s before retrying: %w", tag, draftURL, err)
	}
	// Draft defaults to false when omitted, so require evidence of publication.
	if release.GetID() != draft.GetID() || release.GetTagName() != tag || release.GetDraft() || release.GetPublishedAt().IsZero() {
		return "", fmt.Errorf("GitHub did not confirm publication of %s. Inspect %s", tag, draftURL)
	}
	return release.GetHTMLURL(), nil
}
