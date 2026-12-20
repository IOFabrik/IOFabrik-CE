package services

import (
	"context"
	"crypto/rand"
	"errors"
	"strings"
	"sync"
	"time"
)

const (
	maxInlineACDComparison    = 64 << 20 // JSON escaping can expand text sixfold in the WebView.
	maxACDComparisonTransfers = 2
	acdComparisonTransferIdle = 30 * time.Second
)

type acdComparisonTransfers struct {
	mu      sync.Mutex
	pending map[string]*acdComparisonTransfer
}

type acdComparisonTransfer struct {
	fields []int
	values []string
	timer  *time.Timer
}

// Keep this order in sync with the viewer. Only immutable strings leave the
// capture. Paths, states and the patch metadata stay in the initial response.
func (s *acdComparisonTransfers) prepare(capture *ACDComparisonCapture) bool {
	fields := make([]*string, 0, len(capture.OldRevision.Files)+len(capture.NewRevision.Files)+5*len(capture.FileDiffs))
	for _, revision := range []*ACDComparisonRevision{&capture.OldRevision, &capture.NewRevision} {
		for i := range revision.Files {
			fields = append(fields, &revision.Files[i].ContentBase64)
		}
	}
	for i := range capture.FileDiffs {
		diff := &capture.FileDiffs[i]
		fields = append(fields, &diff.OldContentBase64, &diff.NewContentBase64,
			&diff.OldRevision.Content, &diff.NewRevision.Content, &diff.FileDiff.RawDiff)
	}
	var total int64
	for _, field := range fields {
		total += int64(len(*field))
	}
	if total <= maxInlineACDComparison {
		return true
	}
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.pending) >= maxACDComparisonTransfers {
		return false
	}
	transfer := &acdComparisonTransfer{}
	for i, field := range fields {
		if len(*field) >= 1024 {
			transfer.fields = append(transfer.fields, i)
			transfer.values = append(transfer.values, *field)
			*field = ""
		}
	}
	if len(transfer.fields) == 0 {
		return false
	}
	capture.TransferID, capture.TransferFields = rand.Text(), transfer.fields
	s.pending[capture.TransferID] = transfer
	s.armExpiry(capture.TransferID, transfer)
	return true
}

func (s *acdComparisonTransfers) armExpiry(id string, transfer *acdComparisonTransfer) {
	remaining := len(transfer.fields)
	transfer.timer = time.AfterFunc(acdComparisonTransferIdle, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		// A timer already in flight must not expire a later read.
		if s.pending[id] == transfer && len(transfer.fields) == remaining {
			delete(s.pending, id)
		}
	})
}

// ReadACDComparisonField consumes one field in order. Pass -1 to abandon a transfer.
func (g *GitService) ReadACDComparisonField(ctx context.Context, id string, field int) (string, error) {
	value, err := g.comparisonTransfers.take(ctx, id, field)
	// Response.text() strips a leading UTF-8 BOM. Escape it and the marker
	// itself without copying the much larger base64 fields.
	if strings.HasPrefix(value, "\uFEFF") || strings.HasPrefix(value, "!") {
		value = "!" + value
	}
	return value, err
}

func (s *acdComparisonTransfers) take(ctx context.Context, id string, field int) (string, error) {
	if s == nil {
		return "", errors.New("comparison transfer unavailable")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	transfer := s.pending[id]
	if transfer != nil {
		transfer.timer.Stop()
		delete(s.pending, id)
	}
	if field == -1 {
		return "", nil
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if transfer == nil || field != transfer.fields[0] {
		return "", errors.New("comparison transfer unavailable")
	}
	value := transfer.values[0]
	transfer.values[0] = ""
	transfer.fields, transfer.values = transfer.fields[1:], transfer.values[1:]
	if len(transfer.fields) != 0 {
		s.pending[id] = transfer
		s.armExpiry(id, transfer)
	}
	return value, nil
}
