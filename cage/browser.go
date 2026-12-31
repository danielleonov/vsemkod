package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

type LaunchTarget struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Subtitle string `json:"subtitle"`
	URL      string `json:"url"`
	Kind     string `json:"kind"` // "web" or "cli"
	Command  string `json:"command,omitempty"`
}

var LaunchTargets = []LaunchTarget{
	{
		ID:       "claude",
		Title:    "Claude",
		Subtitle: "claude.ai в изолированном окне без VPN",
		URL:      "https://claude.ai",
		Kind:     "web",
	},
	{
		ID:       "antigravity",
		Title:    "Antigravity",
		Subtitle: "Google Antigravity (веб) в чистом профиле",
		URL:      "https://antigravity.google",
		Kind:     "web",
	},
	{
		ID:       "antigravity-ide",
		Title:    "Antigravity IDE",
		Subtitle: "Установленное приложение Antigravity через Kill-Switch",
		Kind:     "ide",
	},
	{
		ID:       "chatgpt",
		Title:    "ChatGPT",
		Subtitle: "chatgpt.com + Codex без утечек РФ IP",
		URL:      "https://chatgpt.com",
		Kind:     "web",
	},
	{
		ID:       "browser",
		Title:    "Браузер",
		Subtitle: "Полноценный браузер с Kill-Switch того же региона",
		Kind:     "browser",
	},
	{
		ID:       "gemini",
		Title:    "Gemini",
		Subtitle: "gemini.google.com в чистом профиле",
		URL:      "https://gemini.google.com",
		Kind:     "web",
	},
	{
		ID:       "claude-cli",
		Title:    "Claude Code CLI",
		Subtitle: "Терминал с Kill-Switch прокси + CLAUDE_CONFIG_DIR",
		Kind:     "cli",
		Command:  "claude",
	},
	{
		ID:       "codex-cli",
		Title:    "Codex CLI",
		Subtitle: "Терминал с Kill-Switch прокси + CODEX_HOME",
		Kind:     "cli",
		Command:  "codex",
	},
}

func FindTarget(id string) *LaunchTarget {
	low := strings.ToLower(strings.TrimSpace(id))
	for i := range LaunchTargets {
		if LaunchTargets[i].ID == low {
			return &LaunchTargets[i]
		}
	}
	return nil
}

func FindChromium() (string, error) {
	var candidates []string
	switch runtime.GOOS {
	case "windows":
		pf := os.Getenv("ProgramFiles")
		pf86 := os.Getenv("ProgramFiles(x86)")
		localApp := os.Getenv("LOCALAPPDATA")
		candidates = []string{
			filepath.Join(pf, "Google", "Chrome", "Application", "chrome.exe"),
			filepath.Join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
			filepath.Join(localApp, "Google", "Chrome", "Application", "chrome.exe"),
			filepath.Join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
			filepath.Join(localApp, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
			filepath.Join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
			filepath.Join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
		}
	case "darwin":
		home, _ := os.UserHomeDir()
		candidates = []string{
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			filepath.Join(home, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
			"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
			"/Applications/Chromium.app/Contents/MacOS/Chromium",
		}
	default:
		for _, bin := range []string{"google-chrome", "chromium", "chromium-browser", "brave-browser", "microsoft-edge"} {
			if p, err := exec.LookPath(bin); err == nil {
				return p, nil
			}
		}
	}

	for _, c := range candidates {
		if c == "" {
			continue
		}
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c, nil
		}
	}
	return "", errors.New("не найден Chrome, Edge или Brave — установите Google Chrome или Edge")
}

func FindAntigravityIDE() (string, error) {
	var candidates []string
	switch runtime.GOOS {
	case "windows":
		localApp := os.Getenv("LOCALAPPDATA")
		pf := os.Getenv("ProgramFiles")
		candidates = []string{
			filepath.Join(localApp, "Programs", "Antigravity", "Antigravity.exe"),
			filepath.Join(pf, "Antigravity", "Antigravity.exe"),
		}
	case "darwin":
		home, _ := os.UserHomeDir()
		candidates = []string{
			"/Applications/Antigravity.app/Contents/MacOS/Antigravity",
			filepath.Join(home, "Applications", "Antigravity.app", "Contents", "MacOS", "Antigravity"),
			"/Applications/Antigravity.app/Contents/MacOS/Electron",
		}
	default:
		if p, err := exec.LookPath("antigravity"); err == nil {
			return p, nil
		}
	}
	for _, c := range candidates {
		if c == "" {
			continue
		}
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c, nil
		}
	}
	return "", errors.New("приложение Antigravity IDE не найдено — установите его с antigravity.google или откройте веб-версию")
}

// PrepareIsolatedProfile ensures WebRTC non-proxied UDP leak protection is written
// into the isolated Chromium profile while preserving existing cookies and login sessions.
func PrepareIsolatedProfile(profileDir string) error {
	defaultDir := filepath.Join(profileDir, "Default")
	if err := os.MkdirAll(defaultDir, 0700); err != nil {
		return err
	}
	prefsPath := filepath.Join(defaultDir, "Preferences")
	prefs := map[string]any{}
	if raw, err := os.ReadFile(prefsPath); err == nil {
		_ = json.Unmarshal(raw, &prefs)
	}
	webrtcCfg, _ := prefs["webrtc"].(map[string]any)
	if webrtcCfg == nil {
		webrtcCfg = map[string]any{}
	}
	webrtcCfg["ip_handling_policy"] = "disable_non_proxied_udp"
	webrtcCfg["multiple_routes_enabled"] = false
	webrtcCfg["nonproxied_udp_enabled"] = false
	prefs["webrtc"] = webrtcCfg

	out, err := json.MarshalIndent(prefs, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(prefsPath, out, 0600)
}

func buildBrowserArgs(target *LaunchTarget, profileDir, bridgeAddr, locale, goos string) []string {
	args := []string{}
	if target.Kind == "browser" {
		args = append(args, "--new-window")
	} else if target.URL != "" {
		args = append(args, "--app="+target.URL)
	}
	args = append(args,
		"--user-data-dir="+profileDir,
		"--proxy-server=http://"+bridgeAddr,
		"--proxy-bypass-list=<-loopback>",
		"--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
		"--disable-features=AsyncDns",
		"--lang="+locale,
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-background-networking",
		"--disable-sync",
	)
	if goos == "darwin" {
		args = append(args, "--use-mock-keychain")
	} else if goos == "linux" {
		args = append(args, "--password-store=basic")
	}
	return args
}

func LaunchIsolated(targetID, bridgeAddr string, cfg *Config) (*exec.Cmd, error) {
	target := FindTarget(targetID)
	if target == nil {
		return nil, fmt.Errorf("неизвестная цель запуска: %s", targetID)
	}
	if bridgeAddr == "" {
		return nil, errors.New("локальный Kill-Switch мост не запущен")
	}
	baseDir, err := AppDataDir()
	if err != nil {
		return nil, err
	}
	tz := "Europe/Amsterdam"
	locale := "en-US"
	if cfg != nil {
		if cfg.Timezone != "" {
			tz = cfg.Timezone
		}
		if cfg.Locale != "" {
			locale = cfg.Locale
		}
	}

	if target.Kind == "cli" {
		return launchIsolatedCLI(target, bridgeAddr, baseDir, tz)
	}

	// Smart Antigravity launch: if native Antigravity IDE is installed, launch it behind Kill-Switch;
	// otherwise fall back seamlessly to the isolated web window.
	if target.ID == "antigravity" || target.Kind == "ide" {
		if ideBin, err := FindAntigravityIDE(); err == nil {
			profileDir := filepath.Join(baseDir, "profiles", "antigravity-ide")
			if err := os.MkdirAll(profileDir, 0700); err != nil {
				return nil, err
			}
			args := []string{
				"--user-data-dir=" + profileDir,
				"--proxy-server=http://" + bridgeAddr,
				"--proxy-bypass-list=<-loopback>",
				"--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
				"--disable-features=AsyncDns",
			}
			if runtime.GOOS == "darwin" {
				args = append(args, "--use-mock-keychain")
			}
			cmd := exec.Command(ideBin, args...)
			cmd.Env = append(os.Environ(),
				"TZ="+tz,
				"HTTP_PROXY=http://"+bridgeAddr,
				"HTTPS_PROXY=http://"+bridgeAddr,
				"ALL_PROXY=http://"+bridgeAddr,
				"NO_PROXY=127.0.0.1,localhost",
			)
			if err := cmd.Start(); err != nil {
				return nil, fmt.Errorf("не удалось запустить Antigravity IDE: %w", err)
			}
			return cmd, nil
		} else if target.Kind == "ide" {
			return nil, err
		}
	}

	browserBin, err := FindChromium()
	if err != nil {
		return nil, err
	}
	profileDir := filepath.Join(baseDir, "profiles", target.ID)
	if err := PrepareIsolatedProfile(profileDir); err != nil {
		return nil, err
	}

	args := buildBrowserArgs(target, profileDir, bridgeAddr, locale, runtime.GOOS)

	cmd := exec.Command(browserBin, args...)
	cmd.Env = append(os.Environ(),
		"TZ="+tz,
		"HTTP_PROXY=http://"+bridgeAddr,
		"HTTPS_PROXY=http://"+bridgeAddr,
		"ALL_PROXY=http://"+bridgeAddr,
		"NO_PROXY=127.0.0.1,localhost",
	)
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("не удалось запустить браузер: %w", err)
	}
	return cmd, nil
}

func launchIsolatedCLI(target *LaunchTarget, bridgeAddr, baseDir, tz string) (*exec.Cmd, error) {
	cliProfile := filepath.Join(baseDir, "cli", target.ID)
	if err := os.MkdirAll(cliProfile, 0700); err != nil {
		return nil, err
	}
	proxyURL := "http://" + bridgeAddr
	envVars := append(os.Environ(),
		"HTTP_PROXY="+proxyURL,
		"HTTPS_PROXY="+proxyURL,
		"ALL_PROXY="+proxyURL,
		"http_proxy="+proxyURL,
		"https_proxy="+proxyURL,
		"NO_PROXY=127.0.0.1,localhost",
		"TZ="+tz,
		"CLAUDE_CONFIG_DIR="+filepath.Join(baseDir, "cli", "claude"),
		"CODEX_HOME="+filepath.Join(baseDir, "cli", "codex"),
		"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
		"DISABLE_TELEMETRY=1",
	)

	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		banner := fmt.Sprintf("echo [vsemkod-cage] Kill-Switch ACTIVE (%s) TZ=%s && echo Запуск: %s", proxyURL, tz, target.Command)
		cmd = exec.Command("cmd.exe", "/c", "start", "vsemkod-cage · "+target.Title, "cmd.exe", "/k", banner)
		cmd.Env = envVars
	case "darwin":
		script := fmt.Sprintf(
			`export HTTP_PROXY=%q HTTPS_PROXY=%q ALL_PROXY=%q NO_PROXY="127.0.0.1,localhost" TZ=%q CLAUDE_CONFIG_DIR=%q CODEX_HOME=%q CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1; clear; echo "[vsemkod-cage] Kill-Switch ACTIVE (%s) TZ=%s"; echo "Запуск: %s"; exec $SHELL -l`,
			proxyURL, proxyURL, proxyURL, tz,
			filepath.Join(baseDir, "cli", "claude"),
			filepath.Join(baseDir, "cli", "codex"),
			proxyURL, tz, target.Command,
		)
		tmpSh := filepath.Join(cliProfile, "launch.command")
		if err := os.WriteFile(tmpSh, []byte("#!/bin/bash\n"+script+"\n"), 0700); err != nil {
			return nil, err
		}
		cmd = exec.Command("open", "-a", "Terminal", tmpSh)
		cmd.Env = envVars
	default:
		cmd = exec.Command("x-terminal-emulator")
		cmd.Env = envVars
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return cmd, nil
}

func OpenDefaultBrowser(targetURL string) {
	switch runtime.GOOS {
	case "windows":
		_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", targetURL).Start()
	case "darwin":
		_ = exec.Command("open", targetURL).Start()
	default:
		_ = exec.Command("xdg-open", targetURL).Start()
	}
}
