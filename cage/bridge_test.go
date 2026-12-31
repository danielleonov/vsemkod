package main

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFailClosedKillSwitchBlocksWhenUnconfiguredOrLocked(t *testing.T) {
	bridge := NewFailClosedBridge()
	addr, err := bridge.Start(0)
	if err != nil {
		t.Fatalf("start bridge: %v", err)
	}
	defer bridge.Stop()

	// Unconfigured bridge MUST fail closed with 503 + X-Vsemkod-KillSwitch header.
	proxyURL, _ := url.Parse("http://" + addr)
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)}}

	resp, err := client.Get("http://example.com/")
	if err != nil {
		t.Fatalf("expected 503 response, got error: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503, got %d", resp.StatusCode)
	}
	if resp.Header.Get("X-Vsemkod-KillSwitch") != "blocked" {
		t.Fatalf("expected X-Vsemkod-KillSwitch=blocked, got %q", resp.Header.Get("X-Vsemkod-KillSwitch"))
	}
	if bridge.Health().BlockedCount < 1 {
		t.Fatalf("expected BlockedCount >= 1")
	}
}

func TestBridgeForwardsHTTPAndConnectWithAuthAndTripsOnUpstreamDrop(t *testing.T) {
	expectedAuth := "Basic " + base64.StdEncoding.EncodeToString([]byte("ispuser:isppass"))

	// Fake upstream ISP proxy that validates Proxy-Authorization and handles both HTTP and CONNECT.
	var sawHTTPAuth, sawConnectAuth bool
	upstreamLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer upstreamLn.Close()

	// Local echo target for CONNECT tunneling test.
	targetLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer targetLn.Close()
	go func() {
		for {
			c, err := targetLn.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				_, _ = io.WriteString(conn, "PONG_FROM_TUNNEL")
			}(c)
		}
	}()

	upstreamSrv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Proxy-Authorization") != expectedAuth {
				w.WriteHeader(http.StatusProxyAuthRequired)
				return
			}
			if r.Method == http.MethodConnect {
				sawConnectAuth = true
				dst, err := net.Dial("tcp", r.Host)
				if err != nil {
					w.WriteHeader(http.StatusBadGateway)
					return
				}
				hj := w.(http.Hijacker)
				cc, _, _ := hj.Hijack()
				_, _ = io.WriteString(cc, "HTTP/1.1 200 Connection Established\r\n\r\n")
				go func() { _, _ = io.Copy(dst, cc); _ = dst.Close() }()
				_, _ = io.Copy(cc, dst)
				_ = cc.Close()
				return
			}
			sawHTTPAuth = true
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, "PROXIED_OK")
		}),
	}
	go func() { _ = upstreamSrv.Serve(upstreamLn) }()
	defer upstreamSrv.Close()

	bridge := NewFailClosedBridge()
	if err := bridge.SetUpstream("http://ispuser:isppass@" + upstreamLn.Addr().String()); err != nil {
		t.Fatal(err)
	}
	addr, err := bridge.Start(0)
	if err != nil {
		t.Fatal(err)
	}
	defer bridge.Stop()

	// 1. Plain HTTP proxy request injects upstream Proxy-Authorization.
	proxyURL, _ := url.Parse("http://" + addr)
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)}}
	resp, err := client.Get("http://claude.ai/test")
	if err != nil {
		t.Fatalf("http through bridge: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != 200 || string(body) != "PROXIED_OK" || !sawHTTPAuth {
		t.Fatalf("unexpected http result: status=%d body=%q sawAuth=%v", resp.StatusCode, string(body), sawHTTPAuth)
	}

	// 2. HTTPS CONNECT tunnel injects upstream Proxy-Authorization and relays bytes.
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(conn, "CONNECT "+targetLn.Addr().String()+" HTTP/1.1\r\nHost: "+targetLn.Addr().String()+"\r\n\r\n")
	br := bufio.NewReader(conn)
	line, _ := br.ReadString('\n')
	if !strings.Contains(line, "200") {
		t.Fatalf("expected 200 CONNECT, got %q", line)
	}
	for {
		hdr, _ := br.ReadString('\n')
		if hdr == "\r\n" || hdr == "" {
			break
		}
	}
	got, _ := io.ReadAll(br)
	_ = conn.Close()
	if string(got) != "PONG_FROM_TUNNEL" || !sawConnectAuth {
		t.Fatalf("unexpected tunnel data %q sawConnectAuth=%v", string(got), sawConnectAuth)
	}

	// 3. Kill upstream proxy -> bridge MUST trip Kill-Switch latch and return 503!
	_ = upstreamSrv.Close()
	_ = upstreamLn.Close()
	resp2, err := client.Get("http://claude.ai/after-drop")
	if err != nil {
		t.Fatalf("expected 503 after upstream drop, got err: %v", err)
	}
	_ = resp2.Body.Close()
	if resp2.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 after drop, got %d", resp2.StatusCode)
	}
	if !bridge.Health().Locked {
		t.Fatalf("expected Kill-Switch to be locked after upstream drop")
	}
}

func TestPrepareIsolatedProfilePreservesPrefsAndLocksWebRTC(t *testing.T) {
	dir := t.TempDir()
	def := filepath.Join(dir, "Default")
	if err := os.MkdirAll(def, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(def, "Preferences"), []byte(`{"profile":{"name":"keep-me"}}`), 0600); err != nil {
		t.Fatal(err)
	}

	if err := PrepareIsolatedProfile(dir); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(def, "Preferences"))
	if err != nil {
		t.Fatal(err)
	}
	var prefs map[string]any
	if err := json.Unmarshal(raw, &prefs); err != nil {
		t.Fatal(err)
	}
	if prefs["profile"].(map[string]any)["name"] != "keep-me" {
		t.Fatalf("existing profile setting lost")
	}
	rtc := prefs["webrtc"].(map[string]any)
	if rtc["ip_handling_policy"] != "disable_non_proxied_udp" {
		t.Fatalf("webrtc leak protection not applied: %v", rtc)
	}
}

func TestPairWithCodeAndNormalizeProxyURL(t *testing.T) {
	norm, err := NormalizeProxyURL("1.2.3.4:8080:myuser:mypass")
	if err != nil || norm != "http://myuser:mypass@1.2.3.4:8080" {
		t.Fatalf("unexpected normalize result: %q err=%v", norm, err)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/cage/pair" {
			w.WriteHeader(404)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":           true,
			"proxyUrl":     "http://u1:p1@81.170.1.1:50100",
			"country":      "NL",
			"countryLabel": "Нидерланды",
			"timezone":     "Europe/Amsterdam",
			"locale":       "en-US",
			"orderId":      "ord_123",
		})
	}))
	defer srv.Close()

	cfg, err := PairWithCode(srv.URL, "cage-ab12-cd34")
	if err != nil {
		t.Fatalf("PairWithCode failed: %v", err)
	}
	if cfg.Country != "NL" || cfg.Timezone != "Europe/Amsterdam" || cfg.ProxyURL != "http://u1:p1@81.170.1.1:50100" {
		t.Fatalf("unexpected paired config: %+v", cfg)
	}
}

func TestBrowserTargetAndShortcuts(t *testing.T) {
	browser := FindTarget("browser")
	if browser == nil || browser.Kind != "browser" {
		t.Fatalf("expected browser target with Kind=browser, got %+v", browser)
	}
	bArgs := strings.Join(buildBrowserArgs(browser, "/tmp/p", "127.0.0.1:17890", "en-US", "darwin"), " ")
	if strings.Contains(bArgs, "--app=") {
		t.Fatalf("full browser target must NOT pass --app=: %s", bArgs)
	}
	for _, want := range []string{
		"--new-window",
		"--proxy-server=http://127.0.0.1:17890",
		"--proxy-bypass-list=<-loopback>",
		"--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
		"--disable-features=AsyncDns",
		"--use-mock-keychain",
	} {
		if !strings.Contains(bArgs, want) {
			t.Fatalf("browser args missing %q: %s", want, bArgs)
		}
	}

	claude := FindTarget("claude")
	cArgs := strings.Join(buildBrowserArgs(claude, "/tmp/c", "127.0.0.1:17890", "en-US", "windows"), " ")
	if !strings.Contains(cArgs, "--app=https://claude.ai") {
		t.Fatalf("claude target must pass --app=https://claude.ai: %s", cArgs)
	}

	specs := defaultShortcuts()
	var hasBrowser bool
	for _, s := range specs {
		if s.ID == "" {
			t.Fatalf("shortcut %q missing ASCII ID", s.Name)
		}
		for _, r := range s.ID {
			if (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '-' {
				t.Fatalf("shortcut %q has non-ASCII bundle ID %q", s.Name, s.ID)
			}
		}
		if s.ID == "browser" && s.Args == "--launch browser" {
			hasBrowser = true
		}
	}
	if !hasBrowser {
		t.Fatalf("defaultShortcuts missing browser shortcut: %+v", specs)
	}
}
