package services

import (
	"bytes"
	"cmp"
	"context"
	"fmt"
	"runtime"
	"strconv"
	"strings"

	"iofabrik/internal/gitread"
)

// checkoutConversion is what Git does to a saved file when it writes the file
// to the project folder. A comparison shows saved contents in that form.
type checkoutConversion struct {
	lineEndings lineEndingRule
	lfsObjects  string
	answers     string // Git's own words, to see a change while a comparison loads.
}

type lineEndingRule int

const (
	keepLineEndings lineEndingRule = iota
	writeCRLF
	writeCRLFInText // Only when the contents look like text with LF alone.
)

// comparisonConversion asks Git for the configuration and for the attributes of
// one file. It fails when only Git can do the conversion.
func (g *GitService) comparisonConversion(ctx context.Context, repo, name string) (conversion checkoutConversion, values map[string]string, err error) {
	var config, attributes string
	unknown := func(err error) (checkoutConversion, map[string]string, error) { return checkoutConversion{}, nil, err }
	err = inParallel(func() (err error) {
		config, values, err = g.comparisonConfig(ctx, repo)
		return err
	}, func() error {
		result := g.comparisonGit(ctx, repo, "check-attr", "-z", "text", "crlf", "eol", "ident", "filter", "working-tree-encoding", "--", name)
		attributes = result.Stdout
		if !result.Success {
			return fmt.Errorf("comparison attributes are unavailable")
		}
		return nil
	})
	if err != nil {
		return unknown(err)
	}
	attribute := map[string]string{}
	for fields := strings.Split(attributes, "\x00"); len(fields) > 3; fields = fields[3:] {
		attribute[fields[1]] = fields[2]
	}
	switch filter := attribute["filter"]; filter {
	case "unspecified", "set", "unset":
	case "lfs":
		if comparisonCustomFilters(values)[filter] {
			return unknown(gitread.ErrAskGit)
		}
	default:
		return unknown(gitread.ErrAskGit)
	}
	if ident := attribute["ident"]; ident != "unspecified" && ident != "unset" || attribute["working-tree-encoding"] != "unspecified" {
		return unknown(gitread.ErrAskGit)
	}
	conversion.answers = config + "\x00" + attributes
	if conversion.lineEndings, err = checkoutLineEndings(attribute, values, runtime.GOOS == "windows"); err != nil {
		return unknown(err)
	}
	paths, err := g.comparisonGitPaths(ctx, repo, values)
	if err != nil {
		return unknown(err)
	}
	conversion.lfsObjects, err = lfsObjectsPath(paths[1], values["lfs.storage"])
	return conversion, values, err
}

// checkoutLineEndings follows convert_attrs and output_eol in Git's convert.c.
func checkoutLineEndings(attribute, config map[string]string, nativeCRLF bool) (lineEndingRule, error) {
	inputOnly := strings.EqualFold(config["core.autocrlf"], "input")
	autoCRLF := false
	if !inputOnly {
		var err error
		if autoCRLF, err = gitBoolean(config["core.autocrlf"]); err != nil {
			return 0, err
		}
	}
	projectCRLF := nativeCRLF
	switch strings.ToLower(config["core.eol"]) {
	case "crlf":
		projectCRLF = true
	case "lf":
		projectCRLF = false
	}
	projectCRLF = autoCRLF || projectCRLF && !inputOnly

	kind := func(value string) string {
		switch value {
		case "set", "unset", "auto", "input":
			return value
		}
		return ""
	}
	text, eol := cmp.Or(kind(attribute["text"]), kind(attribute["crlf"])), attribute["eol"]
	switch {
	case text == "unset", text != "auto" && eol == "lf":
		return keepLineEndings, nil
	case eol == "crlf" && text != "auto":
		return writeCRLF, nil
	case text == "input":
		return keepLineEndings, nil
	case text == "set" && projectCRLF:
		return writeCRLF, nil
	case text == "auto" && (eol == "crlf" || eol != "lf" && projectCRLF), text == "" && autoCRLF:
		return writeCRLFInText, nil
	}
	return keepLineEndings, nil
}

func gitBoolean(value string) (bool, error) {
	switch strings.ToLower(value) {
	case "true", "yes", "on":
		return true, nil
	case "", "false", "no", "off":
		return false, nil
	}
	number, err := strconv.Atoi(value)
	return number != 0, err
}

// apply follows crlf_to_worktree in Git's convert.c.
func (c checkoutConversion) apply(data []byte) []byte {
	if c.lineEndings == keepLineEndings {
		return data
	}
	pairs := bytes.Count(data, []byte("\r\n"))
	alone := bytes.Count(data, []byte("\n")) - pairs
	if alone == 0 || c.lineEndings == writeCRLFInText && (bytes.IndexByte(data, '\r') >= 0 || looksBinaryToGit(data)) {
		return data
	}
	result := make([]byte, 0, len(data)+alone)
	for i, b := range data {
		if b == '\n' && (i == 0 || data[i-1] != '\r') {
			result = append(result, '\r')
		}
		result = append(result, b)
	}
	return result
}

// looksBinaryToGit follows gather_stats and convert_is_binary for data without CR.
func looksBinaryToGit(data []byte) bool {
	printable, other := 0, 0
	for _, b := range data {
		switch {
		case b == 0:
			return true
		case b == '\n':
		case b == '\b', b == '\t', b == '\f', b == 0x1b, b >= ' ' && b != 0x7f:
			printable++
		default:
			other++
		}
	}
	if len(data) > 0 && data[len(data)-1] == 0x1a {
		other-- // An old end-of-file mark.
	}
	return printable>>7 < other
}
