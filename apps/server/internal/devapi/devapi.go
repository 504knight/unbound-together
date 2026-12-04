// Package devapi is a development-only HTTP endpoint that records campaign events, standing
// in for server-coordinated battles until Phase 4. It is mounted only when UT_DEV_EVENTS=1,
// and it answers only direct loopback callers.
package devapi

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"

	"unbound-together/server/internal/campaign"
	"unbound-together/server/internal/room"
)

// Path is where the handler is mounted.
const Path = "/dev/campaign/events"

// EmitFunc records an event (Gateway.Emit).
type EmitFunc func(ctx context.Context, roomCode, eventID, recipeID string) (campaign.Event, bool, error)

type request struct {
	InviteCode string `json:"invite_code"`
	EventID    string `json:"event_id"`
	RecipeID   string `json:"recipe_id"`
}

// Handler serves POST {"invite_code","event_id","recipe_id"} → {"version","created"}.
func Handler(emit EmitFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !loopback(r) {
			http.NotFound(w, r)
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		var req request
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil || req.InviteCode == "" || req.EventID == "" {
			http.Error(w, "want JSON {invite_code, event_id, recipe_id}", http.StatusBadRequest)
			return
		}
		e, created, err := emit(r.Context(), req.InviteCode, req.EventID, req.RecipeID)
		switch {
		case errors.Is(err, campaign.ErrUnknownRecipe):
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		case errors.Is(err, room.ErrNotFound):
			http.Error(w, err.Error(), http.StatusNotFound)
			return
		case err != nil:
			http.Error(w, "could not record the event", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"version": e.Version, "created": created})
	})
}

// loopback is true for a direct caller on this machine. A request that came through a
// proxy (which may itself connect from loopback) is refused.
func loopback(r *http.Request) bool {
	if r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("Forwarded") != "" {
		return false
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
