package main

import (
	_ "embed"
	"encoding/json"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

//go:embed web/index.html
var uiHTML []byte

type uiState struct {
	Version      string       `json:"version"`
	Configured   bool         `json:"configured"`
	MaskedProxy  string       `json:"maskedProxy,omitempty"`
	Country      string       `json:"country,omitempty"`
	CountryLabel string       `json:"countryLabel,omitempty"`
	Timezone     string       `json:"timezone,omitempty"`
	ExpiresAt    string       `json:"expiresAt,omitempty"`
	Health       BridgeHealth `json:"health"`
}

func buildState(cfg *Config, bridge *FailClosedBridge) uiState {
	configured := cfg != nil && cfg.ProxyURL != ""
	s := uiState{
		Version:    Version,
		Configured: configured,
		Health:     bridge.Health(),
	}
	if configured {
		s.MaskedProxy = MaskProxyURL(cfg.ProxyURL)
		s.Country = cfg.Country
		s.CountryLabel = cfg.CountryLabel
		s.Timezone = cfg.Timezone
		s.ExpiresAt = cfg.ExpiresAt
	}
	return s
}

func probeExistingBridge(port int) (string, bool) {
	if port < 1024 {
		port = DefaultPort
	}
	addr := fmt.Sprintf("127.0.0.1:%d", port)
	client := &http.Client{Timeout: 800 * time.Millisecond}
	resp, err := client.Get("http://" + addr + "/__vsemkod_cage_health")
	if err != nil {
		return "", false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", false
	}
	var h BridgeHealth
	if json.NewDecoder(resp.Body).Decode(&h) != nil || !h.Running {
		return "", false
	}
	return addr, !h.Locked
}

func main() {
	launchFlag := flag.String("launch", "", "Запустить цель напрямую: claude | antigravity | chatgpt | gemini | claude-cli | codex-cli")
	pairFlag := flag.String("pair", "", "Привязать прокси по коду CAGE-XXXX-XXXX")
	shortcutsFlag := flag.Bool("install-shortcuts", false, "Установить лаунчер и создать ярлыки на рабочем столе")
	checkFlag := flag.Bool("check", false, "Проверить текущий прокси и вывести JSON")
	noBrowser := flag.Bool("no-browser", false, "Не открывать браузер автоматически")
	apiBase := flag.String("api", DefaultAPIBase, "Базовый URL API vsemkod")
	versionFlag := flag.Bool("version", false, "Показать версию")
	flag.Parse()

	if *versionFlag {
		fmt.Printf("vsemkod-cage %s\n", Version)
		return
	}

	if *pairFlag != "" {
		cfg, err := PairWithCode(*apiBase, *pairFlag)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Ошибка привязки: %v\n", err)
			os.Exit(1)
		}
		if err := SaveConfig(cfg); err != nil {
			fmt.Fprintf(os.Stderr, "Ошибка сохранения конфига: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("Прокси привязан: %s (%s, TZ=%s)\n", MaskProxyURL(cfg.ProxyURL), cfg.CountryLabel, cfg.Timezone)
		return
	}

	if *shortcutsFlag {
		res, err := CreateDesktopShortcuts()
		if err != nil {
			fmt.Fprintf(os.Stderr, "Ошибка создания ярлыков: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("Готово! Ярлыки созданы в %s: %s\n", res.DesktopDir, strings.Join(res.Created, ", "))
		return
	}

	cfg, err := LoadConfig()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Ошибка чтения конфига: %v\n", err)
		os.Exit(1)
	}

	bridge := NewFailClosedBridge()
	if cfg.ProxyURL != "" {
		_ = bridge.SetUpstream(cfg.ProxyURL)
	}

	if *checkFlag {
		if cfg.ProxyURL == "" {
			fmt.Fprintln(os.Stderr, "Прокси ещё не настроен.")
			os.Exit(1)
		}
		h, verifyErr := bridge.VerifyUpstream()
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(h)
		if verifyErr != nil {
			os.Exit(1)
		}
		return
	}

	// Headless single-target launch mode (invoked by Desktop shortcuts!).
	if *launchFlag != "" {
		if cfg.ProxyURL == "" {
			// If not configured yet, open the setup panel so user can paste their CAGE code.
			runControlPanel(cfg, bridge, *apiBase, false)
			return
		}
		// Reuse existing running Kill-Switch daemon if healthy, otherwise run our own bridge for the lifetime of the app.
		if existingAddr, healthy := probeExistingBridge(cfg.BridgePort); existingAddr != "" && healthy {
			if _, err := LaunchIsolated(*launchFlag, existingAddr, cfg); err != nil {
				fmt.Fprintf(os.Stderr, "Ошибка запуска %s: %v\n", *launchFlag, err)
				os.Exit(1)
			}
			return
		}
		addr, err := bridge.Start(cfg.BridgePort)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Ошибка запуска Kill-Switch моста: %v\n", err)
			os.Exit(1)
		}
		defer bridge.Stop()

		if _, err := bridge.VerifyUpstream(); err != nil {
			fmt.Fprintf(os.Stderr, "Kill-Switch заблокировал запуск: %v\n", err)
			os.Exit(1)
		}
		bridge.StartWatchdog(45 * time.Second)

		cmd, err := LaunchIsolated(*launchFlag, addr, cfg)
		if err != nil {
			fmt.Fprintf(os.Stderr, "Ошибка запуска %s: %v\n", *launchFlag, err)
			os.Exit(1)
		}
		// Keep Fail-Closed bridge alive until the isolated window/process exits or OS sends signal.
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
		doneCh := make(chan error, 1)
		go func() { doneCh <- cmd.Wait() }()
		select {
		case <-doneCh:
		case <-sigCh:
		}
		return
	}

	runControlPanel(cfg, bridge, *apiBase, *noBrowser)
}

func runControlPanel(cfg *Config, bridge *FailClosedBridge, apiBase string, noBrowser bool) {
	if _, err := bridge.Start(cfg.BridgePort); err != nil {
		fmt.Fprintf(os.Stderr, "Ошибка запуска моста: %v\n", err)
		os.Exit(1)
	}
	defer bridge.Stop()

	if cfg.ProxyURL != "" {
		go func() {
			_, _ = bridge.VerifyUpstream()
			bridge.StartWatchdog(45 * time.Second)
		}()
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(uiHTML)
	})
	mux.HandleFunc("/api/status", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, buildState(cfg, bridge))
	})
	mux.HandleFunc("/api/pair", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
			return
		}
		var req struct {
			Code string `json:"code"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "неверный JSON"})
			return
		}
		newCfg, err := PairWithCode(apiBase, req.Code)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		if err := SaveConfig(newCfg); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		*cfg = *newCfg
		_ = bridge.SetUpstream(cfg.ProxyURL)
		_, verifyErr := bridge.VerifyUpstream()
		bridge.StartWatchdog(45 * time.Second)
		if verifyErr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": verifyErr.Error(), "state": buildState(cfg, bridge)})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "state": buildState(cfg, bridge)})
	})
	mux.HandleFunc("/api/manual", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
			return
		}
		var req struct {
			ProxyURL string `json:"proxyUrl"`
			Country  string `json:"country"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "неверный JSON"})
			return
		}
		norm, err := NormalizeProxyURL(req.ProxyURL)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		cc := strings.ToUpper(strings.TrimSpace(req.Country))
		if cc == "" {
			cc = "NL"
		}
		cfg.ProxyURL = norm
		cfg.Country = cc
		cfg.CountryLabel = cc
		cfg.Timezone = timezoneForCountry(cc)
		cfg.Locale = "en-US"
		if err := SaveConfig(cfg); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = bridge.SetUpstream(cfg.ProxyURL)
		_, verifyErr := bridge.VerifyUpstream()
		bridge.StartWatchdog(45 * time.Second)
		warn := ""
		if verifyErr != nil {
			warn = "Прокси сохранён, но Kill-Switch заблокировал выход: " + verifyErr.Error()
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "warning": warn, "state": buildState(cfg, bridge)})
	})
	mux.HandleFunc("/api/verify", func(w http.ResponseWriter, r *http.Request) {
		if cfg.ProxyURL == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "сначала привяжите прокси"})
			return
		}
		_ = bridge.SetUpstream(cfg.ProxyURL)
		_, verifyErr := bridge.VerifyUpstream()
		if verifyErr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": verifyErr.Error(), "state": buildState(cfg, bridge)})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "state": buildState(cfg, bridge)})
	})
	mux.HandleFunc("/api/launch", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Target string `json:"target"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "неверный JSON"})
			return
		}
		if cfg.ProxyURL == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "сначала привяжите личный ISP-прокси"})
			return
		}
		if bridge.Health().Locked {
			if _, err := bridge.VerifyUpstream(); err != nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Kill-Switch заблокировал запуск: " + err.Error()})
				return
			}
		}
		if _, err := LaunchIsolated(req.Target, bridge.Addr(), cfg); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	mux.HandleFunc("/api/shortcuts", func(w http.ResponseWriter, r *http.Request) {
		res, err := CreateDesktopShortcuts()
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "result": res})
	})
	mux.HandleFunc("/api/traces", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "report": CleanClaudeTraces()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "report": ScanClaudeTraces()})
	})

	uiLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Fprintf(os.Stderr, "Ошибка запуска UI: %v\n", err)
		os.Exit(1)
	}
	uiURL := "http://" + uiLn.Addr().String()
	fmt.Printf("vsemkod-cage %s запущен!\n", Version)
	fmt.Printf("Панель управления: %s\n", uiURL)
	fmt.Printf("Kill-Switch мост:  http://%s\n", bridge.Addr())
	if !noBrowser {
		OpenDefaultBrowser(uiURL)
	}

	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		_ = srv.Serve(uiLn)
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	<-sigCh
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
