// Command ssh-explorer-backend is the local backend of SSH Explorer.
//
// It runs an HTTP API on 127.0.0.1 that speaks to remote servers over SFTP
// using the user's existing OpenSSH configuration and keys. The process is
// started (and stopped) by the Electron shell, which passes an auth token so
// that no other local process can talk to the API.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

// version is injected at build time via -ldflags "-X main.version=...".
var version = "0.1.0"

func main() {
	var (
		addr      = flag.String("addr", "127.0.0.1:0", "listen address (port 0 picks a free port)")
		staticDir = flag.String("static", "", "optional directory with renderer assets (browser development)")
		showVer   = flag.Bool("version", false, "print version and exit")
	)
	flag.Parse()

	if *showVer {
		fmt.Println(version)
		return
	}

	log.SetFlags(log.Ltime)
	log.SetPrefix("[backend] ")

	cfg, err := loadConfig()
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	cfg.Version = version
	cfg.Token = os.Getenv("SSH_EXPLORER_TOKEN")
	if cfg.Token == "" {
		cfg.Token = randomToken()
	}

	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		log.Printf("warning: cannot create data dir %s: %v", cfg.DataDir, err)
	}

	mgr := newManager(cfg)
	srv := newAPIServer(cfg, mgr)

	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatalf("listen: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port

	mux := srv.routes(*staticDir)
	httpServer := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	// The Electron main process waits for this single line on stdout.
	ready, _ := json.Marshal(map[string]any{
		"ready":   true,
		"port":    port,
		"token":   cfg.Token,
		"version": version,
		"pid":     os.Getpid(),
		"home":    cfg.Home,
	})
	fmt.Println(string(ready))
	os.Stdout.Sync()

	go func() {
		if err := httpServer.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("serve: %v", err)
		}
	}()

	log.Printf("listening on 127.0.0.1:%d (ssh config: %s)", port, cfg.SSHConfigPath)

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	<-sig

	log.Printf("shutting down")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(ctx)
	mgr.closeAll()
}

func randomToken() string {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return hex.EncodeToString(buf)
}

// Config holds every path/timeout knob resolved once at start-up.
type Config struct {
	Version        string
	Token          string
	Home           string
	SSHDir         string
	SSHConfigPath  string
	KnownHostsPath string
	DataDir        string
	HostKeyMode    string // accept-new | strict | insecure
	DialTimeout    time.Duration
	Passphrase     string
}

func loadConfig() (*Config, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, fmt.Errorf("resolve home dir: %w", err)
	}
	sshDir := filepath.Join(home, ".ssh")

	cfg := &Config{
		Home:           home,
		SSHDir:         sshDir,
		SSHConfigPath:  filepath.Join(sshDir, "config"),
		KnownHostsPath: filepath.Join(sshDir, "known_hosts"),
		DataDir:        filepath.Join(home, ".ssh-explorer"),
		HostKeyMode:    "accept-new",
		DialTimeout:    20 * time.Second,
		Passphrase:     os.Getenv("SSH_EXPLORER_PASSPHRASE"),
	}

	// Environment overrides, mainly useful for tests and for power users that
	// keep their keys in a non-standard location.
	if v := os.Getenv("SSH_EXPLORER_SSH_CONFIG"); v != "" {
		cfg.SSHConfigPath = expandTilde(v)
	} else if v := os.Getenv("SSH_CONFIG"); v != "" {
		cfg.SSHConfigPath = expandTilde(v)
	}
	if v := os.Getenv("SSH_EXPLORER_KNOWN_HOSTS"); v != "" {
		cfg.KnownHostsPath = expandTilde(v)
	}
	if v := os.Getenv("SSH_EXPLORER_DATA_DIR"); v != "" {
		cfg.DataDir = expandTilde(v)
	}
	if v := os.Getenv("SSH_EXPLORER_HOSTKEY"); v != "" {
		cfg.HostKeyMode = v
	}
	return cfg, nil
}
