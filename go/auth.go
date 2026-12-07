package main

import (
	"errors"
	"fmt"
	"log"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

// authResult reports which mechanisms were usable, so the UI can explain a
// failed login without asking the user anything.
type authResult struct {
	Methods  []ssh.AuthMethod
	Used     []string
	Warnings []string
}

// buildAuthMethods assembles the silent-login auth chain:
//
//  1. ssh-agent (SSH_AUTH_SOCK), exactly like `ssh` does
//  2. every IdentityFile from ssh_config (or the OpenSSH defaults)
//
// Passphrase protected keys are unlocked with, in order: the request
// passphrase, the stored host passphrase and SSH_EXPLORER_PASSPHRASE.
func buildAuthMethods(h Host, passphrase, storedPassphrase, envPassphrase string, sshDir string) authResult {
	res := authResult{}
	addWarning := func(format string, args ...any) {
		res.Warnings = append(res.Warnings, fmt.Sprintf(format, args...))
	}

	// --- ssh-agent ---------------------------------------------------------
	if sock := os.Getenv("SSH_AUTH_SOCK"); sock != "" {
		if conn, err := net.Dial("unix", sock); err == nil {
			ag := agent.NewClient(conn)
			if keys, err := ag.List(); err == nil && len(keys) > 0 {
				res.Methods = append(res.Methods, ssh.PublicKeysCallback(ag.Signers))
				res.Used = append(res.Used, fmt.Sprintf("agent (%d keys)", len(keys)))
			} else if err != nil {
				addWarning("ssh-agent: %v", err)
				conn.Close()
			} else {
				conn.Close()
			}
		} else {
			addWarning("ssh-agent socket %s not reachable: %v", sock, err)
		}
	} else {
		addWarning("SSH_AUTH_SOCK is not set; falling back to key files")
	}

	// --- private keys ------------------------------------------------------
	candidates := dedupeStrings(h.IdentityFiles)
	explicit := len(candidates) > 0
	if !explicit {
		candidates = defaultIdentityFiles(sshDir)
	}

	passphrases := make([]string, 0, 3)
	for _, p := range []string{passphrase, storedPassphrase, envPassphrase} {
		if p != "" {
			passphrases = append(passphrases, p)
		}
	}

	for _, path := range candidates {
		path = expandTilde(path)
		key, err := loadPrivateKey(path, passphrases)
		if err != nil {
			addWarning("%s: %v", shortenHome(path), err)
			continue
		}
		res.Methods = append(res.Methods, ssh.PublicKeys(key))
		res.Used = append(res.Used, "key:"+shortenHome(path))
	}

	if len(res.Methods) == 0 {
		if explicit {
			addWarning("no usable identity found; check the IdentityFile entries for this host")
		} else {
			addWarning("no private key, ssh-agent or certificate available for %s", h.DisplayName())
		}
	}
	return res
}

func loadPrivateKey(path string, passphrases []string) (ssh.Signer, error) {
	pem, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	key, err := ssh.ParsePrivateKey(pem)
	if err == nil {
		return key, nil
	}
	var missing *ssh.PassphraseMissingError
	if !errors.As(err, &missing) {
		return nil, err
	}
	for _, p := range passphrases {
		if p == "" {
			continue
		}
		if key, perr := ssh.ParsePrivateKeyWithPassphrase(pem, []byte(p)); perr == nil {
			return key, nil
		}
	}
	return nil, errors.New("key is passphrase protected and no passphrase is configured")
}

func dedupeStrings(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func shortenHome(p string) string {
	home, err := os.UserHomeDir()
	if err == nil && strings.HasPrefix(p, home) {
		return "~" + strings.TrimPrefix(p, home)
	}
	return p
}

// ---------------------------------------------------------------------------
// Host key verification
// ---------------------------------------------------------------------------

// hostKeyVerifier implements StrictHostKeyChecking-like behaviour:
//
//	strict     -> reject unknown and mismatching keys
//	accept-new -> trust and persist unknown keys, reject mismatches (default)
//	insecure   -> accept everything (not recommended)
type hostKeyVerifier struct {
	path string
	mode string

	mu sync.Mutex
	cb ssh.HostKeyCallback
}

func newHostKeyVerifier(path, mode string) *hostKeyVerifier {
	mode = strings.ToLower(strings.TrimSpace(mode))
	switch mode {
	case "strict", "insecure", "accept-new":
	default:
		mode = "accept-new"
	}
	return &hostKeyVerifier{path: path, mode: mode}
}

func (v *hostKeyVerifier) callback() ssh.HostKeyCallback {
	if v.mode == "insecure" {
		return ssh.InsecureIgnoreHostKey()
	}
	return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		return v.verify(hostname, remote, key)
	}
}

func (v *hostKeyVerifier) verify(hostname string, remote net.Addr, key ssh.PublicKey) error {
	v.mu.Lock()
	defer v.mu.Unlock()

	if v.cb == nil {
		if cb, err := knownhosts.New(v.path); err == nil {
			v.cb = cb
		}
	}

	if v.cb == nil {
		if v.mode == "strict" {
			return fmt.Errorf("strict host key checking: %s is unavailable", v.path)
		}
		return v.trustLocked(hostname, key)
	}

	err := v.cb(hostname, remote, key)
	if err == nil {
		return nil
	}
	var keyErr *knownhosts.KeyError
	if !errors.As(err, &keyErr) {
		return err
	}
	if len(keyErr.Want) > 0 {
		return fmt.Errorf("host key verification failed for %s: the key in %s does not match the server", hostname, v.path)
	}
	if v.mode == "strict" {
		return fmt.Errorf("host key verification failed for %s: unknown host (strict mode)", hostname)
	}
	return v.trustLocked(hostname, key)
}

// trustLocked appends the key to known_hosts. Failure to persist is not fatal:
// the connection still proceeds, exactly like `ssh` with StrictHostKeyChecking=accept-new.
func (v *hostKeyVerifier) trustLocked(hostname string, key ssh.PublicKey) error {
	line := knownhosts.Line([]string{knownhosts.Normalize(hostname)}, key)
	if err := os.MkdirAll(filepath.Dir(v.path), 0o700); err != nil {
		log.Printf("warning: cannot create %s: %v", filepath.Dir(v.path), err)
		return nil
	}
	f, err := os.OpenFile(v.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		log.Printf("warning: cannot update %s: %v", v.path, err)
		return nil
	}
	defer f.Close()
	if _, err := f.WriteString(line + "\n"); err != nil {
		log.Printf("warning: cannot write %s: %v", v.path, err)
		return nil
	}
	v.cb = nil // reload on the next connection
	return nil
}
