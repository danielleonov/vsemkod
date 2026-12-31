package main

import (
	_ "embed"
	"encoding/json"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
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

func ensureBackgroundDaemon(binPath string, port int) (string, error) {
	if addr, healthy := probeExistingBridge(port); addr != "" && healthy {
		return addr, nil
	}
	if binPath == "" {
		binPath, _ = os.Executable()
	}
	cmd := exec.Command(binPath, "--daemon")
	if err := cmd.Start(); err != nil {
		return "", err
	}
	// Release child so the Kill-Switch daemon keeps running cleanly across all launched windows.
	if cmd.Process != nil {
		_ = cmd.Process.Release()
	}
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		if addr, healthy := probeExistingBridge(port); addr != "" && healthy {
			return addr, nil
		}
		time.Sleep(250 * time.Millisecond)
	}
	if addr, _ := probeExistingBridge(port); addr != "" {
		return addr, nil
	}
	return "", fmt.Errorf("не удалось запустить фоновый Kill-Switch мост")
}

func main() {
	launchFlag := flag.String("launch", "", "Запустить цель напрямую: claude | antigravity | chatgpt | browser | gemini | claude-cli | codex-cli")
	daemonFlag := flag.Bool("daemon", false, "Запустить только фоновый Kill-Switch мост на 127.0.0.1")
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

	// Background Fail-Closed Kill-Switch daemon mode (serves all desktop shortcuts cleanly).
	if *daemonFlag {
		if existingAddr, _ := probeExistingBridge(cfg.BridgePort); existingAddr != "" {
			return
		}
		bridge := NewFailClosedBridge()
		if cfg.ProxyURL != "" {
			_ = bridge.SetUpstream(cfg.ProxyURL)
		}
		if _, err := bridge.Start(cfg.BridgePort); err != nil {
			os.Exit(1)
		}
		defer bridge.Stop()
		if cfg.ProxyURL != "" {
			_, _ = bridge.VerifyUpstream()
			bridge.StartWatchdog(45 * time.Second)
		}
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
		<-sigCh
		return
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
			runControlPanel(cfg, bridge, *apiBase, false)
			return
		}
		// Ensure shared background Kill-Switch daemon is running and healthy so closing one window never drops another.
		exe, _ := os.Executable()
		if daemonAddr, err := ensureBackgroundDaemon(exe, cfg.BridgePort); err == nil && daemonAddr != "" {
			if _, err := LaunchIsolated(*launchFlag, daemonAddr, cfg); err != nil {
				fmt.Fprintf(os.Stderr, "Ошибка запуска %s: %v\n", *launchFlag, err)
				os.Exit(1)
			}
			return
		}
		// Fallback: run bridge in-process for the lifetime of this launched app.
		addr, err := bridge.Start(cfg.BridgePort)
		if err != nil {
			os.Exit(1)
		}
		defer bridge.Stop()
		if _, err := bridge.VerifyUpstream(); err != nil {
			os.Exit(1)
		}
		bridge.StartWatchdog(45 * time.Second)
		cmd, err := LaunchIsolated(*launchFlag, addr, cfg)
		if err != nil {
			os.Exit(1)
		}
		_ = cmd.Wait()
		return
	}

	runControlPanel(cfg, bridge, *apiBase, *noBrowser)
}

func runControlPanel(cfg *Config, bridge *FailClosedBridge, apiBase string, noBrowser bool) {
	// Keep UI's internal verification bridge on an ephemeral port so the real DefaultPort (17890)
	// belongs exclusively to the persistent detached Kill-Switch daemon.
	if _, err := bridge.Start(0); err != nil {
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
	// All-in-one 1-click setup: pair/save proxy -> verify IP & Kill-Switch -> clean old Claude traces -> install shortcuts!
	mux.HandleFunc("/api/setup", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
			return
		}
		var req struct {
			Code        string `json:"code"`
			ProxyURL    string `json:"proxyUrl"`
			Country     string `json:"country"`
			CleanTraces bool   `json:"cleanTraces"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "неверный JSON"})
			return
		}
		var newCfg *Config
		var err error
		if strings.TrimSpace(req.Code) != "" {
			newCfg, err = PairWithCode(apiBase, req.Code)
			if err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
				return
			}
		} else {
			norm, nerr := NormalizeProxyURL(req.ProxyURL)
			if nerr != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": nerr.Error()})
				return
			}
			cc := strings.ToUpper(strings.TrimSpace(req.Country))
			if cc == "" {
				cc = "NL"
			}
			newCfg = &Config{
				ProxyURL:     norm,
				Country:      cc,
				CountryLabel: cc,
				Timezone:     timezoneForCountry(cc),
				Locale:       "en-US",
				BridgePort:   cfg.BridgePort,
			}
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
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Kill-Switch заблокировал прокси: " + verifyErr.Error(), "state": buildState(cfg, bridge)})
			return
		}

		var cleanedCount int
		if req.CleanTraces {
			rep := CleanClaudeTraces()
			cleanedCount = len(rep.Removed)
		}

		scRes, scErr := CreateDesktopShortcuts()
		// Start detached Kill-Switch daemon immediately so desktop shortcuts work even after closing this window.
		if scRes != nil && scRes.InstalledBinary != "" {
			_, _ = ensureBackgroundDaemon(scRes.InstalledBinary, cfg.BridgePort)
		} else if installed, ierr := InstallSelf(); ierr == nil {
			_, _ = ensureBackgroundDaemon(installed, cfg.BridgePort)
		}
		parts := []string{"Прокси подключён и проверен"}
		if req.CleanTraces {
			if cleanedCount > 0 {
				parts = append(parts, fmt.Sprintf("очищено старых следов Claude: %d", cleanedCount))
			} else {
				parts = append(parts, "старых следов Claude не найдено")
			}
		}
		if scErr == nil && scRes != nil {
			parts = append(parts, "на рабочем столе созданы ярлыки Claude, Antigravity, ChatGPT и Браузер")
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"summary": "Готово! " + strings.Join(parts, " · ") + ".",
			"state":   buildState(cfg, bridge),
		})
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
		// Start detached Kill-Switch daemon if not already running so user can safely close this setup window!
		launchAddr := bridge.Addr()
		if installed, ierr := InstallSelf(); ierr == nil {
			if dAddr, derr := ensureBackgroundDaemon(installed, cfg.BridgePort); derr == nil && dAddr != "" {
				launchAddr = dAddr
			}
		}
		if _, err := LaunchIsolated(req.Target, launchAddr, cfg); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})

	uiLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		os.Exit(1)
	}
	uiURL := "http://" + uiLn.Addr().String()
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
