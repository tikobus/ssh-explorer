package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
)

// customHost is the persisted form of a host created inside the app. It mirrors
// the subset of ssh_config options that SSH Explorer can apply itself.
type customHost struct {
	Alias        string `json:"alias"`
	HostName     string `json:"hostName"`
	User         string `json:"user,omitempty"`
	Port         int    `json:"port,omitempty"`
	IdentityFile string `json:"identityFile,omitempty"`
	ProxyJump    string `json:"proxyJump,omitempty"`
	Note         string `json:"note,omitempty"`
	Passphrase   string `json:"passphrase,omitempty"`
}

// hostStore keeps user created hosts in ~/.ssh-explorer/hosts.json (0600).
type hostStore struct {
	path string
	mu   sync.Mutex
}

func newHostStore(dataDir string) *hostStore {
	return &hostStore{path: filepath.Join(dataDir, "hosts.json")}
}

func (s *hostStore) load() ([]customHost, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadLocked()
}

func (s *hostStore) loadLocked() ([]customHost, error) {
	data, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []customHost{}, nil
		}
		return nil, err
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return []customHost{}, nil
	}
	var list []customHost
	if err := json.Unmarshal(data, &list); err != nil {
		return nil, fmt.Errorf("parse %s: %w", s.path, err)
	}
	return list, nil
}

func (s *hostStore) saveLocked(list []customHost) error {
	sort.Slice(list, func(i, j int) bool { return strings.ToLower(list[i].Alias) < strings.ToLower(list[j].Alias) })
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s *hostStore) upsert(h customHost) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.loadLocked()
	if err != nil {
		return err
	}
	replaced := false
	for i := range list {
		if strings.EqualFold(list[i].Alias, h.Alias) {
			list[i] = h
			replaced = true
			break
		}
	}
	if !replaced {
		list = append(list, h)
	}
	return s.saveLocked(list)
}

func (s *hostStore) remove(alias string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.loadLocked()
	if err != nil {
		return err
	}
	out := list[:0]
	for _, h := range list {
		if !strings.EqualFold(h.Alias, alias) {
			out = append(out, h)
		}
	}
	return s.saveLocked(out)
}

func (s *hostStore) passphraseFor(alias string) string {
	list, err := s.load()
	if err != nil {
		return ""
	}
	for _, h := range list {
		if strings.EqualFold(h.Alias, alias) && h.Passphrase != "" {
			return h.Passphrase
		}
	}
	return ""
}

func (h customHost) toHost() Host {
	port := h.Port
	if port <= 0 {
		port = 22
	}
	userName := h.User
	if userName == "" {
		userName = currentUser()
	}
	out := Host{
		Alias:     h.Alias,
		HostName:  h.HostName,
		User:      userName,
		Port:      port,
		ProxyJump: h.ProxyJump,
		Source:    "custom",
		Note:      h.Note,
	}
	if h.IdentityFile != "" {
		out.IdentityFiles = []string{expandTilde(h.IdentityFile)}
	}
	return out
}

func validateCustomHost(h customHost) error {
	if strings.TrimSpace(h.Alias) == "" {
		return errors.New("alias is required")
	}
	if strings.ContainsAny(h.Alias, " \t") {
		return errors.New("alias must not contain whitespace")
	}
	if strings.TrimSpace(h.HostName) == "" {
		return errors.New("host name is required")
	}
	if h.Port != 0 && (h.Port < 1 || h.Port > 65535) {
		return fmt.Errorf("invalid port %d", h.Port)
	}
	return nil
}

func formatPort(p int) string {
	if p <= 0 {
		return "22"
	}
	return strconv.Itoa(p)
}
