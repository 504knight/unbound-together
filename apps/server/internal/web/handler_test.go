package web

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func testSite() fstest.MapFS {
	return fstest.MapFS{
		"index.html":                  {Data: []byte("<html>app</html>")},
		"_app/immutable/entry/app.js": {Data: []byte("console.log(1)")},
		"mgba.wasm":                   {Data: []byte("\x00asm")},
		"manifest.webmanifest":        {Data: []byte("{}")},
	}
}

func get(t *testing.T, h http.Handler, path string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	return rec
}

func TestEveryResponseIsCrossOriginIsolated(t *testing.T) {
	h := NewHandler(testSite())
	for _, path := range []string{"/", "/_app/immutable/entry/app.js", "/room/abc", "/missing.js"} {
		rec := get(t, h, path)
		if got := rec.Header().Get("Cross-Origin-Opener-Policy"); got != "same-origin" {
			t.Errorf("%s: COOP = %q, want same-origin", path, got)
		}
		if got := rec.Header().Get("Cross-Origin-Embedder-Policy"); got != "require-corp" {
			t.Errorf("%s: COEP = %q, want require-corp", path, got)
		}
	}
}

func TestUnknownRoutesFallBackToTheApp(t *testing.T) {
	rec := get(t, NewHandler(testSite()), "/room/abc")
	if rec.Code != http.StatusOK || rec.Body.String() != "<html>app</html>" {
		t.Fatalf("got %d %q, want 200 with index.html", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
		t.Errorf("index Cache-Control = %q, want no-cache", got)
	}
}

func TestMissingFilesAre404NotTheApp(t *testing.T) {
	if rec := get(t, NewHandler(testSite()), "/missing.js"); rec.Code != http.StatusNotFound {
		t.Fatalf("got %d, want 404", rec.Code)
	}
}

func TestHashedAssetsAreCachedForever(t *testing.T) {
	rec := get(t, NewHandler(testSite()), "/_app/immutable/entry/app.js")
	if got := rec.Header().Get("Cache-Control"); got != "public, max-age=31536000, immutable" {
		t.Errorf("Cache-Control = %q", got)
	}
}

func TestWasmIsServedWithWasmContentType(t *testing.T) {
	rec := get(t, NewHandler(testSite()), "/mgba.wasm")
	if got := rec.Header().Get("Content-Type"); got != "application/wasm" {
		t.Errorf("Content-Type = %q, want application/wasm", got)
	}
}

func TestManifestIsServedWithManifestContentType(t *testing.T) {
	rec := get(t, NewHandler(testSite()), "/manifest.webmanifest")
	if got := rec.Header().Get("Content-Type"); got != "application/manifest+json" {
		t.Errorf("Content-Type = %q, want application/manifest+json", got)
	}
}

func TestHealthz(t *testing.T) {
	if rec := get(t, NewHandler(testSite()), "/healthz"); rec.Code != http.StatusOK {
		t.Fatalf("got %d, want 200", rec.Code)
	}
}
