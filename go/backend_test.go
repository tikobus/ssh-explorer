package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// ---------------------------------------------------------------------------
// ssh config parser
// ---------------------------------------------------------------------------

func TestSSHConfigParsing(t *testing.T) {
	dir := t.TempDir()
	includePath := filepath.Join(dir, "extra.conf")
	mainPath := filepath.Join(dir, "config")

	writeFile(t, includePath, `
Host included
  HostName included.example.com
  User inc
`)
	writeFile(t, mainPath, `
# global options apply to every host
Include extra.conf

Host *
  ServerAliveInterval 30

Host alpha
  HostName alpha.example.com
  User root
  Port 2222
  IdentityFile ~/.ssh/id_alpha
  IdentityFile ~/.ssh/id_alpha_second

Host beta gamma
  HostName 10.0.0.5

Host *.corp !*.secret
  User corpuser

Host secret.corp
  User nobody
`)

	cfg := loadSSHConfig(mainPath)
	if len(cfg.Warnings) > 0 {
		t.Fatalf("unexpected parser warnings: %v", cfg.Warnings)
	}

	aliases := map[string]bool{}
	for _, h := range cfg.Hosts("default") {
		aliases[h.Alias] = true
		if h.Alias == "*" {
			t.Fatalf("wildcard block leaked into the host list")
		}
	}
	for _, want := range []string{"alpha", "beta", "gamma", "included", "secret.corp"} {
		if !aliases[want] {
			t.Fatalf("alias %q missing from parsed hosts: %v", want, aliases)
		}
	}

	alpha, ok := cfg.find("alpha")
	if !ok {
		t.Fatal("alpha not found")
	}
	if alpha.HostName != "alpha.example.com" || alpha.User != "root" || alpha.Port != 2222 {
		t.Fatalf("unexpected alpha: %+v", alpha)
	}
	if len(alpha.IdentityFiles) != 2 {
		t.Fatalf("expected two identity files, got %v", alpha.IdentityFiles)
	}
	if !strings.HasPrefix(alpha.IdentityFiles[0], "/") || !strings.Contains(alpha.IdentityFiles[0], "id_alpha") {
		t.Fatalf("identity file was not expanded: %q", alpha.IdentityFiles[0])
	}

	beta, ok := cfg.find("beta")
	if !ok {
		t.Fatal("beta not found")
	}
	if beta.HostName != "10.0.0.5" || beta.User != currentUser() || beta.Port != 22 {
		t.Fatalf("unexpected beta: %+v", beta)
	}

	pattern, ok := cfg.find("web.corp")
	if !ok {
		t.Fatal("wildcard alias web.corp did not resolve")
	}
	if pattern.User != "corpuser" {
		t.Fatalf("wildcard block not applied: %+v", pattern)
	}

	if _, ok := cfg.find("db.secret"); ok {
		t.Fatal("negated pattern !*.secret should not match")
	}
}

// ---------------------------------------------------------------------------
// Full HTTP + SSH/SFTP flow against an in-process server
// ---------------------------------------------------------------------------

func TestAPIFlow(t *testing.T) {
	userPub, keyPEM := newUserKey(t)
	keyPath := filepath.Join(t.TempDir(), "id_ed25519")
	writeFile(t, keyPath, string(keyPEM))

	addr := startTestSSHServer(t, userPub)
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatalf("split addr: %v", err)
	}

	sshDir := t.TempDir()
	configPath := filepath.Join(sshDir, "config")
	writeFile(t, configPath, fmt.Sprintf("Host testbox\n  HostName %s\n  Port %s\n  User tester\n  IdentityFile %s\n", host, port, keyPath))

	remoteDir := t.TempDir()

	cfg := &Config{
		Version:        "test",
		Token:          "test-token",
		Home:           sshDir,
		SSHDir:         sshDir,
		SSHConfigPath:  configPath,
		KnownHostsPath: filepath.Join(sshDir, "known_hosts"),
		DataDir:        filepath.Join(sshDir, "data"),
		HostKeyMode:    "accept-new",
		DialTimeout:    10 * time.Second,
	}
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		t.Fatalf("data dir: %v", err)
	}

	mgr := newManager(cfg)
	defer mgr.closeAll()

	srv := httptest.NewServer(newAPIServer(cfg, mgr).routes(""))
	defer srv.Close()
	client := srv.Client()

	// --- auth ------------------------------------------------------------
	res, err := client.Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatalf("health request: %v", err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated request: got %d, want 401", res.StatusCode)
	}

	health := callJSON(t, client, srv.URL, "GET", "/api/health", nil)
	if health["ok"] != true || health["sshConfigExists"] != true {
		t.Fatalf("unexpected health payload: %v", health)
	}

	hostsResp := callJSON(t, client, srv.URL, "GET", "/api/hosts", nil)
	hosts, _ := hostsResp["hosts"].([]any)
	if len(hosts) != 1 {
		t.Fatalf("expected exactly one host, got %v", hostsResp["hosts"])
	}
	first, _ := hosts[0].(map[string]any)
	if first["alias"] != "testbox" || first["source"] != "ssh-config" {
		t.Fatalf("unexpected host entry: %v", first)
	}

	// --- connect ---------------------------------------------------------
	connect := callJSON(t, client, srv.URL, "POST", "/api/connect", map[string]any{"alias": "testbox"})
	session, _ := connect["session"].(map[string]any)
	sessionID, _ := session["id"].(string)
	if sessionID == "" {
		t.Fatalf("connect did not return a session id: %v", connect)
	}
	used, _ := session["authUsed"].([]any)
	if len(used) == 0 || !strings.Contains(fmt.Sprint(used[0]), "key:") {
		t.Fatalf("expected key based auth, got %v", session["authUsed"])
	}

	knownHosts, err := os.ReadFile(cfg.KnownHostsPath)
	if err != nil || len(knownHosts) == 0 {
		t.Fatalf("host key was not persisted to known_hosts: %v", err)
	}

	// --- listing ---------------------------------------------------------
	empty := callJSON(t, client, srv.URL, "GET", "/api/list?session="+sessionID+"&path="+remoteDir, nil)
	if entries, _ := empty["entries"].([]any); len(entries) != 0 {
		t.Fatalf("expected an empty directory, got %v", empty["entries"])
	}

	// --- mkdir + write + read --------------------------------------------
	sub := path.Join(remoteDir, "sub")
	callJSON(t, client, srv.URL, "POST", "/api/mkdir", map[string]any{"session": sessionID, "path": sub})
	if info, err := os.Stat(sub); err != nil || !info.IsDir() {
		t.Fatalf("mkdir did not create %s: %v", sub, err)
	}

	target := path.Join(sub, "hello.txt")
	rawPut(t, client, srv.URL+"/api/write?session="+sessionID+"&path="+target, "hello world")

	read := callJSON(t, client, srv.URL, "GET", "/api/read?session="+sessionID+"&path="+target, nil)
	if read["text"] != "hello world" || read["binary"] != false || read["editable"] != true {
		t.Fatalf("unexpected read payload: %v", read)
	}

	// --- download --------------------------------------------------------
	res, err = authedGet(client, srv.URL+"/api/download?session="+sessionID+"&path="+target)
	if err != nil {
		t.Fatalf("download: %v", err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if string(body) != "hello world" {
		t.Fatalf("download returned %q", body)
	}
	if disposition := res.Header.Get("Content-Disposition"); !strings.Contains(disposition, "hello.txt") {
		t.Fatalf("missing content disposition: %q", disposition)
	}

	// --- upload ----------------------------------------------------------
	payload := []byte("\x00\x01binary-ish-payload")
	uploadURL := fmt.Sprintf("%s/api/upload?session=%s&path=%s&name=up.bin", srv.URL, sessionID, remoteDir)
	res = rawPost(t, client, uploadURL, payload)
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("upload failed with %d", res.StatusCode)
	}
	stored, err := os.ReadFile(path.Join(remoteDir, "up.bin"))
	if err != nil || !bytes.Equal(stored, payload) {
		t.Fatalf("uploaded content mismatch: %v", err)
	}

	res = rawPost(t, client, uploadURL, payload)
	res.Body.Close()
	if res.StatusCode != http.StatusConflict {
		t.Fatalf("duplicate upload should conflict, got %d", res.StatusCode)
	}

	// --- rename ----------------------------------------------------------
	callJSON(t, client, srv.URL, "POST", "/api/rename", map[string]any{
		"session": sessionID,
		"path":    path.Join(remoteDir, "up.bin"),
		"newName": "renamed.bin",
	})
	if _, err := os.Stat(path.Join(remoteDir, "renamed.bin")); err != nil {
		t.Fatalf("rename did not take effect: %v", err)
	}

	// --- delete (recursive) ----------------------------------------------
	del := callJSON(t, client, srv.URL, "POST", "/api/delete", map[string]any{"session": sessionID, "paths": []string{sub}})
	if failures, _ := del["failures"].([]any); len(failures) != 0 {
		t.Fatalf("delete reported failures: %v", failures)
	}
	if _, err := os.Stat(sub); !os.IsNotExist(err) {
		t.Fatalf("directory was not removed: %v", err)
	}

	// --- host store round trip -------------------------------------------
	saved := callJSON(t, client, srv.URL, "POST", "/api/hosts", map[string]any{
		"alias":    "saved-one",
		"hostName": "saved.example.com",
		"user":     "saver",
		"port":     2200,
	})
	savedHosts, _ := saved["hosts"].([]any)
	if len(savedHosts) != 2 {
		t.Fatalf("expected 2 hosts after saving, got %v", saved["hosts"])
	}

	// --- disconnect ------------------------------------------------------
	callJSON(t, client, srv.URL, "POST", "/api/disconnect", map[string]any{"sessionId": sessionID})
	res, err = authedGet(client, srv.URL+"/api/list?session="+sessionID+"&path="+remoteDir)
	if err != nil {
		t.Fatalf("list after disconnect: %v", err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("stale session should be 404, got %d", res.StatusCode)
	}
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

func writeFile(t *testing.T, name, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(name), 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(name), err)
	}
	if err := os.WriteFile(name, []byte(strings.TrimLeft(content, "\n")), 0o600); err != nil {
		t.Fatalf("write %s: %v", name, err)
	}
}

func newKeyPair(t *testing.T) (ssh.Signer, ssh.PublicKey) {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatalf("signer: %v", err)
	}
	return signer, signer.PublicKey()
}

// newUserKey returns a public key plus an OpenSSH-encoded private key, which is
// what the backend loads from IdentityFile.
func newUserKey(t *testing.T) (ssh.PublicKey, []byte) {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatalf("signer: %v", err)
	}
	block, err := ssh.MarshalPrivateKey(priv, "")
	if err != nil {
		t.Fatalf("marshal private key: %v", err)
	}
	return signer.PublicKey(), pem.EncodeToMemory(block)
}

func startTestSSHServer(t *testing.T, authorized ssh.PublicKey) string {
	t.Helper()
	hostSigner, _ := newKeyPair(t)

	serverCfg := &ssh.ServerConfig{
		PublicKeyCallback: func(_ ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if bytes.Equal(key.Marshal(), authorized.Marshal()) {
				return nil, nil
			}
			return nil, fmt.Errorf("unknown public key")
		},
	}
	serverCfg.AddHostKey(hostSigner)

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	t.Cleanup(func() { listener.Close() })

	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go serveTestSSHConn(conn, serverCfg)
		}
	}()

	return listener.Addr().String()
}

func serveTestSSHConn(conn net.Conn, cfg *ssh.ServerConfig) {
	defer conn.Close()
	serverConn, channels, requests, err := ssh.NewServerConn(conn, cfg)
	if err != nil {
		return
	}
	defer serverConn.Close()
	go ssh.DiscardRequests(requests)

	for newChannel := range channels {
		if newChannel.ChannelType() != "session" {
			_ = newChannel.Reject(ssh.UnknownChannelType, "only session channels are supported")
			continue
		}
		channel, channelRequests, err := newChannel.Accept()
		if err != nil {
			continue
		}
		go func() {
			defer channel.Close()
			for req := range channelRequests {
				if req.Type == "subsystem" && len(req.Payload) >= 4 && string(req.Payload[4:]) == "sftp" {
					_ = req.Reply(true, nil)
					server, err := sftp.NewServer(channel)
					if err != nil {
						return
					}
					_ = server.Serve()
					_ = server.Close()
					return
				}
				_ = req.Reply(false, nil)
			}
		}()
	}
}

func callJSON(t *testing.T, client *http.Client, base, method, url string, body any) map[string]any {
	t.Helper()
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(encoded)
	}
	req, err := http.NewRequest(method, base+url, reader)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	req.Header.Set("X-Auth-Token", "test-token")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		t.Fatalf("%s %s returned %d: %s", method, url, res.StatusCode, raw)
	}
	out := map[string]any{}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatalf("%s %s returned invalid JSON: %s", method, url, raw)
		}
	}
	return out
}

func authedGet(client *http.Client, url string) (*http.Response, error) {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Auth-Token", "test-token")
	return client.Do(req)
}

func rawPut(t *testing.T, client *http.Client, url, body string) *http.Response {
	t.Helper()
	req, err := http.NewRequest("PUT", url, strings.NewReader(body))
	if err != nil {
		t.Fatalf("new put request: %v", err)
	}
	req.Header.Set("X-Auth-Token", "test-token")
	req.Header.Set("Content-Type", "text/plain; charset=utf-8")
	res, err := client.Do(req)
	if err != nil {
		t.Fatalf("PUT %s: %v", url, err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("PUT %s returned %d", url, res.StatusCode)
	}
	return res
}

func rawPost(t *testing.T, client *http.Client, url string, body []byte) *http.Response {
	t.Helper()
	req, err := http.NewRequest("POST", url, bytes.NewReader(body))
	if err != nil {
		t.Fatalf("new post request: %v", err)
	}
	req.Header.Set("X-Auth-Token", "test-token")
	res, err := client.Do(req)
	if err != nil {
		t.Fatalf("POST %s: %v", url, err)
	}
	return res
}
