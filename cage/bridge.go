package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var blockedCountries = map[string]bool{
	"RU": true, "BY": true, "CN": true, "HK": true, "MO": true,
	"IR": true, "KP": true, "SY": true, "CU": true, "VE": true,
}

type BridgeHealth struct {
	Running        bool   `json:"running"`
	Locked         bool   `json:"locked"`
	LockReason     string `json:"lockReason,omitempty"`
	BridgeAddr     string `json:"bridgeAddr,omitempty"`
	ExitIP         string `json:"exitIp,omitempty"`
	Country        string `json:"country,omitempty"`
	CountryCode    string `json:"countryCode,omitempty"`
	City           string `json:"city,omitempty"`
	ISP            string `json:"isp,omitempty"`
	RiskScore      int    `json:"riskScore"`
	HasRiskScore   bool   `json:"hasRiskScore"`
	IsDatacenter   bool   `json:"isDatacenter"`
	ClaudeVerdict  string `json:"claudeVerdict,omitempty"`
	ClaudeSafe     bool   `json:"claudeSafe"`
	CheckedAt      string `json:"checkedAt,omitempty"`
	BlockedCount   int64  `json:"blockedCount"`
	ForwardedCount int64  `json:"forwardedCount"`
}

// FailClosedBridge is a local HTTP + CONNECT proxy bound strictly to 127.0.0.1.
// It NEVER performs direct outbound connections to target hosts: every byte goes
// solely through the configured upstream Static ISP proxy or fails closed with 503.
type FailClosedBridge struct {
	mu           sync.RWMutex
	upstream     *url.URL
	upstreamAuth string
	listener     net.Listener
	server       *http.Server
	health       BridgeHealth
	locked       atomic.Bool
	blockedCnt   atomic.Int64
	forwardedCnt atomic.Int64
	stopWatch    chan struct{}
}

func NewFailClosedBridge() *FailClosedBridge {
	b := &FailClosedBridge{}
	b.locked.Store(true)
	b.health.Locked = true
	b.health.LockReason = "прокси не настроен"
	return b
}

func (b *FailClosedBridge) SetUpstream(rawProxy string) error {
	norm, err := NormalizeProxyURL(rawProxy)
	if err != nil {
		b.Lock("неверный адрес прокси")
		return err
	}
	u, err := url.Parse(norm)
	if err != nil {
		b.Lock("неверный адрес прокси")
		return err
	}
	var authHeader string
	if u.User != nil {
		pass, _ := u.User.Password()
		rawCreds := u.User.Username() + ":" + pass
		authHeader = "Basic " + base64.StdEncoding.EncodeToString([]byte(rawCreds))
	}

	b.mu.Lock()
	b.upstream = u
	b.upstreamAuth = authHeader
	b.health.Locked = false
	b.health.LockReason = ""
	b.mu.Unlock()
	b.locked.Store(false)
	return nil
}

func (b *FailClosedBridge) Lock(reason string) {
	b.locked.Store(true)
	b.mu.Lock()
	b.health.Locked = true
	b.health.LockReason = reason
	b.mu.Unlock()
}

func (b *FailClosedBridge) Unlock() {
	b.mu.Lock()
	hasUpstream := b.upstream != nil
	if hasUpstream {
		b.health.Locked = false
		b.health.LockReason = ""
	}
	b.mu.Unlock()
	if hasUpstream {
		b.locked.Store(false)
	}
}

func (b *FailClosedBridge) Addr() string {
	b.mu.RLock()
	defer b.mu.RUnlock()
	if b.listener == nil {
		return ""
	}
	return b.listener.Addr().String()
}

func (b *FailClosedBridge) Health() BridgeHealth {
	b.mu.RLock()
	h := b.health
	h.Running = b.listener != nil
	if b.listener != nil {
		h.BridgeAddr = b.listener.Addr().String()
	}
	b.mu.RUnlock()
	h.Locked = b.locked.Load()
	h.BlockedCount = b.blockedCnt.Load()
	h.ForwardedCount = b.forwardedCnt.Load()
	return h
}

func (b *FailClosedBridge) Start(port int) (string, error) {
	b.mu.Lock()
	if b.listener != nil {
		addr := b.listener.Addr().String()
		b.mu.Unlock()
		return addr, nil
	}
	bindAddr := fmt.Sprintf("127.0.0.1:%d", port)
	ln, err := net.Listen("tcp", bindAddr)
	if err != nil && port != 0 {
		// Fall back to an ephemeral 127.0.0.1 port if default port is busy.
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	}
	if err != nil {
		b.mu.Unlock()
		return "", err
	}
	srv := &http.Server{
		Handler:           b,
		ReadHeaderTimeout: 15 * time.Second,
	}
	b.listener = ln
	b.server = srv
	b.health.Running = true
	b.health.BridgeAddr = ln.Addr().String()
	b.mu.Unlock()

	go func() {
		_ = srv.Serve(ln)
	}()
	return ln.Addr().String(), nil
}

func (b *FailClosedBridge) Stop() {
	b.mu.Lock()
	stop := b.stopWatch
	b.stopWatch = nil
	srv := b.server
	b.server = nil
	b.listener = nil
	b.health.Running = false
	b.mu.Unlock()
	if stop != nil {
		close(stop)
	}
	if srv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}
}

func (b *FailClosedBridge) StartWatchdog(interval time.Duration) {
	b.mu.Lock()
	if b.stopWatch != nil {
		b.mu.Unlock()
		return
	}
	ch := make(chan struct{})
	b.stopWatch = ch
	b.mu.Unlock()

	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ch:
				return
			case <-ticker.C:
				b.mu.RLock()
				hasUp := b.upstream != nil
				b.mu.RUnlock()
				if hasUp {
					_, _ = b.VerifyUpstream()
				}
			}
		}
	}()
}

func (b *FailClosedBridge) writeKillSwitchBlock(w http.ResponseWriter, reason string) {
	b.blockedCnt.Add(1)
	w.Header().Set("X-Vsemkod-KillSwitch", "blocked")
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusServiceUnavailable)
	_, _ = w.Write([]byte("vsemkod-cage Kill-Switch: прямой трафик заблокирован (" + reason + ")\n"))
}

func (b *FailClosedBridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Internal lightweight health probe for local launcher reuse.
	if r.Method == http.MethodGet && r.URL.Host == "" && r.URL.Path == "/__vsemkod_cage_health" {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(b.Health())
		return
	}

	b.mu.RLock()
	up := b.upstream
	auth := b.upstreamAuth
	lockReason := b.health.LockReason
	b.mu.RUnlock()

	if b.locked.Load() || up == nil {
		if lockReason == "" {
			lockReason = "kill-switch активен"
		}
		b.writeKillSwitchBlock(w, lockReason)
		return
	}

	if r.Method == http.MethodConnect {
		b.handleConnect(w, r, up, auth)
		return
	}
	b.handleHTTP(w, r, up, auth)
}

func (b *FailClosedBridge) handleConnect(w http.ResponseWriter, r *http.Request, up *url.URL, auth string) {
	// Strictly dial ONLY the upstream ISP proxy host:port — NEVER r.Host!
	upConn, err := net.DialTimeout("tcp", up.Host, 10*time.Second)
	if err != nil {
		b.Lock("обрыв связи с прокси: " + err.Error())
		b.writeKillSwitchBlock(w, "прокси недоступен")
		return
	}

	// Send CONNECT request to upstream proxy with Proxy-Authorization.
	var reqBuf strings.Builder
	reqBuf.WriteString("CONNECT ")
	reqBuf.WriteString(r.Host)
	reqBuf.WriteString(" HTTP/1.1\r\nHost: ")
	reqBuf.WriteString(r.Host)
	reqBuf.WriteString("\r\nProxy-Connection: keep-alive\r\n")
	if auth != "" {
		reqBuf.WriteString("Proxy-Authorization: ")
		reqBuf.WriteString(auth)
		reqBuf.WriteString("\r\n")
	}
	reqBuf.WriteString("\r\n")

	_ = upConn.SetDeadline(time.Now().Add(12 * time.Second))
	if _, err := io.WriteString(upConn, reqBuf.String()); err != nil {
		_ = upConn.Close()
		b.Lock("ошибка рукопожатия с прокси")
		b.writeKillSwitchBlock(w, "сбой рукопожатия прокси")
		return
	}

	upReader := bufio.NewReader(upConn)
	resp, err := http.ReadResponse(upReader, r)
	if err != nil {
		_ = upConn.Close()
		b.Lock("прокси не ответил на CONNECT")
		b.writeKillSwitchBlock(w, "нет ответа от прокси")
		return
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_ = upConn.Close()
		if resp.StatusCode == http.StatusProxyAuthRequired {
			b.Lock("ошибка авторизации прокси (407)")
		}
		b.writeKillSwitchBlock(w, fmt.Sprintf("прокси отклонил туннель (HTTP %d)", resp.StatusCode))
		return
	}
	_ = upConn.SetDeadline(time.Time{})

	hj, ok := w.(http.Hijacker)
	if !ok {
		_ = upConn.Close()
		b.writeKillSwitchBlock(w, "hijack unavailable")
		return
	}
	clientConn, clientBuf, err := hj.Hijack()
	if err != nil {
		_ = upConn.Close()
		return
	}

	_, err = io.WriteString(clientConn, "HTTP/1.1 200 Connection Established\r\n\r\n")
	if err != nil {
		_ = clientConn.Close()
		_ = upConn.Close()
		return
	}
	b.forwardedCnt.Add(1)

	// Flush any buffered bytes from upstream reader first, then pipe bidirectionally.
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		if clientBuf.Reader.Buffered() > 0 {
			_, _ = io.CopyN(upConn, clientBuf.Reader, int64(clientBuf.Reader.Buffered()))
		}
		_, _ = io.Copy(upConn, clientConn)
		if tc, ok := upConn.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(clientConn, upReader)
		if tc, ok := clientConn.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
	}()
	wg.Wait()
	_ = clientConn.Close()
	_ = upConn.Close()
}

func (b *FailClosedBridge) handleHTTP(w http.ResponseWriter, r *http.Request, up *url.URL, auth string) {
	if !r.URL.IsAbs() {
		b.writeKillSwitchBlock(w, "только прокси-запросы")
		return
	}
	outReq := r.Clone(r.Context())
	outReq.RequestURI = ""
	outReq.Header.Del("Proxy-Authorization")
	outReq.Header.Del("Proxy-Connection")

	tr := &http.Transport{
		Proxy: http.ProxyURL(up),
		DialContext: (&net.Dialer{
			Timeout:   10 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
	}
	if auth != "" {
		tr.ProxyConnectHeader = http.Header{"Proxy-Authorization": []string{auth}}
	}
	defer tr.CloseIdleConnections()

	resp, err := tr.RoundTrip(outReq)
	if err != nil {
		b.Lock("обрыв HTTP-прокси: " + err.Error())
		b.writeKillSwitchBlock(w, "прокси недоступен")
		return
	}
	defer resp.Body.Close()

	b.forwardedCnt.Add(1)
	for k, vals := range resp.Header {
		for _, v := range vals {
			w.Header().Add(k, v)
		}
	}
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
}

// VerifyUpstream verifies real exit IP, geo, ISP and ban risk strictly THROUGH the upstream proxy.
// If the proxy is down or resolves to a sanctioned region (RU/BY/CN/etc.), Kill-Switch locks closed!
func (b *FailClosedBridge) VerifyUpstream() (BridgeHealth, error) {
	b.mu.RLock()
	up := b.upstream
	b.mu.RUnlock()
	if up == nil {
		b.Lock("прокси не настроен")
		return b.Health(), errors.New("прокси не настроен")
	}

	client := &http.Client{
		Timeout: 10 * time.Second,
		Transport: &http.Transport{
			Proxy: http.ProxyURL(up),
			DialContext: (&net.Dialer{
				Timeout: 8 * time.Second,
			}).DialContext,
		},
	}

	// Step 1: Resolve real exit IP + geo + ISP through the upstream proxy via ipwho.is (HTTPS).
	req, _ := http.NewRequest(http.MethodGet, "https://ipwho.is/", nil)
	req.Header.Set("User-Agent", "vsemkod-cage/"+Version)
	resp, err := client.Do(req)
	if err != nil {
		b.Lock("прокси не отвечает: " + err.Error())
		return b.Health(), fmt.Errorf("прокси не отвечает: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 32768))

	var who struct {
		Success     bool   `json:"success"`
		IP          string `json:"ip"`
		Country     string `json:"country"`
		CountryCode string `json:"country_code"`
		City        string `json:"city"`
		Connection  struct {
			ISP string `json:"isp"`
			Org string `json:"org"`
		} `json:"connection"`
	}
	if err := json.Unmarshal(body, &who); err != nil || !who.Success || who.IP == "" {
		b.Lock("не удалось подтвердить внешний IP прокси")
		return b.Health(), errors.New("не удалось подтвердить внешний IP через прокси")
	}

	// Step 2: Check VPN/datacenter risk score via proxycheck.io (through the same proxy).
	var riskScore int
	var hasRisk bool
	var isDc bool
	pcReq, _ := http.NewRequest(http.MethodGet, "https://proxycheck.io/v2/"+url.PathEscape(who.IP)+"?vpn=1&asn=1&risk=1", nil)
	pcReq.Header.Set("User-Agent", "vsemkod-cage/"+Version)
	if pcResp, pcErr := client.Do(pcReq); pcErr == nil {
		pcBody, _ := io.ReadAll(io.LimitReader(pcResp.Body, 32768))
		_ = pcResp.Body.Close()
		var raw map[string]json.RawMessage
		if json.Unmarshal(pcBody, &raw) == nil {
			if entryRaw, ok := raw[who.IP]; ok {
				var entry struct {
					Proxy string `json:"proxy"`
					Type  string `json:"type"`
					Risk  int    `json:"risk"`
				}
				if json.Unmarshal(entryRaw, &entry) == nil {
					riskScore = entry.Risk
					hasRisk = true
					typ := strings.ToLower(entry.Type)
					if strings.EqualFold(entry.Proxy, "yes") ||
						strings.Contains(typ, "hosting") ||
						strings.Contains(typ, "vpn") ||
						strings.Contains(typ, "tor") ||
						strings.Contains(typ, "proxy") ||
						riskScore >= 33 {
						isDc = true
					}
				}
			}
		}
	}

	cc := strings.ToUpper(strings.TrimSpace(who.CountryCode))
	isp := who.Connection.ISP
	if isp == "" {
		isp = who.Connection.Org
	}

	b.mu.Lock()
	b.health.ExitIP = who.IP
	b.health.Country = who.Country
	b.health.CountryCode = cc
	b.health.City = who.City
	b.health.ISP = isp
	b.health.RiskScore = riskScore
	b.health.HasRiskScore = hasRisk
	b.health.IsDatacenter = isDc
	b.health.CheckedAt = time.Now().Format("15:04:05")

	if blockedCountries[cc] {
		b.health.Locked = true
		b.health.LockReason = fmt.Sprintf("запрещённый регион (%s) — трафик заблокирован", cc)
		b.health.ClaudeSafe = false
		b.health.ClaudeVerdict = "Запрещённый регион (" + cc + ") — Kill-Switch заблокировал выход"
		b.mu.Unlock()
		b.locked.Store(true)
		return b.Health(), errors.New(b.health.LockReason)
	}

	b.health.Locked = false
	b.health.LockReason = ""
	if isDc {
		b.health.ClaudeSafe = false
		b.health.ClaudeVerdict = fmt.Sprintf("Внимание: датацентр/VPN (риск %d/100) — высокий риск бана Claude", riskScore)
	} else {
		b.health.ClaudeSafe = true
		if hasRisk {
			b.health.ClaudeVerdict = fmt.Sprintf("Чистый ISP · безопасно для Claude (риск %d/100)", riskScore)
		} else {
			b.health.ClaudeVerdict = "Чистый зарубежный IP · готово к работе"
		}
	}
	b.mu.Unlock()
	b.locked.Store(false)
	return b.Health(), nil
}
