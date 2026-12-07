package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// Session is one live SSH + SFTP connection.
type Session struct {
	ID           string
	Key          string
	Host         Host
	Client       *ssh.Client
	SFTP         *sftp.Client
	AuthUsed     []string
	AuthWarnings []string
	ConnectedAt  time.Time
	Home         string

	closers []io.Closer
	stop    chan struct{}
	once    sync.Once
}

// SessionInfo is the JSON view of a Session.
type SessionInfo struct {
	ID           string    `json:"id"`
	Alias        string    `json:"alias"`
	HostName     string    `json:"hostName"`
	User         string    `json:"user"`
	Port         int       `json:"port"`
	Source       string    `json:"source"`
	Home         string    `json:"home"`
	AuthUsed     []string  `json:"authUsed"`
	AuthWarnings []string  `json:"authWarnings,omitempty"`
	ConnectedAt  time.Time `json:"connectedAt"`
}

func (s *Session) info() SessionInfo {
	return SessionInfo{
		ID:           s.ID,
		Alias:        s.Host.Alias,
		HostName:     s.Host.HostName,
		User:         s.Host.User,
		Port:         s.Host.Port,
		Source:       s.Host.Source,
		Home:         s.Home,
		AuthUsed:     s.AuthUsed,
		AuthWarnings: s.AuthWarnings,
		ConnectedAt:  s.ConnectedAt,
	}
}

func (s *Session) alive() bool {
	done := make(chan error, 1)
	go func() {
		_, _, err := s.Client.SendRequest("keepalive@openssh.com", true, nil)
		done <- err
	}()
	select {
	case err := <-done:
		return err == nil
	case <-time.After(4 * time.Second):
		return false
	}
}

func (s *Session) close() {
	s.once.Do(func() {
		close(s.stop)
		if s.SFTP != nil {
			_ = s.SFTP.Close()
		}
		if s.Client != nil {
			_ = s.Client.Close()
		}
		for _, c := range s.closers {
			_ = c.Close()
		}
	})
}

// ---------------------------------------------------------------------------
// Connection manager
// ---------------------------------------------------------------------------

type Manager struct {
	cfg      *Config
	store    *hostStore
	verifier *hostKeyVerifier

	mu    sync.Mutex
	byID  map[string]*Session
	byKey map[string]*Session

	cfgMu    sync.Mutex
	sshCfg   *sshConfig
	sshCfgAt time.Time
}

func newManager(cfg *Config) *Manager {
	return &Manager{
		cfg:      cfg,
		store:    newHostStore(cfg.DataDir),
		verifier: newHostKeyVerifier(cfg.KnownHostsPath, cfg.HostKeyMode),
		byID:     map[string]*Session{},
		byKey:    map[string]*Session{},
	}
}

// sshConfig returns the parsed ~/.ssh/config, cached for a few seconds so that
// a directory listing does not re-read the file on every request.
func (m *Manager) sshConfig(force bool) *sshConfig {
	m.cfgMu.Lock()
	defer m.cfgMu.Unlock()
	if !force && m.sshCfg != nil && time.Since(m.sshCfgAt) < 3*time.Second {
		return m.sshCfg
	}
	m.sshCfg = loadSSHConfig(m.cfg.SSHConfigPath)
	m.sshCfgAt = time.Now()
	return m.sshCfg
}

// Hosts merges the app's own host store with ssh_config entries. Entries saved
// inside the app win, because the user created them explicitly here.
func (m *Manager) Hosts() ([]Host, *sshConfig, []string) {
	cfg := m.sshConfig(true)
	warnings := append([]string{}, cfg.Warnings...)

	hosts := []Host{}
	known := map[string]bool{}

	custom, err := m.store.load()
	if err != nil {
		warnings = append(warnings, fmt.Sprintf("host store: %v", err))
	}
	for _, c := range custom {
		key := strings.ToLower(c.Alias)
		if known[key] {
			continue
		}
		known[key] = true
		hosts = append(hosts, c.toHost())
	}

	for _, h := range cfg.Hosts(currentUser()) {
		key := strings.ToLower(h.Alias)
		if known[key] {
			warnings = append(warnings, fmt.Sprintf("%s: ssh_config entry hidden by a connection saved in SSH Explorer", h.Alias))
			continue
		}
		known[key] = true
		if h.ProxyCommand != "" && h.ProxyJump == "" {
			warnings = append(warnings, fmt.Sprintf("%s: ProxyCommand is not supported yet, connecting directly", h.Alias))
		}
		hosts = append(hosts, h)
	}

	sort.SliceStable(hosts, func(i, j int) bool {
		return strings.ToLower(hosts[i].Alias) < strings.ToLower(hosts[j].Alias)
	})
	return hosts, cfg, warnings
}

type ConnectRequest struct {
	Alias         string   `json:"alias"`
	HostName      string   `json:"hostName"`
	User          string   `json:"user"`
	Port          int      `json:"port"`
	IdentityFiles []string `json:"identityFiles"`
	ProxyJump     string   `json:"proxyJump"`
	Passphrase    string   `json:"passphrase"`
	Note          string   `json:"note"`
}

func (m *Manager) resolveHost(req ConnectRequest) (Host, error) {
	if strings.TrimSpace(req.HostName) != "" {
		host := Host{
			Alias:     strings.TrimSpace(req.Alias),
			HostName:  strings.TrimSpace(req.HostName),
			User:      req.User,
			Port:      req.Port,
			ProxyJump: req.ProxyJump,
			Source:    "manual",
			Note:      req.Note,
		}
		if host.Alias == "" {
			host.Alias = host.HostName
		}
		if host.User == "" {
			host.User = currentUser()
		}
		if host.Port <= 0 {
			host.Port = 22
		}
		host.IdentityFiles = dedupeStrings(req.IdentityFiles)
		return host, nil
	}

	alias := strings.TrimSpace(req.Alias)
	if alias == "" {
		return Host{}, errors.New("alias or hostName is required")
	}

	custom, err := m.store.load()
	if err == nil {
		for _, c := range custom {
			if strings.EqualFold(c.Alias, alias) {
				return c.toHost(), nil
			}
		}
	}

	if h, ok := m.sshConfig(true).find(alias); ok {
		if h.Port <= 0 {
			h.Port = 22
		}
		if h.User == "" {
			h.User = currentUser()
		}
		return h, nil
	}
	return Host{}, fmt.Errorf("host %q not found in %s or the app host store", alias, m.cfg.SSHConfigPath)
}

// Connect opens (or reuses) a session for the requested host.
func (m *Manager) Connect(req ConnectRequest) (*Session, error) {
	host, err := m.resolveHost(req)
	if err != nil {
		return nil, err
	}

	key := sessionKey(host)
	m.mu.Lock()
	existing := m.byKey[key]
	m.mu.Unlock()
	if existing != nil {
		if existing.alive() {
			return existing, nil
		}
		m.Close(existing.ID)
	}

	stored := m.store.passphraseFor(host.Alias)
	auth := buildAuthMethods(host, req.Passphrase, stored, m.cfg.Passphrase, m.cfg.SSHDir)
	if len(auth.Methods) == 0 {
		msg := "no usable SSH authentication method"
		if len(auth.Warnings) > 0 {
			msg += ": " + strings.Join(auth.Warnings, "; ")
		}
		return nil, errors.New(msg)
	}

	clientCfg := &ssh.ClientConfig{
		User:            host.User,
		Auth:            auth.Methods,
		HostKeyCallback: m.verifier.callback(),
		Timeout:         m.cfg.DialTimeout,
		ClientVersion:   "SSH-2.0-SSHExplorer",
	}

	client, closers, err := m.dial(host, clientCfg, 0)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", host.Address(), err)
	}

	sftpClient, err := sftp.NewClient(client,
		sftp.UseConcurrentWrites(true),
		sftp.UseConcurrentReads(true),
		sftp.MaxPacketUnchecked(32*1024),
	)
	if err != nil {
		_ = client.Close()
		for _, c := range closers {
			_ = c.Close()
		}
		return nil, fmt.Errorf("start SFTP subsystem on %s: %w", host.Address(), err)
	}

	home, err := sftpClient.RealPath(".")
	if err != nil {
		home = "/"
	}

	s := &Session{
		ID:           newID(),
		Key:          key,
		Host:         host,
		Client:       client,
		SFTP:         sftpClient,
		AuthUsed:     auth.Used,
		AuthWarnings: auth.Warnings,
		ConnectedAt:  time.Now(),
		Home:         home,
		closers:      closers,
		stop:         make(chan struct{}),
	}

	m.mu.Lock()
	m.byID[s.ID] = s
	m.byKey[key] = s
	m.mu.Unlock()

	go m.keepAlive(s)
	return s, nil
}

func (m *Manager) keepAlive(s *Session) {
	ticker := time.NewTicker(45 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-s.stop:
			return
		case <-ticker.C:
			if !s.alive() {
				m.Close(s.ID)
				return
			}
		}
	}
}

func (m *Manager) dial(host Host, cfg *ssh.ClientConfig, depth int) (*ssh.Client, []io.Closer, error) {
	addr := net.JoinHostPort(host.HostName, strconv.Itoa(host.Port))
	jump := firstProxyJump(host.ProxyJump)
	if jump == "" || depth >= 3 {
		client, err := dialDirect(addr, cfg)
		return client, nil, err
	}

	jumpHost := m.resolveJumpHost(jump)
	jumpCfg := &ssh.ClientConfig{
		User:            jumpHost.User,
		HostKeyCallback: m.verifier.callback(),
		Timeout:         m.cfg.DialTimeout,
		ClientVersion:   "SSH-2.0-SSHExplorer",
	}
	jumpAuth := buildAuthMethods(jumpHost, "", m.store.passphraseFor(jumpHost.Alias), m.cfg.Passphrase, m.cfg.SSHDir)
	jumpCfg.Auth = jumpAuth.Methods
	if len(jumpCfg.Auth) == 0 {
		return nil, nil, fmt.Errorf("jump host %s: no usable credentials", jumpHost.Address())
	}

	jumpClient, jumpClosers, err := m.dial(jumpHost, jumpCfg, depth+1)
	if err != nil {
		return nil, nil, fmt.Errorf("jump host %s: %w", jumpHost.Address(), err)
	}
	conn, err := jumpClient.Dial("tcp", addr)
	if err != nil {
		_ = jumpClient.Close()
		return nil, nil, fmt.Errorf("tunnel via %s: %w", jumpHost.Address(), err)
	}
	cc, chans, reqs, err := ssh.NewClientConn(conn, addr, cfg)
	if err != nil {
		_ = conn.Close()
		_ = jumpClient.Close()
		return nil, nil, err
	}
	closers := append(jumpClosers, jumpClient)
	return ssh.NewClient(cc, chans, reqs), closers, nil
}

func dialDirect(addr string, cfg *ssh.ClientConfig) (*ssh.Client, error) {
	conn, err := net.DialTimeout("tcp", addr, cfg.Timeout)
	if err != nil {
		return nil, err
	}
	cc, chans, reqs, err := ssh.NewClientConn(conn, addr, cfg)
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	return ssh.NewClient(cc, chans, reqs), nil
}

func firstProxyJump(spec string) string {
	spec = strings.TrimSpace(spec)
	if spec == "" || strings.EqualFold(spec, "none") {
		return ""
	}
	// "a,b" means a chain; we support the first hop only.
	if idx := strings.IndexByte(spec, ','); idx >= 0 {
		spec = spec[:idx]
	}
	return strings.TrimSpace(spec)
}

func (m *Manager) resolveJumpHost(spec string) Host {
	if h, ok := m.sshConfig(false).find(spec); ok {
		if h.Port <= 0 {
			h.Port = 22
		}
		if h.User == "" {
			h.User = currentUser()
		}
		return h
	}
	host := Host{Alias: spec, HostName: spec, User: currentUser(), Port: 22, Source: "manual"}
	rest := spec
	if idx := strings.LastIndex(rest, "@"); idx >= 0 {
		host.User = rest[:idx]
		rest = rest[idx+1:]
	}
	// IPv6 literals are bracketed: [::1]:2222
	if strings.HasPrefix(rest, "[") {
		if end := strings.Index(rest, "]"); end > 0 {
			host.HostName = rest[1:end]
			if portPart := strings.TrimPrefix(rest[end+1:], ":"); portPart != "" {
				if p, err := strconv.Atoi(portPart); err == nil {
					host.Port = p
				}
			}
			return host
		}
	}
	if idx := strings.LastIndex(rest, ":"); idx >= 0 && strings.Count(rest, ":") == 1 {
		if p, err := strconv.Atoi(rest[idx+1:]); err == nil {
			host.Port = p
			rest = rest[:idx]
		}
	}
	host.HostName = rest
	return host
}

func sessionKey(h Host) string {
	return strings.ToLower(strings.Join([]string{h.HostName, strconv.Itoa(h.Port), h.User, h.ProxyJump}, "|"))
}

func (m *Manager) Get(id string) (*Session, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.byID[id]
	return s, ok
}

func (m *Manager) List() []SessionInfo {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]SessionInfo, 0, len(m.byID))
	for _, s := range m.byID {
		out = append(out, s.info())
	}
	return out
}

func (m *Manager) Close(id string) {
	m.mu.Lock()
	s, ok := m.byID[id]
	if ok {
		delete(m.byID, id)
		if cur, exists := m.byKey[s.Key]; exists && cur.ID == id {
			delete(m.byKey, s.Key)
		}
	}
	m.mu.Unlock()
	if ok {
		s.close()
	}
}

// DropIfStale removes a session whose transport died mid-request.
func (m *Manager) DropIfStale(id string) {
	s, ok := m.Get(id)
	if !ok {
		return
	}
	if !s.alive() {
		m.Close(id)
	}
}

func (m *Manager) closeAll() {
	m.mu.Lock()
	sessions := make([]*Session, 0, len(m.byID))
	for _, s := range m.byID {
		sessions = append(sessions, s)
	}
	m.byID = map[string]*Session{}
	m.byKey = map[string]*Session{}
	m.mu.Unlock()
	for _, s := range sessions {
		s.close()
	}
}

func newID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return hex.EncodeToString(buf)
}
