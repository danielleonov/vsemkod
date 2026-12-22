package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

type CleanupReport struct {
	Found   []string `json:"found"`
	Removed []string `json:"removed"`
	Errors  []string `json:"errors,omitempty"`
}

func claudeTracePaths() []string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return nil
	}
	paths := []string{
		filepath.Join(home, ".claude"),
		filepath.Join(home, ".claude.json"),
		filepath.Join(home, ".claude.json.backup"),
	}
	switch runtime.GOOS {
	case "darwin":
		paths = append(paths,
			filepath.Join(home, "Library", "Application Support", "Claude"),
			filepath.Join(home, "Library", "Caches", "com.anthropic.claudefordesktop"),
		)
	case "windows":
		if appData := os.Getenv("APPDATA"); appData != "" {
			paths = append(paths, filepath.Join(appData, "Claude"))
		}
		if localApp := os.Getenv("LOCALAPPDATA"); localApp != "" {
			paths = append(paths, filepath.Join(localApp, "AnthropicClaude"))
		}
	}
	return paths
}

func hasMacKeychainClaude() bool {
	if runtime.GOOS != "darwin" {
		return false
	}
	cmd := exec.Command("security", "find-generic-password", "-s", "Claude Code-credentials")
	return cmd.Run() == nil
}

func ScanClaudeTraces() CleanupReport {
	rep := CleanupReport{Found: []string{}, Removed: []string{}}
	for _, p := range claudeTracePaths() {
		if _, err := os.Stat(p); err == nil {
			rep.Found = append(rep.Found, p)
		}
	}
	if hasMacKeychainClaude() {
		rep.Found = append(rep.Found, "macOS Keychain: Claude Code-credentials")
	}
	return rep
}

func CleanClaudeTraces() CleanupReport {
	rep := CleanupReport{Found: []string{}, Removed: []string{}}
	for _, p := range claudeTracePaths() {
		if _, err := os.Stat(p); err != nil {
			continue
		}
		rep.Found = append(rep.Found, p)
		if err := os.RemoveAll(p); err != nil {
			rep.Errors = append(rep.Errors, p+": "+err.Error())
		} else {
			rep.Removed = append(rep.Removed, p)
		}
	}
	if hasMacKeychainClaude() {
		label := "macOS Keychain: Claude Code-credentials"
		rep.Found = append(rep.Found, label)
		// Delete up to 5 matching keychain entries if multiple accounts existed.
		deletedAny := false
		for i := 0; i < 5; i++ {
			out, err := exec.Command("security", "delete-generic-password", "-s", "Claude Code-credentials").CombinedOutput()
			if err != nil {
				if !deletedAny {
					rep.Errors = append(rep.Errors, label+": "+strings.TrimSpace(string(out)))
				}
				break
			}
			deletedAny = true
		}
		if deletedAny {
			rep.Removed = append(rep.Removed, label)
		}
	}
	return rep
}
