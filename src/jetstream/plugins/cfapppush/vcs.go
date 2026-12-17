package cfapppush

// Based on https://github.com/golang/go/blob/master/src/cmd/go/internal/get/vcs.go

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// Separators before substituted user-controlled values force git to treat
// them as positional arguments, not options — closing the CVE-2017-1000117
// class (argv option-smuggling). The correct separator differs by argument
// kind:
//   - clone's {repo}/{dir} are PATHS, so "--" applies.
//   - reset --hard's {commit} is a REVISION, not a path; "--" makes git read
//     it as a pathspec and "--hard" rejects paths ("Cannot do hard reset with
//     paths", exit 128). "--end-of-options" (git 2.24+) stops option parsing
//     while still treating the value as a revision.
//
// See FWT-922.
var vcsGit = &vcsCmd{
	name:             "Git",
	cmd:              "git",
	accessToken:      "",
	createCmd:        []string{"clone -c http.sslVerify={sslVerify} -c http.curloptResolve={resolve} -c http.followRedirects=false -b {branch} -- {repo} {dir} "},
	resetToCommitCmd: []string{"reset --hard --end-of-options {commit}"},
	checkoutCmd:      []string{"checkout refs/remotes/origin/{branch}"},
	headCmd:          []string{"rev-parse HEAD"},
}

type vcsOptions func(*vcsCmd)

// GetVCS returns a vcsCmd configured with the supplied options. Currently only git is supported.
// Options are applied to a copy of the package-level vcsGit prototype so concurrent callers
// don't race on a shared mutable access token.
func GetVCS(opts ...vcsOptions) *vcsCmd {
	c := *vcsGit
	for _, opt := range opts {
		opt(&c)
	}
	return &c
}

func withAccessToken(accessToken string) vcsOptions {
	return func(vc *vcsCmd) {
		vc.accessToken = accessToken
	}
}

// withAllowedProtocols limits the transports git itself may use, including
// for submodules and redirects, to the given URL schemes.
func withAllowedProtocols(schemes []string) vcsOptions {
	return func(vc *vcsCmd) {
		vc.allowedProtocols = strings.Join(schemes, ":")
	}
}

// withTimeout sets how long each git command may run.
func withTimeout(d time.Duration) vcsOptions {
	return func(vc *vcsCmd) {
		vc.timeout = d
	}
}

type vcsCmd struct {
	allowedProtocols string        // GIT_ALLOW_PROTOCOL value; empty leaves git's default
	timeout          time.Duration // per command; zero uses defaultGitTimeout
	name             string
	cmd              string // name of binary to invoke command
	accessToken      string // optional; when set, embedded as x-access-token basic auth in the clone URL

	createCmd        []string // commands to download a fresh copy of a repository
	checkoutCmd      []string // commands to checkout a branch
	headCmd          []string // get current head commit
	resetToCommitCmd []string // reset branch to commit
}

// Create clones repo into dir. resolve is a curl "HOST:PORT:ADDRESS" entry
// that makes git connect to the addresses already checked, or "" for none.
// Git is told not to follow redirects: the caller has followed them first
// (followCloneRedirects) and passes the address they lead to.
func (vcs *vcsCmd) Create(skipSSL bool, dir string, repo string, branch string, resolve string) error {
	authenticatedRepo, err := vcs.repoWithToken(repo)
	if err != nil {
		return err
	}

	for _, cmd := range vcs.createCmd {
		if err := vcs.run(".", cmd, "sslVerify", strconv.FormatBool(!skipSSL), "resolve", resolve, "dir", dir, "repo", authenticatedRepo, "branch", branch); err != nil {
			return err
		}
	}
	return nil
}

// repoWithToken rewrites a git repository URL to embed the configured access
// token as basic-auth credentials. When no access token is set it returns the
// URL unchanged. Extracted from Create() so the rewrite can be unit-tested
// without shelling out to a real git binary.
func (vcs *vcsCmd) repoWithToken(repo string) (string, error) {
	if len(vcs.accessToken) == 0 {
		return repo, nil
	}
	repoURL, err := url.Parse(repo)
	if err != nil {
		return "", fmt.Errorf("could not parse repo URL for authenticated clone: %w", err)
	}
	repoURL.User = url.UserPassword("x-access-token", vcs.accessToken)
	return repoURL.String(), nil
}

func (vcs *vcsCmd) ResetBranchToCommit(dir string, commit string) error {
	for _, cmd := range vcs.resetToCommitCmd {
		if err := vcs.run(dir, cmd, "commit", commit); err != nil {
			return err
		}
	}
	return nil
}

func (vcs *vcsCmd) Checkout(dir string, branchRef string) error {
	for _, cmd := range vcs.checkoutCmd {
		if err := vcs.run(dir, cmd, "branch", branchRef); err != nil {
			slog.Warn("git checkout failed", "dir", dir, "branch", branchRef, "error", err)
			return err
		}
	}
	return nil
}

func (vcs *vcsCmd) Head(dir string) (string, error) {
	if len(vcs.headCmd) == 0 {
		return "", nil
	}
	hash, err := vcs.run1(dir, vcs.headCmd[0], nil, false)
	if err != nil {
		return "", err
	}
	return string(hash), nil
}

func (v *vcsCmd) run(dir string, cmd string, keyval ...string) error {
	_, err := v.run1(dir, cmd, keyval, true)
	return err
}

func (v *vcsCmd) run1(dir string, cmdline string, keyval []string, verbose bool) ([]byte, error) {

	m := make(map[string]string)
	for i := 0; i < len(keyval); i += 2 {
		m[keyval[i]] = keyval[i+1]
	}
	args := strings.Fields(cmdline)
	for i, arg := range args {
		args[i] = expand(m, arg)
	}

	_, err := exec.LookPath(v.cmd)
	if err != nil {
		slog.Warn("missing command, make sure it is on the PATH", "command", v.cmd, "error", err)
		return nil, err
	}

	timeout := v.timeout
	if timeout <= 0 {
		timeout = defaultGitTimeout
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, v.cmd, args...)
	cmd.Dir = dir
	// Never wait for a username or password on a terminal, and give up on a
	// transfer that has all but stopped.
	cmd.Env = append(EnvForDir(cmd.Dir, os.Environ()),
		"GIT_TERMINAL_PROMPT=0", "GIT_HTTP_LOW_SPEED_LIMIT=1000", "GIT_HTTP_LOW_SPEED_TIME=60")
	if v.allowedProtocols != "" {
		cmd.Env = MergeEnvLists([]string{"GIT_ALLOW_PROTOCOL=" + v.allowedProtocols}, cmd.Env)
	}

	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	err = cmd.Run()
	out := buf.Bytes()
	if ctx.Err() == context.DeadlineExceeded {
		return out, fmt.Errorf("%s timed out after %s", v.name, timeout)
	}
	if err != nil {
		return out, err
	}
	return out, nil
}

func expand(match map[string]string, s string) string {
	for k, v := range match {
		s = strings.ReplaceAll(s, "{"+k+"}", v)
	}
	return s
}

func EnvForDir(dir string, base []string) []string {
	return MergeEnvLists([]string{"PWD=" + dir}, base)
}

func MergeEnvLists(in, out []string) []string {
	out = append([]string(nil), out...)
NextVar:
	for _, inkv := range in {
		k := strings.SplitAfterN(inkv, "=", 2)[0]
		for i, outkv := range out {
			if strings.HasPrefix(outkv, k) {
				out[i] = inkv
				continue NextVar
			}
		}
		out = append(out, inkv)
	}
	return out
}
