package services

import (
	"fmt"
	"strconv"
	"strings"
)

const (
	conflictStageBase    = 1
	conflictStageOurs    = 2
	conflictStageTheirs  = 3
	unmergedRecordFields = 3

	// mergeTreeConflictExitCode is what `git merge-tree --write-tree` returns
	// when the simulated merge has conflicts.
	mergeTreeConflictExitCode = 1
)

type unmergedStage struct {
	stage int
	mode  string
	oid   string
}

type unmergedPath struct {
	path   string
	stages map[int]unmergedStage
}

// mergeTreeConflictRecords extracts the conflicted-file records from NUL
// separated `git merge-tree --write-tree -z` output. The first record is the
// resulting tree OID and an empty record ends the conflicted-file section,
// after which git prints informational messages.
func mergeTreeConflictRecords(output string) []string {
	records := strings.Split(output, "\x00")
	if len(records) <= 1 {
		return nil
	}

	records = records[1:]
	for i, record := range records {
		if record == "" {
			return records[:i]
		}
	}
	return records
}

// parseUnmergedEntries turns `git ls-files -u -z` records into per-path stage
// sets, preserving nothing about git's ordering.
func parseUnmergedEntries(records []string) ([]unmergedPath, error) {
	byPath := make(map[string]*unmergedPath)
	order := []string{}

	for _, record := range records {
		if record == "" {
			continue
		}

		header, path, found := strings.Cut(record, "\t")
		if !found || path == "" {
			return nil, fmt.Errorf("git returned an invalid unmerged entry")
		}

		fields := strings.Fields(header)
		if len(fields) != unmergedRecordFields {
			return nil, fmt.Errorf("git returned an invalid unmerged entry")
		}

		stage, parseErr := strconv.Atoi(fields[2])
		if parseErr != nil || stage < conflictStageBase || stage > conflictStageTheirs {
			return nil, fmt.Errorf("git returned an invalid unmerged stage number")
		}

		entry, exists := byPath[path]
		if !exists {
			entry = &unmergedPath{path: path, stages: make(map[int]unmergedStage, 3)}
			byPath[path] = entry
			order = append(order, path)
		}
		entry.stages[stage] = unmergedStage{stage: stage, mode: fields[0], oid: fields[1]}
	}

	paths := make([]unmergedPath, 0, len(order))
	for _, path := range order {
		paths = append(paths, *byPath[path])
	}
	return paths, nil
}
