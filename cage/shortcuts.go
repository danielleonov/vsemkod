package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

type ShortcutResult struct {
	InstalledBinary string   `json:"installedBinary"`
	DesktopDir      string   `json:"desktopDir"`
	Created         []string `json:"created"`
}

func InstallSelf() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	exe, _ = filepath.EvalSymlinks(exe)
	dir, err := AppDataDir()
	if err != nil {
		return "", err
	}
	name := "vsemkod-cage"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	dst := filepath.Join(dir, name)
	if strings.EqualFold(filepath.Clean(exe), filepath.Clean(dst)) {
		return dst, nil
	}
	in, err := os.Open(exe)
	if err != nil {
		return "", err
	}
	defer in.Close()

	tmp := dst + ".tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0755)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(tmp)
		return "", err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	if err := os.Rename(tmp, dst); err != nil {
		// On Windows, if running binary is already in dst, just return exe.
		_ = os.Remove(tmp)
		if _, statErr := os.Stat(dst); statErr == nil {
			return dst, nil
		}
		return exe, nil
	}
	return dst, nil
}

func desktopDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	if runtime.GOOS == "windows" {
		// Respect OneDrive-redirected Desktop when present.
		out, err := exec.Command("powershell", "-NoProfile", "-Command", "[Environment]::GetFolderPath('Desktop')").Output()
		if err == nil {
			p := strings.TrimSpace(string(out))
			if p != "" {
				return p, nil
			}
		}
	}
	return filepath.Join(home, "Desktop"), nil
}

type shortcutSpec struct {
	ID   string
	Name string
	Args string
	Desc string
}

func defaultShortcuts() []shortcutSpec {
	return []shortcutSpec{
		{ID: "claude", Name: "Claude (vsemkod)", Args: "--launch claude", Desc: "Claude AI без VPN и банов (Kill-Switch)"},
		{ID: "antigravity", Name: "Antigravity (vsemkod)", Args: "--launch antigravity", Desc: "Google Antigravity без VPN и банов (Kill-Switch)"},
		{ID: "chatgpt", Name: "ChatGPT (vsemkod)", Args: "--launch chatgpt", Desc: "ChatGPT / Codex без VPN и банов (Kill-Switch)"},
		{ID: "browser", Name: "Браузер (vsemkod)", Args: "--launch browser", Desc: "Чистый браузер с Kill-Switch того же региона (без VPN и утечек)"},
		{ID: "panel", Name: "vsemkod-cage Панель", Args: "", Desc: "Панель управления прокси и Kill-Switch"},
	}
}

func CreateDesktopShortcuts() (*ShortcutResult, error) {
	binPath, err := InstallSelf()
	if err != nil {
		return nil, err
	}
	desk, err := desktopDir()
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(desk, 0755); err != nil {
		return nil, err
	}

	specs := defaultShortcuts()
	created := make([]string, 0, len(specs))

	switch runtime.GOOS {
	case "windows":
		iconSource := binPath
		if chrome, err := FindChromium(); err == nil {
			iconSource = chrome
		}
		var psLines []string
		psLines = append(psLines, "$ws = New-Object -ComObject WScript.Shell")
		for _, s := range specs {
			lnkPath := filepath.Join(desk, s.Name+".lnk")
			esc := func(v string) string { return strings.ReplaceAll(v, "'", "''") }
			icon := iconSource
			if s.Args == "" {
				icon = binPath
			}
			psLines = append(psLines, fmt.Sprintf(
				"$sc = $ws.CreateShortcut('%s'); $sc.TargetPath = '%s'; $sc.Arguments = '%s'; $sc.WorkingDirectory = '%s'; $sc.Description = '%s'; $sc.IconLocation = '%s,0'; $sc.WindowStyle = 7; $sc.Save()",
				esc(lnkPath), esc(binPath), esc(s.Args), esc(filepath.Dir(binPath)), esc(s.Desc), esc(icon),
			))
			created = append(created, s.Name+".lnk")
		}
		cmd := exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", strings.Join(psLines, "; "))
		if out, err := cmd.CombinedOutput(); err != nil {
			return nil, fmt.Errorf("ошибка создания ярлыков Windows: %v (%s)", err, strings.TrimSpace(string(out)))
		}

	case "darwin":
		for _, s := range specs {
			appDir := filepath.Join(desk, s.Name+".app")
			macosDir := filepath.Join(appDir, "Contents", "MacOS")
			if err := os.MkdirAll(macosDir, 0755); err != nil {
				return nil, err
			}
			bundleID := "ru.vsemkod.cage." + s.ID
			plist := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>%s</string>
  <key>CFBundleIdentifier</key><string>%s</string>
  <key>CFBundleExecutable</key><string>run</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
`, s.Name, bundleID)
			if err := os.WriteFile(filepath.Join(appDir, "Contents", "Info.plist"), []byte(plist), 0644); err != nil {
				return nil, err
			}
			runScript := fmt.Sprintf("#!/bin/bash\nexec %q %s >/dev/null 2>&1 &\n", binPath, s.Args)
			if err := os.WriteFile(filepath.Join(macosDir, "run"), []byte(runScript), 0755); err != nil {
				return nil, err
			}
			created = append(created, s.Name+".app")
		}

	default:
		for _, s := range specs {
			file := filepath.Join(desk, s.Name+".desktop")
			execLine := fmt.Sprintf("%q %s", binPath, s.Args)
			content := fmt.Sprintf("[Desktop Entry]\nType=Application\nName=%s\nComment=%s\nExec=%s\nTerminal=false\n", s.Name, s.Desc, strings.TrimSpace(execLine))
			if err := os.WriteFile(file, []byte(content), 0755); err != nil {
				return nil, err
			}
			created = append(created, s.Name+".desktop")
		}
	}

	return &ShortcutResult{
		InstalledBinary: binPath,
		DesktopDir:      desk,
		Created:         created,
	}, nil
}
