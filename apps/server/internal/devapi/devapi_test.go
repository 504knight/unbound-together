package devapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"unbound-together/server/internal/campaign"
	"unbound-together/server/internal/room"
)

type call struct{ code, eventID, recipeID string }

func handler(calls *[]call) http.Handler {
	return Handler(func(_ context.Context, code, eventID, recipeID string) (campaign.Event, bool, error) {
		*calls = append(*calls, call{code, eventID, recipeID})
		switch {
		case code == "NOPE00":
			return campaign.Event{}, false, room.ErrNotFound
		case !campaign.KnownRecipes[recipeID]:
			return campaign.Event{}, false, campaign.ErrUnknownRecipe
		}
		return campaign.Event{Version: 3, EventID: eventID, RecipeID: recipeID}, true, nil
	})
}

func post(h http.Handler, remote, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/dev/campaign/events", strings.NewReader(body))
	req.RemoteAddr = remote
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

const body = `{"invite_code":"ABCDEF","event_id":"gym:1","recipe_id":"gym-1"}`

func TestEmitsFromLoopback(t *testing.T) {
	var calls []call
	rec := post(handler(&calls), "127.0.0.1:5000", body)
	var got struct {
		Version uint64 `json:"version"`
		Created bool   `json:"created"`
	}
	json.Unmarshal(rec.Body.Bytes(), &got)
	if rec.Code != http.StatusOK || got.Version != 3 || !got.Created || len(calls) != 1 || calls[0] != (call{"ABCDEF", "gym:1", "gym-1"}) {
		t.Fatalf("status %d body %s calls %v", rec.Code, rec.Body, calls)
	}
}

func TestNonLoopbackOrProxiedCallersGetNotFound(t *testing.T) {
	var calls []call
	h := handler(&calls)
	if rec := post(h, "192.0.2.7:5000", body); rec.Code != http.StatusNotFound {
		t.Fatalf("LAN caller: status %d", rec.Code)
	}
	req := httptest.NewRequest(http.MethodPost, "/dev/campaign/events", strings.NewReader(body))
	req.RemoteAddr = "127.0.0.1:5000"
	req.Header.Set("X-Forwarded-For", "203.0.113.9")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound || len(calls) != 0 {
		t.Fatalf("proxied caller: status %d, calls %v", rec.Code, calls)
	}
}

func TestBadInputs(t *testing.T) {
	var calls []call
	h := handler(&calls)
	for _, c := range []struct {
		body string
		want int
	}{
		{`{"invite_code":"ABCDEF","event_id":"gym:9","recipe_id":"gym-9"}`, http.StatusBadRequest},
		{`{"invite_code":"NOPE00","event_id":"gym:1","recipe_id":"gym-1"}`, http.StatusNotFound},
		{`{"invite_code":"ABCDEF","event_id":"","recipe_id":"gym-1"}`, http.StatusBadRequest},
		{`not json`, http.StatusBadRequest},
	} {
		if rec := post(h, "[::1]:5000", c.body); rec.Code != c.want {
			t.Errorf("%s: status %d, want %d", c.body, rec.Code, c.want)
		}
	}
}
