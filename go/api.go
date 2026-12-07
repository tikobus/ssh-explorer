package main

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	previewDefaultLimit = 1 << 20 // 1 MiB
	previewMaxLimit     = 8 << 20 // 8 MiB
	maxJSONBody         = 4 << 20
)

type apiServer struct {
	cfg       *Config
	mgr       *Manager
	staticDir string
}

func newAPIServer(cfg *Config, mgr *Manager) *apiServer {
	return &apiServer{cfg: cfg, mgr: mgr}
}

type apiError struct {
	status int
	err    error
}

func (e *apiError) Error() string { return e.err.Error() }

func httpError(status int, format string, args ...any) *apiError {
	return &apiError{status: status, err: fmt.Errorf(format, args...)}
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

func (s *apiServer) routes(staticDir string) http.Handler {
	s.staticDir = staticDir
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/hosts", s.handleHosts)
	mux.HandleFunc("POST /api/hosts", s.handleHostUpsert)
	mux.HandleFunc("DELETE /api/hosts", s.handleHostDelete)

	mux.HandleFunc("GET /api/sessions", s.handleSessions)
	mux.HandleFunc("POST /api/connect", s.handleConnect)
	mux.HandleFunc("POST /api/disconnect", s.handleDisconnect)

	mux.HandleFunc("GET /api/list", s.handleList)
	mux.HandleFunc("GET /api/stat", s.handleStat)
	mux.HandleFunc("GET /api/read", s.handleRead)
	mux.HandleFunc("PUT /api/write", s.handleWrite)
	mux.HandleFunc("GET /api/download", s.handleDownload)
	mux.HandleFunc("POST /api/upload", s.handleUpload)
	mux.HandleFunc("POST /api/mkdir", s.handleMkdir)
	mux.HandleFunc("POST /api/rename", s.handleRename)
	mux.HandleFunc("POST /api/delete", s.handleDelete)

	mux.HandleFunc("GET /", s.handleStatic)

	return s.middleware(mux)
}

func (s *apiServer) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("Access-Control-Allow-Headers", "Content-Type, X-Auth-Token, X-Session-Id")
		h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		h.Set("Access-Control-Max-Age", "600")
		h.Set("X-Content-Type-Options", "nosniff")

		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}

		if strings.HasPrefix(r.URL.Path, "/api/") {
			token := r.Header.Get("X-Auth-Token")
			if token == "" {
				token = r.URL.Query().Get("token")
			}
			if subtle.ConstantTimeCompare([]byte(token), []byte(s.cfg.Token)) != 1 {
				writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid or missing auth token"})
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func (s *apiServer) respond(w http.ResponseWriter, err error, v any) {
	if err == nil {
		writeJSON(w, http.StatusOK, v)
		return
	}
	var ae *apiError
	if errors.As(err, &ae) {
		writeJSON(w, ae.status, map[string]string{"error": ae.err.Error()})
		return
	}
	writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
}

func decodeJSON(r *http.Request, v any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, maxJSONBody))
	if err := dec.Decode(v); err != nil {
		return httpError(http.StatusBadRequest, "invalid JSON body: %v", err)
	}
	return nil
}

func (s *apiServer) session(r *http.Request) (*Session, error) {
	id := r.URL.Query().Get("session")
	if id == "" {
		id = r.Header.Get("X-Session-Id")
	}
	if id == "" {
		return nil, httpError(http.StatusBadRequest, "missing session id")
	}
	sess, ok := s.mgr.Get(id)
	if !ok {
		return nil, httpError(http.StatusNotFound, "session not found or already closed")
	}
	return sess, nil
}

func cleanRemotePath(p string) string {
	if p == "" {
		return "."
	}
	cleaned := path.Clean(p)
	if cleaned == "" {
		return "/"
	}
	return cleaned
}

func validateName(name string) error {
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." {
		return httpError(http.StatusBadRequest, "invalid file name %q", name)
	}
	if strings.ContainsAny(name, "/\\") {
		return httpError(http.StatusBadRequest, "file name must not contain path separators")
	}
	return nil
}

// ---------------------------------------------------------------------------
// Meta endpoints
// ---------------------------------------------------------------------------

func (s *apiServer) handleHealth(w http.ResponseWriter, r *http.Request) {
	_, statErr := os.Stat(s.cfg.SSHConfigPath)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"version":         s.cfg.Version,
		"os":              runtime.GOOS,
		"arch":            runtime.GOARCH,
		"user":            currentUser(),
		"home":            s.cfg.Home,
		"sshDir":          s.cfg.SSHDir,
		"sshConfigPath":   s.cfg.SSHConfigPath,
		"sshConfigExists": statErr == nil,
		"knownHostsPath":  s.cfg.KnownHostsPath,
		"hostKeyMode":     s.cfg.HostKeyMode,
		"dataDir":         s.cfg.DataDir,
		"defaultUser":     currentUser(),
	})
}

func (s *apiServer) handleHosts(w http.ResponseWriter, r *http.Request) {
	hosts, cfg, warnings := s.mgr.Hosts()
	writeJSON(w, http.StatusOK, map[string]any{
		"hosts":          hosts,
		"configPath":     cfg.Path,
		"warnings":       warnings,
		"knownHostsPath": s.cfg.KnownHostsPath,
		"hostKeyMode":    s.cfg.HostKeyMode,
		"dataDir":        s.cfg.DataDir,
		"sshDir":         s.cfg.SSHDir,
		"defaultUser":    currentUser(),
	})
}

func (s *apiServer) handleHostUpsert(w http.ResponseWriter, r *http.Request) {
	var h customHost
	if err := decodeJSON(r, &h); err != nil {
		s.respond(w, err, nil)
		return
	}
	if err := validateCustomHost(h); err != nil {
		s.respond(w, httpError(http.StatusBadRequest, "%v", err), nil)
		return
	}
	if err := s.mgr.store.upsert(h); err != nil {
		s.respond(w, httpError(http.StatusInternalServerError, "save host: %v", err), nil)
		return
	}
	s.handleHosts(w, r)
}

func (s *apiServer) handleHostDelete(w http.ResponseWriter, r *http.Request) {
	alias := r.URL.Query().Get("alias")
	if alias == "" {
		s.respond(w, httpError(http.StatusBadRequest, "alias is required"), nil)
		return
	}
	if err := s.mgr.store.remove(alias); err != nil {
		s.respond(w, httpError(http.StatusInternalServerError, "delete host: %v", err), nil)
		return
	}
	s.handleHosts(w, r)
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

func (s *apiServer) handleSessions(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"sessions": s.mgr.List()})
}

func (s *apiServer) handleConnect(w http.ResponseWriter, r *http.Request) {
	var req ConnectRequest
	if err := decodeJSON(r, &req); err != nil {
		s.respond(w, err, nil)
		return
	}
	sess, err := s.mgr.Connect(req)
	if err != nil {
		s.respond(w, httpError(http.StatusBadGateway, "%v", err), nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": sess.info()})
}

func (s *apiServer) handleDisconnect(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SessionID string `json:"sessionId"`
	}
	if err := decodeJSON(r, &body); err != nil {
		s.respond(w, err, nil)
		return
	}
	if body.SessionID == "" {
		s.respond(w, httpError(http.StatusBadRequest, "sessionId is required"), nil)
		return
	}
	s.mgr.Close(body.SessionID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// ---------------------------------------------------------------------------
// Directory listing
// ---------------------------------------------------------------------------

type FileEntry struct {
	Name      string    `json:"name"`
	Path      string    `json:"path"`
	Size      int64     `json:"size"`
	ModTime   time.Time `json:"modTime"`
	Mode      string    `json:"mode"`
	Perm      uint32    `json:"perm"`
	IsDir     bool      `json:"isDir"`
	IsSymlink bool      `json:"isSymlink"`
	IsExec    bool      `json:"isExec"`
	Target    string    `json:"target,omitempty"`
}

func (s *apiServer) handleList(w http.ResponseWriter, r *http.Request) {
	sess, err := s.session(r)
	if err != nil {
		s.respond(w, err, nil)
		return
	}
	dir := cleanRemotePath(r.URL.Query().Get("path"))
	if dir == "" {
		dir = sess.Home
	}

	infos, err := sess.SFTP.ReadDir(dir)
	if err != nil {
		s.mgr.DropIfStale(sess.ID)
		s.respond(w, httpError(http.StatusBadGateway, "read directory %s: %v", dir, err), nil)
		return
	}

	entries := make([]FileEntry, 0, len(infos))
	for _, fi := range infos {
		entry := FileEntry{
			Name:    fi.Name(),
			Path:    path.Join(dir, fi.Name()),
			Size:    fi.Size(),
			ModTime: fi.ModTime(),
			Mode:    fi.Mode().String(),
			Perm:    uint32(fi.Mode().Perm()),
			IsDir:   fi.IsDir(),
			IsExec:  fi.Mode().Perm()&0o111 != 0,
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			entry.IsSymlink = true
			if target, lerr := sess.SFTP.ReadLink(entry.Path); lerr == nil {
				entry.Target = target
			}
			if st, serr := sess.SFTP.Stat(entry.Path); serr == nil {
				entry.IsDir = st.IsDir()
				if st.Size() > 0 {
					entry.Size = st.Size()
				}
			}
		}
		entries = append(entries, entry)
	}

	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"path":    dir,
		"parent":  path.Dir(dir),
		"entries": entries,
		"session": sess.info(),
	})
}

func (s *apiServer) handleStat(w http.ResponseWriter, r *http.Request) {
	sess, err := s.session(r)
	if err != nil {
		s.respond(w, err, nil)
		return
	}
	p := cleanRemotePath(r.URL.Query().Get("path"))
	fi, err := sess.SFTP.Stat(p)
	if err != nil {
		s.respond(w, httpError(http.StatusNotFound, "stat %s: %v", p, err), nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"name":    fi.Name(),
		"path":    p,
		"size":    fi.Size(),
		"modTime": fi.ModTime(),
		"mode":    fi.Mode().String(),
		"isDir":   fi.IsDir(),
	})
}

// ---------------------------------------------------------------------------
// File content (preview / simple editor)
// ---------------------------------------------------------------------------

func (s *apiServer) handleRead(w http.ResponseWriter, r *http.Request) {
	sess, err := s.session(r)
	if err != nil {
		s.respond(w, err, nil)
		return
	}
	p := cleanRemotePath(r.URL.Query().Get("path"))
	limit := previewDefaultLimit
	if v := r.URL.Query().Get("limit"); v != "" {
		if n, cerr := strconv.Atoi(v); cerr == nil && n > 0 {
			limit = min(n, previewMaxLimit)
		}
	}

	f, err := sess.SFTP.Open(p)
	if err != nil {
		s.respond(w, httpError(http.StatusBadGateway, "open %s: %v", p, err), nil)
		return
	}
	defer f.Close()

	st, err := f.Stat()
	if err != nil {
		s.respond(w, httpError(http.StatusBadGateway, "stat %s: %v", p, err), nil)
		return
	}
	if st.IsDir() {
		s.respond(w, httpError(http.StatusBadRequest, "%s is a directory", p), nil)
		return
	}

	data, err := io.ReadAll(io.LimitReader(f, int64(limit)+1))
	if err != nil {
		s.respond(w, httpError(http.StatusBadGateway, "read %s: %v", p, err), nil)
		return
	}
	truncated := len(data) > limit
	if truncated {
		data = data[:limit]
	}
	binary := isBinary(data)

	resp := map[string]any{
		"path":      p,
		"size":      st.Size(),
		"truncated": truncated,
		"binary":    binary,
		"editable":  !binary && !truncated,
		"mode":      st.Mode().String(),
		"modTime":   st.ModTime(),
	}
	if !binary {
		resp["text"] = string(data)
	}
	writeJSON(w, http.StatusOK, resp)
}

func isBinary(data []byte) bool {
	if bytes.IndexByte(data, 0) >= 0 {
		return true
	}
	if len(data) == 0 {
		return false
	}
	if utf8.Valid(data) {
		return false
	}
	// A few stray invalid bytes with everything else printable is still text.
	invalid := 0
	for len(data) > 0 {
		r, size := utf8.DecodeRune(data)
		if r == utf8.RuneError && size == 1 {
			invalid++
		}
		data = data[size:]
	}
	return invalid > 8
}

func (s *apiServer) handleWrite(w http.ResponseWriter, r *http.Request) {
	sess, err := s.session(r)
	if err != nil {
		s.respond(w, err, nil)
		return
	}
	p := cleanRemotePath(r.URL.Query().Get("path"))
	defer r.Body.Close()

	f, err := sess.SFTP.Create(p)
	if err != nil {
		s.respond(w, httpError(http.StatusBadGateway, "create %s: %v", p, err), nil)
		return
	}
	n, copyErr := io.Copy(f, r.Body)
	closeErr := f.Close()
	if copyErr != nil {
		s.respond(w, httpError(http.StatusBadGateway, "write %s: %v", p, copyErr), nil)
		return
	}
	if closeErr != nil {
		s.respond(w, httpError(http.StatusBadGateway, "close %s: %v", p, closeErr), nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": p, "size": n})
}

// ---------------------------------------------------------------------------
// Transfers
// ---------------------------------------------------------------------------

func (s *apiServer) handleDownload(w http.ResponseWriter, r *http.Request) {
	sess, err := s.session(r)
	if err != nil {
		s.respond(w, err, nil)
		return
	}
	p := cleanRemotePath(r.URL.Query().Get("path"))
	f, err := sess.SFTP.Open(p)
	if err != nil {
		s.respond(w, httpError(http.StatusBadGateway, "open %s: %v", p, err), nil)
		return
	}
	defer f.Close()

	st, err := f.Stat()
	if err != nil {
		s.respond(w, httpError(http.StatusBadGateway, "stat %s: %v", p, err), nil)
		return
	}
	if st.IsDir() {
		s.respond(w, httpError(http.StatusBadRequest, "cannot download a directory"), nil)
		return
	}

	name := path.Base(p)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(st.Size(), 10))
	w.Header().Set("Content-Disposition", contentDisposition(name))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	if _, err := io.Copy(w, f); err != nil {
		// Headers are already sent; nothing sensible left to do.
		return
	}
}

func contentDisposition(name string) string {
	ascii := strings.Map(func(r rune) rune {
		if r < 32 || r > 126 || r == '"' || r == '\\' {
			return '_'
		}
		return r
	}, name)
	return fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, ascii, url.PathEscape(name))
}

func (s *apiServer) handleUpload(w http.ResponseWriter, r *http.Request) {
	sess, err := s.session(r)
	if err != nil {
		s.respond(w, err, nil)
		return
	}
	q := r.URL.Query()
	dir := cleanRemotePath(q.Get("path"))
	name := q.Get("name")
	if name == "" {
		name = "unnamed"
	}
	if err := validateName(name); err != nil {
		s.respond(w, err, nil)
		return
	}
	dest := path.Join(dir, name)
	overwrite := q.Get("overwrite") == "1"

	if !overwrite {
		if _, serr := sess.SFTP.Lstat(dest); serr == nil {
			s.respond(w, httpError(http.StatusConflict, "%s already exists", name), nil)
			return
		}
	}

	tmp := path.Join(dir, fmt.Sprintf(".%s.sshx-%s", name, newID()[:6]))
	f, err := sess.SFTP.Create(tmp)
	if err != nil {
		s.respond(w, httpError(http.StatusBadGateway, "create %s: %v", tmp, err), nil)
		return
	}
	defer r.Body.Close()
	n, copyErr := io.Copy(f, r.Body)
	closeErr := f.Close()
	if copyErr != nil || closeErr != nil {
		_ = sess.SFTP.Remove(tmp)
		if copyErr == nil {
			copyErr = closeErr
		}
		s.respond(w, httpError(http.StatusBadGateway, "upload %s: %v", name, copyErr), nil)
		return
	}

	// Some servers refuse to rename over an existing file.
	if err := sess.SFTP.Rename(tmp, dest); err != nil {
		if overwrite {
			_ = sess.SFTP.Remove(dest)
			err = sess.SFTP.Rename(tmp, dest)
		}
		if err != nil {
			_ = sess.SFTP.Remove(tmp)
			s.respond(w, httpError(http.StatusBadGateway, "finalize %s: %v", name, err), nil)
			return
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": dest, "size": n})
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

func (s *apiServer) handleMkdir(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Session string `json:"session"`
		Path    string `json:"path"`
	}
	if err := decodeJSON(r, &body); err != nil {
		s.respond(w, err, nil)
		return
	}
	sess, ok := s.mgr.Get(body.Session)
	if !ok {
		s.respond(w, httpError(http.StatusNotFound, "session not found"), nil)
		return
	}
	target := cleanRemotePath(body.Path)
	if err := ensureRemoteDir(sess, target); err != nil {
		s.respond(w, httpError(http.StatusBadGateway, "mkdir %s: %v", target, err), nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": target})
}

func (s *apiServer) handleRename(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Session string `json:"session"`
		Path    string `json:"path"`
		NewName string `json:"newName"`
	}
	if err := decodeJSON(r, &body); err != nil {
		s.respond(w, err, nil)
		return
	}
	if err := validateName(body.NewName); err != nil {
		s.respond(w, err, nil)
		return
	}
	sess, ok := s.mgr.Get(body.Session)
	if !ok {
		s.respond(w, httpError(http.StatusNotFound, "session not found"), nil)
		return
	}
	src := cleanRemotePath(body.Path)
	dest := path.Join(path.Dir(src), body.NewName)
	if err := sess.SFTP.PosixRename(src, dest); err != nil {
		if rerr := sess.SFTP.Rename(src, dest); rerr != nil {
			s.respond(w, httpError(http.StatusBadGateway, "rename %s: %v", src, rerr), nil)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": dest})
}

func (s *apiServer) handleDelete(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Session string   `json:"session"`
		Paths   []string `json:"paths"`
	}
	if err := decodeJSON(r, &body); err != nil {
		s.respond(w, err, nil)
		return
	}
	if len(body.Paths) == 0 {
		s.respond(w, httpError(http.StatusBadRequest, "no paths given"), nil)
		return
	}
	sess, ok := s.mgr.Get(body.Session)
	if !ok {
		s.respond(w, httpError(http.StatusNotFound, "session not found"), nil)
		return
	}

	type failure struct {
		Path  string `json:"path"`
		Error string `json:"error"`
	}
	failures := []failure{}
	for _, raw := range body.Paths {
		p := cleanRemotePath(raw)
		if p == "/" || p == "." {
			failures = append(failures, failure{Path: p, Error: "refusing to delete the root directory"})
			continue
		}
		fi, err := sess.SFTP.Lstat(p)
		if err != nil {
			failures = append(failures, failure{Path: p, Error: err.Error()})
			continue
		}
		if fi.IsDir() {
			err = sess.SFTP.RemoveAll(p)
		} else {
			err = sess.SFTP.Remove(p)
		}
		if err != nil {
			failures = append(failures, failure{Path: p, Error: err.Error()})
		}
	}
	status := http.StatusOK
	if len(failures) > 0 {
		status = http.StatusMultiStatus
	}
	writeJSON(w, status, map[string]any{"ok": len(failures) == 0, "failures": failures})
}

func ensureRemoteDir(sess *Session, p string) error {
	// Try the cheap path first, then fall back to per-component creation for
	// servers that do not answer on an existing directory.
	if err := sess.SFTP.MkdirAll(p); err == nil {
		return nil
	}
	var err error
	current := ""
	for _, part := range strings.Split(p, "/") {
		if part == "" {
			continue
		}
		current += "/" + part
		if _, statErr := sess.SFTP.Stat(current); statErr == nil {
			continue
		}
		if mkErr := sess.SFTP.Mkdir(current); mkErr != nil {
			err = mkErr
		}
	}
	if err != nil {
		if _, statErr := sess.SFTP.Stat(p); statErr == nil {
			return nil
		}
		return err
	}
	return nil
}

// ---------------------------------------------------------------------------
// Static renderer (only used for browser based development)
// ---------------------------------------------------------------------------

func (s *apiServer) handleStatic(w http.ResponseWriter, r *http.Request) {
	if s.staticDir == "" {
		writeJSON(w, http.StatusOK, map[string]string{
			"error": "static serving disabled; start the Electron shell instead (or pass -static renderer)",
		})
		return
	}

	clean := path.Clean("/" + r.URL.Path)
	file := filepath.Join(s.staticDir, filepath.FromSlash(clean))
	root := filepath.Clean(s.staticDir)
	if !strings.HasPrefix(file, root) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if info, err := os.Stat(file); err == nil && info.IsDir() {
		file = filepath.Join(file, "index.html")
	}

	data, err := os.ReadFile(file)
	if err != nil {
		http.NotFound(w, r)
		return
	}

	contentType := mime.TypeByExtension(filepath.Ext(file))
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(data)
}
