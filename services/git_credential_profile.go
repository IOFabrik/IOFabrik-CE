package services

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const gitHubCredentialCommand = "--github-credential"

// gitCredentialProfile selects an operation-local helper. Git retrieves the
// credential from the app on demand, so the token stays out of argv and env.
type gitCredentialProfile struct {
	executable string
	usable     bool
}

func (r *CommandRunner) forGitOperation(enabled ...bool) *CommandRunner {
	if r.credentials != nil {
		return r
	}
	p := gitCredentialProfile{}
	if len(enabled) == 0 || enabled[0] {
		if _, err := defaultGitHubAppSession.loadToken(); err == nil {
			p.executable, err = os.Executable()
			p.usable = err == nil
		}
	}
	operation := *r
	operation.credentials = &p
	return &operation
}

func (p gitCredentialProfile) gitArgs(args []string) []string {
	if !p.usable {
		return args
	}
	// Insert after the caller's global options. Git evaluates credential helper
	// resets in order, even when a config file contains path-specific helpers.
	verb := 0
	for verb < len(args) && strings.HasPrefix(args[verb], "-") {
		switch args[verb] {
		case "-c", "-C", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix":
			verb++
		}
		verb++
	}
	if verb >= len(args) {
		return args
	}
	path := "'" + strings.ReplaceAll(filepath.ToSlash(p.executable), "'", "'\"'\"'") + "'"
	prepared := append([]string{}, args[:verb]...)
	prepared = append(prepared, "-c", "credential.https://github.com.helper=",
		"-c", "credential.https://github.com.helper=!"+path+" "+gitHubCredentialCommand)
	return append(prepared, args[verb:]...)
}

// RunGitHubCredentialCommand handles Git's helper protocol before desktop
// initialization. Only GitHub's HTTPS endpoint may receive an access token.
func RunGitHubCredentialCommand(args []string, stdin io.Reader, stdout io.Writer) (bool, int) {
	if len(args) == 0 || args[0] != gitHubCredentialCommand {
		return false, 0
	}
	if len(args) != 2 {
		return true, 1
	}
	switch args[1] {
	case "store", "erase":
		_, _ = io.Copy(io.Discard, io.LimitReader(stdin, 64*1024))
		return true, 0
	case "get":
	default:
		return true, 1
	}
	if !gitHubCredentialRequest(stdin) {
		return true, 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), githubRequestTimeout)
	defer cancel()
	token, err := defaultGitHubAppSession.accessToken(ctx)
	if err != nil {
		return true, 0
	}
	if _, err := fmt.Fprintf(stdout, "username=x-access-token\npassword=%s\n\n", token); err != nil {
		return true, 1
	}
	return true, 0
}

func gitHubCredentialRequest(stdin io.Reader) bool {
	limited := &io.LimitedReader{R: stdin, N: 64 * 1024}
	scanner := bufio.NewScanner(limited)
	var protocol, host string
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			break
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			return false
		}
		switch key {
		case "protocol":
			if protocol != "" || value == "" {
				return false
			}
			protocol = value
		case "host":
			if host != "" || value == "" {
				return false
			}
			host = value
		}
	}
	// Git can end a helper request by closing the pipe after the last field.
	return scanner.Err() == nil && limited.N > 0 && protocol == "https" &&
		(strings.EqualFold(host, githubHost) || strings.EqualFold(host, githubHost+":443"))
}
