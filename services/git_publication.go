package services

import (
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// Git applies URL rewrites once. Use a fresh, exact match so a configuration
// change between confirmation and launch cannot rewrite the checked address.
// Keep the remote name for hooks and LFS, and the address out of command logs.
func (target syncTarget) transportEnv(env []string) []string {
	alias := "iofabrik-sync:" + rand.Text()
	prefix := "remote." + target.remote + "."
	count, _ := strconv.Atoi(os.Getenv("GIT_CONFIG_COUNT"))
	for _, entry := range [][2]string{
		{"url." + target.address + ".insteadOf", alias},
		{prefix + "url", ""}, {prefix + "url", alias},
		{prefix + "pushurl", ""}, {prefix + "pushurl", alias},
	} {
		suffix := strconv.Itoa(count)
		env = setEnvCaseInsensitive(env, "GIT_CONFIG_KEY_"+suffix, entry[0])
		env = setEnvCaseInsensitive(env, "GIT_CONFIG_VALUE_"+suffix, entry[1])
		count++
	}
	return setEnvCaseInsensitive(env, "GIT_CONFIG_COUNT", strconv.Itoa(count))
}

// Sync supports one same-name branch on one connection. An untracked
// branch may be published only when the project has one clear destination.
func resolveSyncTarget(git *CommandRunner, repo string) (syncTarget, error) {
	return resolvePublicationTarget(git, repo, false)
}

func resolvePublicationTarget(git *CommandRunner, repo string, reconnect bool) (syncTarget, error) {
	var target syncTarget
	invalid := fmt.Errorf("Sync needs one connection and the same branch name here and on the server. Check Repository Settings.")
	run := func(args ...string) CommandResult { return git.RunGit(repo, args...) }
	head := run("symbolic-ref", "--quiet", "--no-recurse", "HEAD")
	target.sourceRef = strings.TrimSuffix(head.Stdout, "\n")
	branch, ok := strings.CutPrefix(target.sourceRef, "refs/heads/")
	if !head.Success || !ok || branch == "" || run("symbolic-ref", "--quiet", "--no-recurse", target.sourceRef).ExitCode != 1 {
		return target, fmt.Errorf("Switch to a branch before syncing.")
	}
	tip := run("show-ref", "--hash", "--verify", target.sourceRef)
	target.sourceOID = strings.TrimSpace(tip.Stdout)
	target.worktreeID = reviewWorktreeID(git, repo)
	if !tip.Success || target.sourceOID == "" || target.worktreeID == "" {
		return target, fmt.Errorf("Save your work on this branch before syncing.")
	}
	key := "branch." + branch + "."
	remote := run("config", "--get-all", key+"remote")
	merge := run("config", "--get-all", key+"merge")
	remotes := run("remote")
	if !remotes.Success || remotes.Stdout == "" {
		return target, fmt.Errorf("Connect this project to a remote in Repository Settings before syncing.")
	}
	names := strings.Split(strings.TrimSuffix(remotes.Stdout, "\n"), "\n")
	switch {
	case remote.ExitCode == 1 && merge.ExitCode == 1:
		if len(names) != 1 {
			return target, fmt.Errorf("This branch has no sharing destination. Connect it to one remote before syncing.")
		}
		target.remote, target.first = names[0], true
	case reconnect && remote.Success && merge.ExitCode == 1:
		// First publication can stop between the two local config writes.
		target.remote, target.first = strings.TrimSuffix(remote.Stdout, "\n"), true
	case remote.Success && merge.Success && strings.TrimSuffix(merge.Stdout, "\n") == target.sourceRef:
		target.remote = strings.TrimSuffix(remote.Stdout, "\n")
	default:
		return target, invalid
	}
	if !slices.Contains(names, target.remote) || target.remote == "." || strings.HasPrefix(target.remote, "-") {
		return target, invalid
	}
	prefix := "remote." + target.remote + "."
	for _, setting := range []string{key + "pushRemote", "remote.pushDefault"} {
		value := run("config", "--get-all", setting)
		if value.ExitCode != 1 && (!value.Success || strings.TrimSuffix(value.Stdout, "\n") != target.remote) {
			return target, invalid
		}
	}
	mode := run("config", "--get-all", "push.default")
	mirror := run("config", "--bool", "--get-all", prefix+"mirror")
	if run("config", "--get-all", prefix+"push").ExitCode != 1 ||
		mode.ExitCode != 1 && (!mode.Success || !slices.Contains([]string{"simple", "current", "upstream", "tracking"}, strings.TrimSuffix(mode.Stdout, "\n"))) ||
		mirror.ExitCode != 1 && (!mirror.Success || strings.TrimSuffix(mirror.Stdout, "\n") != "false") {
		return target, invalid
	}
	fetch := run("remote", "get-url", "--all", target.remote)
	push := run("remote", "get-url", "--push", "--all", target.remote)
	address := strings.TrimSuffix(fetch.Stdout, "\n")
	if !fetch.Success || !push.Success || fetch.Stdout != push.Stdout || !supportedSyncAddress(address) {
		return target, fmt.Errorf("Sync needs one server address or an absolute folder path for both receiving and sharing. Check Repository Settings.")
	}
	target.address = address
	target.endpoint = fmt.Sprintf("%x", sha256.Sum256([]byte(address)))

	// Verify that this Git replaces the URL list instead of appending to it.
	// An older Git must never fan out a push to two destinations.
	bound := git.forSyncTarget(target)
	for _, args := range [][]string{{"remote", "get-url", "--all", target.remote}, {"remote", "get-url", "--push", "--all", target.remote}} {
		if got := bound.RunGit(repo, args...); !got.Success || got.Stdout != fetch.Stdout {
			return target, fmt.Errorf("Git could not verify a single address for Sync. Check the connection and your Git version.")
		}
	}

	// A push can update tracking refs independently of our explicit fetch.
	// Accept only normal Git clone mappings, including single-branch clones.
	tracking := "refs/remotes/" + target.remote + "/" + branch
	specs := run("config", "--null", "--get-all", prefix+"fetch")
	if !specs.Success || run("symbolic-ref", "--quiet", "--no-recurse", tracking).ExitCode != 1 {
		return target, invalid
	}
	for _, spec := range strings.Split(strings.TrimSuffix(specs.Stdout, "\x00"), "\x00") {
		src, dest, ok := strings.Cut(strings.TrimPrefix(spec, "+"), ":")
		name, valid := strings.CutPrefix(src, "refs/heads/")
		if !ok || !valid || name == "" || dest != "refs/remotes/"+target.remote+"/"+name || (name != "*" && strings.Contains(name, "*")) {
			return target, invalid
		}
	}
	if !target.first {
		target.remoteTrackingRef = tracking
	}
	return target, nil
}

func supportedSyncAddress(address string) bool {
	if address == "" || strings.ContainsAny(address, "\r\n") {
		return false
	}
	if filepath.IsAbs(address) {
		return true
	}
	if strings.Contains(address, "://") {
		u, err := url.Parse(address)
		if err != nil {
			return false
		}
		switch u.Scheme {
		case "file":
			return strings.HasPrefix(u.Path, "/")
		case "https", "http", "ssh", "git":
			return u.Host != ""
		}
		return false
	}
	// Git also accepts scp-style host:path addresses, including git@host:path.
	host, path, found := strings.Cut(address, ":")
	return found && len(host) > 1 && !strings.ContainsAny(host, "/\\ ") && host != "file" && path != "" && !strings.HasPrefix(path, ":")
}
