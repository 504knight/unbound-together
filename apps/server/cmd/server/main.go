// Command server hosts the Unbound Together web app and its WebSocket API (/ws).
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"crypto/rand"
	"strings"

	"unbound-together/server/internal/battle"
	"unbound-together/server/internal/campaign"
	"unbound-together/server/internal/db"
	"unbound-together/server/internal/devapi"
	"unbound-together/server/internal/gateway"
	"unbound-together/server/internal/room"
	"unbound-together/server/internal/session"
	"unbound-together/server/internal/users"
	"unbound-together/server/internal/web"
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := run(log); err != nil {
		log.Error("server stopped", "err", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	addr := ":" + env("PORT", "8080")
	webDir := env("WEB_DIR", "../web/build")
	if _, err := os.Stat(webDir + "/index.html"); err != nil {
		return errors.New("WEB_DIR has no index.html (build the web app first): " + webDir)
	}

	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		return errors.New("DATABASE_URL is not set (local: docker compose up -d db, then postgres://ut:ut@127.0.0.1:5433/ut?sslmode=disable)")
	}
	startCtx, cancelStart := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancelStart()
	pool, err := db.Open(startCtx, dbURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := db.Migrate(startCtx, pool); err != nil {
		return err
	}

	// Players, rooms and campaigns live in Postgres; sessions and presence in memory.
	gw := gateway.New(log, users.NewStore(pool), session.NewStore(time.Now), room.New(pool, time.Now, rand.Reader), campaign.NewLog(pool), battle.NewStore(pool), time.Now, splitList(os.Getenv("WS_ORIGINS")))
	mux := http.NewServeMux()
	mux.Handle("/ws", gw)
	if os.Getenv("UT_DEV_ANY_TRAINER") == "1" {
		battle.AllowAnyTrainer = true
		log.Warn("UT_DEV_ANY_TRAINER=1: any trainer may be fought together (dev only)")
	}
	if os.Getenv("UT_DEV_EVENTS") == "1" {
		// Development only: lets a local script record campaign events until Phase 4's
		// battles do. Never set this in production.
		log.Warn("dev campaign emitter enabled", "path", devapi.Path)
		mux.Handle(devapi.Path, devapi.Handler(gw.Emit))
	}
	mux.Handle("/", web.NewHandler(os.DirFS(webDir)))

	srv := &http.Server{
		Addr:              addr,
		Handler:           logRequests(log, mux),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		t := time.NewTicker(30 * time.Second)
		defer t.Stop()
		battles := time.NewTicker(time.Second) // battle timeouts and grace periods
		defer battles.Stop()
		for {
			select {
			case <-battles.C:
				gw.TickBattles(ctx)
			case <-t.C:
				gw.Sweep()
			case <-ctx.Done():
				return
			}
		}
	}()
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()

	// Optional TLS for testing on a phone over the LAN: browsers only allow
	// cross-origin isolation (and so the emulator) in a secure context.
	cert, key := os.Getenv("TLS_CERT"), os.Getenv("TLS_KEY")
	log.Info("listening", "addr", addr, "web_dir", webDir, "tls", cert != "")
	if cert != "" {
		err = srv.ListenAndServeTLS(cert, key)
	} else {
		err = srv.ListenAndServe()
	}
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

// Unwrap exposes the original writer, e.g. so WebSocket upgrades can hijack the connection.
func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

func logRequests(log *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		log.Info("request", "method", r.Method, "path", r.URL.Path, "status", rec.status,
			"ms", time.Since(start).Milliseconds())
	})
}

// splitList parses a comma-separated env value, e.g. WS_ORIGINS="192.168.1.20:8443".
func splitList(v string) []string {
	var out []string
	for _, p := range strings.Split(v, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
