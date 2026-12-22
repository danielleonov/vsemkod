package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const (
	Version        = "0.3.0"
	DefaultAPIBase = "https://vsemkod-deals.vsemkod-bot.workers.dev"
	DefaultPort    = 17890
)

type Config struct {
	ProxyURL     string `json:"proxyUrl"`
	Country      string `json:"country"`
	CountryLabel string `json:"countryLabel"`
	Timezone     string `json:"timezone"`
	Locale       string `json:"locale"`
	ExpiresAt    string `json:"expiresAt,omitempty"`
	OrderID      string `json:"orderId,omitempty"`
	BridgePort   int    `json:"bridgePort"`
	UpdatedAt    string `json:"updatedAt,omitempty"`
}

func AppDataDir() (string, error) {
	if override := strings.TrimSpace(os.Getenv("VSEMKOD_CAGE_DIR")); override != "" {
		if err := os.MkdirAll(override, 0700); err != nil {
			return "", err
		}
		return override, nil
	}
	base, err := os.UserConfigDir()
	if err != nil {
		home, herr := os.UserHomeDir()
		if herr != nil {
			return "", err
		}
		base = filepath.Join(home, ".config")
	}
	dir := filepath.Join(base, "vsemkod-cage")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	return dir, nil
}

func ConfigPath() (string, error) {
	dir, err := AppDataDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "config.json"), nil
}

func LoadConfig() (*Config, error) {
	p, err := ConfigPath()
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		if os.IsNotExist(err) {
			return &Config{BridgePort: DefaultPort, Timezone: "Europe/Amsterdam", Locale: "en-US"}, nil
		}
		return nil, err
	}
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, err
	}
	if cfg.BridgePort < 1024 || cfg.BridgePort > 65535 {
		cfg.BridgePort = DefaultPort
	}
	if cfg.Timezone == "" {
		cfg.Timezone = timezoneForCountry(cfg.Country)
	}
	if cfg.Locale == "" {
		cfg.Locale = "en-US"
	}
	return &cfg, nil
}

func SaveConfig(cfg *Config) error {
	if cfg == nil {
		return errors.New("nil config")
	}
	if cfg.BridgePort < 1024 || cfg.BridgePort > 65535 {
		cfg.BridgePort = DefaultPort
	}
	if cfg.Timezone == "" {
		cfg.Timezone = timezoneForCountry(cfg.Country)
	}
	if cfg.Locale == "" {
		cfg.Locale = "en-US"
	}
	cfg.UpdatedAt = time.Now().UTC().Format(time.RFC3339)

	p, err := ConfigPath()
	if err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(p, data, 0600)
}

func NormalizeProxyURL(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", errors.New("укажите адрес прокси")
	}
	if !strings.Contains(s, "://") {
		// Support host:port:user:pass and user:pass@host:port shorthand.
		parts := strings.Split(s, ":")
		if len(parts) == 4 && !strings.Contains(s, "@") {
			s = fmt.Sprintf("http://%s:%s@%s:%s", url.QueryEscape(parts[2]), url.QueryEscape(parts[3]), parts[0], parts[1])
		} else {
			s = "http://" + s
		}
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.Port() == "" {
		return "", errors.New("неверный формат прокси (нужно http://user:pass@ip:port)")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func MaskProxyURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return "—"
	}
	if u.User != nil {
		return fmt.Sprintf("%s://***:***@%s", u.Scheme, u.Host)
	}
	return fmt.Sprintf("%s://%s", u.Scheme, u.Host)
}

type pairResponse struct {
	OK           bool   `json:"ok"`
	ProxyURL     string `json:"proxyUrl"`
	Country      string `json:"country"`
	CountryLabel string `json:"countryLabel"`
	Timezone     string `json:"timezone"`
	Locale       string `json:"locale"`
	ExpiresAt    string `json:"expiresAt"`
	OrderID      string `json:"orderId"`
	Error        *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func PairWithCode(apiBase, code string) (*Config, error) {
	cleanCode := strings.ToUpper(strings.TrimSpace(code))
	if cleanCode == "" {
		return nil, errors.New("введите код CAGE-XXXX-XXXX из @vsemkod_bot")
	}
	if apiBase == "" {
		apiBase = DefaultAPIBase
	}
	endpoint := strings.TrimRight(apiBase, "/") + "/api/v1/cage/pair"
	payload, _ := json.Marshal(map[string]string{"code": cleanCode})

	client := &http.Client{Timeout: 12 * time.Second}
	req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "vsemkod-cage/"+Version+" ("+runtime.GOOS+"/"+runtime.GOARCH+")")

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("не удалось связаться с сервером vsemkod: %w", err)
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 16384))
	var parsed pairResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("некорректный ответ сервера (HTTP %d)", resp.StatusCode)
	}
	if resp.StatusCode != http.StatusOK || !parsed.OK {
		if parsed.Error != nil && parsed.Error.Message != "" {
			return nil, errors.New(parsed.Error.Message)
		}
		return nil, fmt.Errorf("код не подошёл или истёк (HTTP %d)", resp.StatusCode)
	}
	norm, err := NormalizeProxyURL(parsed.ProxyURL)
	if err != nil {
		return nil, err
	}
	existing, _ := LoadConfig()
	port := DefaultPort
	if existing != nil && existing.BridgePort >= 1024 {
		port = existing.BridgePort
	}
	cfg := &Config{
		ProxyURL:     norm,
		Country:      parsed.Country,
		CountryLabel: parsed.CountryLabel,
		Timezone:     parsed.Timezone,
		Locale:       parsed.Locale,
		ExpiresAt:    parsed.ExpiresAt,
		OrderID:      parsed.OrderID,
		BridgePort:   port,
	}
	if cfg.Timezone == "" {
		cfg.Timezone = timezoneForCountry(cfg.Country)
	}
	if cfg.Locale == "" {
		cfg.Locale = "en-US"
	}
	return cfg, nil
}

func timezoneForCountry(code string) string {
	switch strings.ToUpper(strings.TrimSpace(code)) {
	case "DE":
		return "Europe/Berlin"
	case "GB", "UK":
		return "Europe/London"
	case "FR":
		return "Europe/Paris"
	case "US":
		return "America/New_York"
	case "CA":
		return "America/Toronto"
	case "SE":
		return "Europe/Stockholm"
	case "PL":
		return "Europe/Warsaw"
	case "FI":
		return "Europe/Helsinki"
	case "SG":
		return "Asia/Singapore"
	case "JP":
		return "Asia/Tokyo"
	default:
		return "Europe/Amsterdam"
	}
}
