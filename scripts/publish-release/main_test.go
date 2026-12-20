package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/google/go-github/v93/github"
)

func TestPublishValidatesTagAndKeepsIncompleteReleaseInDraft(t *testing.T) {
	const prefix = "/repos/IOFabrik/IOFabrik-CE/"
	const tag = "v1.2.3"
	const draftURL = "https://github.com/IOFabrik/IOFabrik-CE/releases/tag/" + tag
	for _, test := range []struct {
		name      string
		wantError string
		wantCalls []string
	}{
		{"missing tag", "verify GitHub tag", []string{"tag"}},
		{"redirected tag", "verify GitHub tag", []string{"tag"}},
		{"existing draft", "a release already exists", []string{"tag", "list releases", "list releases"}},
		{"failed upload", draftURL, []string{"tag", "list releases", "create draft", "upload first", "upload second"}},
		{"moved tag", "could not be verified before publication", []string{"tag", "list releases", "create draft", "upload first", "upload second", "upload checksums", "tag"}},
		{"unconfirmed publication", "did not confirm publication", []string{"tag", "list releases", "create draft", "upload first", "upload second", "upload checksums", "tag", "publish"}},
		{"complete", "", []string{"tag", "list releases", "create draft", "upload first", "upload second", "upload checksums", "tag", "publish"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			for _, name := range assetNames {
				if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0600); err != nil {
					t.Fatal(err)
				}
			}
			var calls []string
			var tagCalls int
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if got := r.Header.Get("Authorization"); got != "Bearer test-token" {
					t.Errorf("missing maintainer authorization")
				}
				w.Header().Set("Content-Type", "application/json")
				switch r.Method + " " + r.URL.Path {
				case "GET " + prefix + "git/ref/tags/" + tag:
					calls = append(calls, "tag")
					tagCalls++
					if test.name == "redirected tag" {
						http.Redirect(w, r, "/unexpected-redirect", http.StatusTemporaryRedirect)
						return
					}
					if test.name == "missing tag" {
						http.Error(w, "tag missing", http.StatusNotFound)
						return
					}
					sha := "tag-sha"
					if test.name == "moved tag" && tagCalls == 2 {
						sha = "other-sha"
					}
					fmt.Fprintf(w, `{"ref":"refs/tags/%s","object":{"sha":"%s"}}`, tag, sha)
				case "GET " + prefix + "releases":
					calls = append(calls, "list releases")
					if test.name == "existing draft" {
						if r.URL.Query().Get("page") == "2" {
							fmt.Fprintf(w, `[{"tag_name":"%s","html_url":"%s","draft":true}]`, tag, draftURL)
							return
						}
						w.Header().Set("Link", "<http://"+r.Host+prefix+"releases?page=2>; rel=\"next\"")
					}
					fmt.Fprint(w, `[]`)
				case "POST " + prefix + "releases":
					calls = append(calls, "create draft")
					var draft github.CreateReleaseRequest
					if err := json.NewDecoder(r.Body).Decode(&draft); err != nil {
						t.Errorf("decode draft: %v", err)
					}
					if draft.GetTagName() != tag || !draft.GetDraft() || draft.GetName() != "IOFabrik "+tag || draft.GetBody() != "Notes\n" {
						t.Errorf("unexpected draft: %v", draft)
					}
					fmt.Fprintf(w, `{"id":42,"tag_name":"%s","draft":true,"html_url":"%s"}`, tag, draftURL)
				case "POST " + prefix + "releases/42/assets":
					name := r.URL.Query().Get("name")
					switch name {
					case "iofabrik-windows-amd64.exe":
						calls = append(calls, "upload first")
					case "iofabrik-amd64-installer.exe":
						calls = append(calls, "upload second")
						if test.name == "failed upload" {
							http.Error(w, "upload interrupted", http.StatusBadGateway)
							return
						}
					case "SHA256SUMS":
						calls = append(calls, "upload checksums")
					default:
						t.Errorf("unexpected asset %q", name)
					}
					contents, err := io.ReadAll(r.Body)
					if err != nil || string(contents) != name {
						t.Errorf("asset %q bytes: %q, error %v", name, contents, err)
					}
					fmt.Fprintf(w, `{"name":%q,"size":%d,"state":"uploaded"}`, name, len(contents))
				case "PATCH " + prefix + "releases/42":
					calls = append(calls, "publish")
					var publication github.UpdateReleaseRequest
					if err := json.NewDecoder(r.Body).Decode(&publication); err != nil {
						t.Errorf("decode publication: %v", err)
					}
					if publication.Draft == nil || publication.GetDraft() {
						t.Errorf("publish never cleared draft: %v", publication)
					}
					if test.name == "unconfirmed publication" {
						fmt.Fprintf(w, `{"id":42,"tag_name":"%s","html_url":"%s"}`, tag, draftURL)
						return
					}
					fmt.Fprintf(w, `{"id":42,"tag_name":"%s","draft":false,"published_at":"2026-01-02T03:04:05Z","html_url":"%s"}`, tag, draftURL)
				default:
					t.Errorf("unexpected request %s %s", r.Method, r.URL)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			client, err := newReleaseClient("test-token")
			if err != nil {
				t.Fatal(err)
			}
			client, err = client.Clone(github.WithURLs(&server.URL, &server.URL))
			if err != nil {
				t.Fatal(err)
			}
			published, err := publish(context.Background(), client, tag, dir, "Notes\n")
			server.Close()
			if test.wantError == "" {
				if err != nil || published != draftURL {
					t.Fatalf("publish = %q, %v", published, err)
				}
			} else if err == nil || !strings.Contains(err.Error(), test.wantError) || published != "" {
				t.Fatalf("publish = %q, %v, want failure containing %q", published, err, test.wantError)
			}
			if !reflect.DeepEqual(calls, test.wantCalls) {
				t.Fatalf("calls = %v, want %v", calls, test.wantCalls)
			}
		})
	}
}
