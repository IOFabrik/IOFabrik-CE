package services

import (
	"slices"
	"testing"
)

func TestTrackPattern_TracksAllPresets(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()
	if !svc.IsLFSInstalled() {
		t.Skip("Git LFS is not installed")
	}
	var want, got []string
	for _, preset := range svc.GetPresetPatterns() {
		want = append(want, preset.Pattern)
	}
	if result := svc.TrackPattern(repoPath, want...); !result.Success {
		t.Fatal(result.Error)
	}
	tracked, err := svc.GetTrackedPatterns(repoPath)
	if err != nil {
		t.Fatal(err)
	}
	for _, pattern := range tracked {
		got = append(got, pattern.Pattern)
	}
	slices.Sort(want)
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Errorf("tracked %q, want %q", got, want)
	}
}
