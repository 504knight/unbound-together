// Package web serves the static SvelteKit build with the headers the in-browser
// emulator needs. It never serves or accepts ROM files.
package web

import (
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
)

func init() {
	// Not every OS mime table knows these; wasm streaming compilation requires the first.
	_ = mime.AddExtensionType(".wasm", "application/wasm")
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json")
}

// NewHandler serves site (the SPA build output). Paths without a file extension
// that don't match a file fall back to index.html so client-side routes work.
func NewHandler(site fs.FS) http.Handler {
	files := http.FileServerFS(site)
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write([]byte("ok"))
	})

	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if name == "" || name == "index.html" {
			serveIndex(w, r, site)
			return
		}
		if _, err := fs.Stat(site, name); err != nil {
			if path.Ext(name) == "" {
				serveIndex(w, r, site)
				return
			}
			http.NotFound(w, r)
			return
		}
		if strings.HasPrefix(name, "_app/immutable/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		files.ServeHTTP(w, r)
	})

	return isolate(mux)
}

func serveIndex(w http.ResponseWriter, r *http.Request, site fs.FS) {
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeFileFS(w, r, site, "index.html")
}

// isolate adds cross-origin isolation (required for SharedArrayBuffer, which the
// threaded mGBA core uses) plus basic hardening to every response.
func isolate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Embedder-Policy", "require-corp")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}
