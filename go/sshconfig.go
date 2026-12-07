package main

import (
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
)

// Host is a single connectable target, either coming from ~/.ssh/config or
// from the app's own host store.
type Host struct {
	Alias         string   `json:"alias"`
	HostName      string   `json:"hostName"`
	User          string   `json:"user"`
	Port          int      `json:"port"`
	IdentityFiles []string `json:"identityFiles,omitempty"`
	ProxyJump     string   `json:"proxyJump,omitempty"`
	ProxyCommand  string   `json:"proxyCommand,omitempty"`
	Source        string   `json:"source"` // "ssh-config" | "custom" | "manual"
	ConfigFile    string   `json:"configFile,omitempty"`
	Note          string   `json:"note,omitempty"`
}

// Address returns the host:port pair used for dialing.
func (h Host) Address() string {
	return h.HostName + ":" + strconv.Itoa(h.Port)
}

// DisplayName returns a human readable one-line label.
func (h Host) DisplayName() string {
	return h.User + "@" + h.HostName
}

// ---------------------------------------------------------------------------
// SSH config parser
// ---------------------------------------------------------------------------

type configBlock struct {
	patterns  []string
	negations []string
	opts      map[string]string
	identity  []string
	file      string
	lineNo    int
	isMatch   bool
}

func (b *configBlock) matches(alias string) bool {
	if b.isMatch || len(b.patterns) == 0 {
		return false
	}
	lower := strings.ToLower(alias)
	for _, neg := range b.negations {
		if wildcardMatch(neg, lower) {
			return false
		}
	}
	for _, pat := range b.patterns {
		if wildcardMatch(pat, lower) {
			return true
		}
	}
	return false
}

// wildcardMatch implements the OpenSSH pattern syntax subset (* ? []).
// Matching is case insensitive, like SSH itself.
func wildcardMatch(pattern, name string) bool {
	ok, err := filepath.Match(strings.ToLower(pattern), strings.ToLower(name))
	return err == nil && ok
}

type sshConfig struct {
	Blocks   []*configBlock
	Path     string
	Warnings []string
}

func loadSSHConfig(path string) *sshConfig {
	cfg := &sshConfig{Path: path}
	cfg.loadFile(path, 0)
	if cfg.Blocks == nil {
		cfg.Blocks = []*configBlock{}
	}
	return cfg
}

func (c *sshConfig) warnf(format string, args ...any) {
	c.Warnings = append(c.Warnings, fmt.Sprintf(format, args...))
}

func (c *sshConfig) loadFile(path string, depth int) {
	if depth > 8 {
		c.warnf("include depth limit reached at %s", path)
		return
	}
	expanded := expandTilde(path)
	data, err := os.ReadFile(expanded)
	if err != nil {
		if !os.IsNotExist(err) {
			c.warnf("cannot read %s: %v", expanded, err)
		}
		return
	}

	dir := filepath.Dir(expanded)
	var current *configBlock
	lines := strings.Split(string(data), "\n")
	for i, raw := range lines {
		line := stripComment(raw)
		if line == "" {
			continue
		}
		key, value := splitDirective(line)
		switch strings.ToLower(key) {
		case "host", "match":
			current = &configBlock{
				opts:    map[string]string{},
				file:    expanded,
				lineNo:  i + 1,
				isMatch: strings.EqualFold(key, "match"),
			}
			for _, f := range strings.Fields(value) {
				if strings.HasPrefix(f, "!") {
					current.negations = append(current.negations, strings.TrimPrefix(f, "!"))
				} else {
					current.patterns = append(current.patterns, f)
				}
			}
			if len(current.patterns) == 0 && !current.isMatch {
				// "Host" without arguments matches nothing.
			}
			c.Blocks = append(c.Blocks, current)
		case "include":
			for _, inc := range strings.Fields(value) {
				target := expandTilde(inc)
				if !filepath.IsAbs(target) {
					target = filepath.Join(dir, target)
				}
				matches, err := filepath.Glob(target)
				if err != nil {
					c.warnf("bad include pattern %q: %v", inc, err)
					continue
				}
				for _, m := range matches {
					c.loadFile(m, depth+1)
				}
			}
			// A new block is required for any directive following Include.
			current = nil
		default:
			if current == nil {
				// Global options before the first Host block behave like Host *.
				current = &configBlock{
					patterns: []string{"*"},
					opts:     map[string]string{},
					file:     expanded,
					lineNo:   i + 1,
				}
				c.Blocks = append(c.Blocks, current)
			}
			if strings.EqualFold(key, "identityfile") {
				current.identity = append(current.identity, value)
			} else if _, exists := current.opts[strings.ToLower(key)]; !exists {
				current.opts[strings.ToLower(key)] = value
			}
		}
	}
}

func stripComment(line string) string {
	line = strings.TrimSpace(line)
	if line == "" || strings.HasPrefix(line, "#") {
		return ""
	}
	// Trailing comments are only recognised when preceded by whitespace,
	// so paths containing '#' survive.
	for i := 0; i < len(line); i++ {
		if line[i] == '#' && i > 0 && (line[i-1] == ' ' || line[i-1] == '\t') {
			return strings.TrimSpace(line[:i])
		}
	}
	return line
}

func splitDirective(line string) (string, string) {
	idx := strings.IndexAny(line, " \t=")
	if idx < 0 {
		return line, ""
	}
	key := line[:idx]
	rest := strings.TrimLeft(line[idx:], " \t")
	rest = strings.TrimPrefix(rest, "=")
	return key, strings.TrimSpace(strings.Trim(strings.TrimSpace(rest), `"`))
}

func expandTilde(p string) string {
	if p == "~" {
		if home, err := os.UserHomeDir(); err == nil {
			return home
		}
		return p
	}
	if strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, p[2:])
		}
	}
	return p
}

// ---------------------------------------------------------------------------
// Host resolution
// ---------------------------------------------------------------------------

// Hosts resolves every concrete alias found in the config file. It applies the
// first-obtained-value semantics of OpenSSH: earlier blocks win for scalar
// options, while IdentityFile accumulates across all matching blocks.
func (c *sshConfig) Hosts(defaultUser string) []Host {
	seen := map[string]bool{}
	hosts := make([]Host, 0, len(c.Blocks))
	for _, b := range c.Blocks {
		for _, pat := range b.patterns {
			if hasWildcard(pat) || seen[strings.ToLower(pat)] {
				continue
			}
			seen[strings.ToLower(pat)] = true
			h := c.resolve(pat, defaultUser)
			h.Source = "ssh-config"
			h.ConfigFile = c.Path
			if h.HostName == "" {
				continue
			}
			hosts = append(hosts, h)
		}
	}
	return hosts
}

func (c *sshConfig) resolve(alias, defaultUser string) Host {
	opts := map[string]string{}
	identity := make([]string, 0, 4)
	identitySeen := map[string]bool{}
	for _, b := range c.Blocks {
		if !b.matches(alias) {
			continue
		}
		for k, v := range b.opts {
			if _, ok := opts[k]; !ok {
				opts[k] = v
			}
		}
		for _, id := range b.identity {
			if !identitySeen[id] {
				identitySeen[id] = true
				identity = append(identity, id)
			}
		}
	}

	hostName := opts["hostname"]
	if hostName == "" {
		hostName = alias
	}
	userName := opts["user"]
	if userName == "" {
		userName = defaultUser
	}
	port := 22
	if p, err := strconv.Atoi(opts["port"]); err == nil && p > 0 && p < 65536 {
		port = p
	}

	expand := func(s string) string {
		return expandTokens(s, alias, hostName, userName, port)
	}

	h := Host{
		Alias:        alias,
		HostName:     expand(hostName),
		User:         userName,
		Port:         port,
		ProxyJump:    expand(opts["proxyjump"]),
		ProxyCommand: expand(opts["proxycommand"]),
	}
	for _, id := range identity {
		h.IdentityFiles = append(h.IdentityFiles, expandTilde(expand(id)))
	}
	return h
}

func (c *sshConfig) find(alias string) (Host, bool) {
	for _, b := range c.Blocks {
		for _, pat := range b.patterns {
			if strings.EqualFold(pat, alias) {
				h := c.resolve(alias, currentUser())
				h.Source = "ssh-config"
				h.ConfigFile = c.Path
				return h, true
			}
		}
	}
	// Fall back to pattern resolution so "prod-*" style aliases still work.
	// A block containing only "*" is a defaults block: it contributes options to
	// every other host, but does not make an unknown alias connectable.
	best := -1
	bestScore := 0
	for i, b := range c.Blocks {
		if b.isMatch || len(b.patterns) == 0 || !b.matches(alias) {
			continue
		}
		score := 0
		for _, pat := range b.patterns {
			switch {
			case pat == "*":
				// defaults only
			case hasWildcard(pat):
				score = max(score, 1)
			default:
				score = max(score, 2)
			}
		}
		if score > bestScore {
			bestScore = score
			best = i
		}
	}
	if best >= 0 {
		h := c.resolve(alias, currentUser())
		h.Source = "ssh-config"
		h.ConfigFile = c.Path
		return h, true
	}
	return Host{}, false
}

func hasWildcard(s string) bool {
	return strings.ContainsAny(s, "*?![")
}

func expandTokens(s, alias, hostName, userName string, port int) string {
	if !strings.Contains(s, "%") {
		return s
	}
	home, _ := os.UserHomeDir()
	replacer := strings.NewReplacer(
		"%%", "%",
		"%h", hostName,
		"%n", alias,
		"%r", userName,
		"%p", strconv.Itoa(port),
		"%d", home,
		"%u", currentUser(),
	)
	return replacer.Replace(s)
}

func currentUser() string {
	if u, err := user.Current(); err == nil && u.Username != "" {
		name := u.Username
		if idx := strings.LastIndexAny(name, `\`); idx >= 0 {
			name = name[idx+1:]
		}
		return name
	}
	for _, env := range []string{"USER", "USERNAME", "LOGNAME"} {
		if v := os.Getenv(env); v != "" {
			return v
		}
	}
	return "root"
}

func defaultIdentityFiles(sshDir string) []string {
	names := []string{"id_ed25519", "id_ecdsa", "id_rsa", "id_dsa"}
	out := make([]string, 0, len(names))
	for _, n := range names {
		p := filepath.Join(sshDir, n)
		if _, err := os.Stat(p); err == nil {
			out = append(out, p)
		}
	}
	return out
}
