package services

import (
	"fmt"
	"strings"
	"testing"
)

func unmergedRecord(mode string, oid string, stage int, path string) string {
	return fmt.Sprintf("%s %s %d\t%s\x00", mode, oid, stage, path)
}

func TestParseUnmergedEntriesGroupsStagesByPath(t *testing.T) {
	output := unmergedRecord("100644", "aaa", 1, "src/app.txt") +
		unmergedRecord("100644", "bbb", 2, "src/app.txt") +
		unmergedRecord("100644", "ccc", 3, "src/app.txt") +
		unmergedRecord("100644", "ddd", 3, "other.txt")

	paths, err := parseUnmergedEntries(strings.Split(output, "\x00"))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(paths) != 2 {
		t.Fatalf("expected 2 paths, got %d", len(paths))
	}
	if len(paths[0].stages) != 3 || paths[0].path != "src/app.txt" {
		t.Fatalf("unexpected first path: %+v", paths[0])
	}
	if paths[0].stages[conflictStageOurs].oid != "bbb" {
		t.Fatalf("unexpected ours oid: %+v", paths[0].stages)
	}
}

func TestParseUnmergedEntriesRejectsMalformedOutput(t *testing.T) {
	cases := map[string]string{
		"missing tab":   "100644 aaa 1 src/app.txt\x00",
		"short header":  "100644 aaa\tsrc/app.txt\x00",
		"bad stage":     "100644 aaa 9\tsrc/app.txt\x00",
		"empty path":    "100644 aaa 1\t\x00",
		"non-numeric":   "100644 aaa x\tsrc/app.txt\x00",
		"missing field": "100644\tsrc/app.txt\x00",
	}

	for name, output := range cases {
		if _, err := parseUnmergedEntries(strings.Split(output, "\x00")); err == nil {
			t.Fatalf("%s: expected an error", name)
		}
	}
}

func TestMergeTreeConflictRecords(t *testing.T) {
	oid := strings.Repeat("a", 40)

	cases := map[string]struct {
		output   string
		expected []string
	}{
		"clean merge": {output: oid + "\x00", expected: nil},
		"conflicts then informational messages": {
			output:   oid + "\x00100644 bbb 2\tsrc/app.txt\x00100644 ccc 3\tsrc/app.txt\x00\x00Auto-merging src/app.txt\x00",
			expected: []string{"100644 bbb 2\tsrc/app.txt", "100644 ccc 3\tsrc/app.txt"},
		},
		"conflicts with no trailer": {
			output:   oid + "\x00100644 bbb 2\tsrc/app.txt\x00",
			expected: []string{"100644 bbb 2\tsrc/app.txt"},
		},
		"empty output": {output: "", expected: nil},
	}

	for name, testCase := range cases {
		records := mergeTreeConflictRecords(testCase.output)
		if len(records) != len(testCase.expected) {
			t.Fatalf("%s: expected %v, got %v", name, testCase.expected, records)
		}
		for i := range records {
			if records[i] != testCase.expected[i] {
				t.Fatalf("%s: expected %v, got %v", name, testCase.expected, records)
			}
		}
	}
}
