package main

import (
	"encoding/binary"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
)

const (
	MsgConnect    byte = 1
	MsgData       byte = 2
	MsgDisconnect byte = 3
)

type Hub struct {
	mu           sync.RWMutex
	writeMu      sync.Mutex
	browserConns map[*websocket.Conn]bool
	x11Clients   map[uint32]net.Conn
	nextClientID uint32
}

var hub = &Hub{
	browserConns: make(map[*websocket.Conn]bool),
	x11Clients:   make(map[uint32]net.Conn),
}

var upgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

func (h *Hub) registerBrowser(conn *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()

	// Ensure single active browser: close any previous browser sessions with custom code 4001
	for oldConn := range h.browserConns {
		delete(h.browserConns, oldConn)
		_ = oldConn.WriteControl(
			websocket.CloseMessage,
			websocket.FormatCloseMessage(4001, "Session superseded by another tab"),
			time.Now().Add(time.Second),
		)
		_ = oldConn.Close()
	}
	h.browserConns[conn] = true
	log.Printf("[Hub] Active browser session connected (single-session enforced)")

	// Close orphaned X11 clients from prior browser sessions since new browser starts with empty window tree
	if len(h.x11Clients) > 0 {
		log.Printf("[Hub] Resetting %d orphaned X11 clients from prior session", len(h.x11Clients))
		for id, xConn := range h.x11Clients {
			delete(h.x11Clients, id)
			_ = xConn.Close()
		}
	}
}

func (h *Hub) unregisterBrowser(conn *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.browserConns, conn)
	_ = conn.Close()
	log.Printf("[Hub] Browser disconnected (total browsers: %d)", len(h.browserConns))
}

func (h *Hub) broadcastToBrowsers(data []byte) {
	h.writeMu.Lock()
	defer h.writeMu.Unlock()

	h.mu.RLock()
	conns := make([]*websocket.Conn, 0, len(h.browserConns))
	for conn := range h.browserConns {
		conns = append(conns, conn)
	}
	h.mu.RUnlock()

	for _, conn := range conns {
		err := conn.WriteMessage(websocket.BinaryMessage, data)
		if err != nil {
			log.Printf("[Hub] Error writing to browser: %v", err)
		}
	}
}

func (h *Hub) registerX11Client(conn net.Conn) uint32 {
	h.mu.Lock()
	id := atomic.AddUint32(&h.nextClientID, 1)
	h.x11Clients[id] = conn
	h.mu.Unlock()

	log.Printf("[Hub] Registered X11 client #%d from %v", id, conn.RemoteAddr())

	msg := make([]byte, 5)
	msg[0] = MsgConnect
	binary.BigEndian.PutUint32(msg[1:5], id)
	h.broadcastToBrowsers(msg)
	return id
}

func (h *Hub) unregisterX11Client(id uint32) {
	h.mu.Lock()
	conn, exists := h.x11Clients[id]
	if exists {
		delete(h.x11Clients, id)
		_ = conn.Close()
	}
	h.mu.Unlock()

	if exists {
		log.Printf("[Hub] Unregistered X11 client #%d", id)
		msg := make([]byte, 5)
		msg[0] = MsgDisconnect
		binary.BigEndian.PutUint32(msg[1:5], id)
		h.broadcastToBrowsers(msg)
	}
}

func (h *Hub) sendToX11Client(id uint32, payload []byte) {
	h.mu.RLock()
	conn, ok := h.x11Clients[id]
	h.mu.RUnlock()
	if ok && conn != nil {
		_, err := conn.Write(payload)
		if err != nil {
			log.Printf("[Hub] Error writing to X11 client #%d: %v", id, err)
			h.unregisterX11Client(id)
		}
	}
}

func handleX11Connection(conn net.Conn) {
	clientID := hub.registerX11Client(conn)
	defer hub.unregisterX11Client(clientID)

	buf := make([]byte, 65536)
	for {
		n, err := conn.Read(buf)
		if n > 0 {
			// Frame: [1 byte type = 2][4 bytes id][n bytes data]
			packet := make([]byte, 5+n)
			packet[0] = MsgData
			binary.BigEndian.PutUint32(packet[1:5], clientID)
			copy(packet[5:], buf[:n])
			hub.broadcastToBrowsers(packet)
		}
		if err != nil {
			if err != io.EOF {
				log.Printf("[X11] Client #%d read error: %v", clientID, err)
			}
			break
		}
	}
}

func handleWS(w http.ResponseWriter, r *http.Request) {
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("[WS] Upgrade error: %v", err)
		return
	}
	hub.registerBrowser(ws)
	defer hub.unregisterBrowser(ws)

	for {
		msgType, data, err := ws.ReadMessage()
		if err != nil {
			break
		}
		if msgType != websocket.BinaryMessage || len(data) < 5 {
			continue
		}

		op := data[0]
		targetClientID := binary.BigEndian.Uint32(data[1:5])
		payload := data[5:]

		switch op {
		case MsgData:
			hub.sendToX11Client(targetClientID, payload)
		case MsgDisconnect:
			hub.unregisterX11Client(targetClientID)
		}
	}
}

var (
	launchedCmdsMu sync.Mutex
	launchedCmds   []*exec.Cmd
)

func handleLaunch(displayNum int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		app := r.URL.Query().Get("app")
		if app == "" {
			http.Error(w, "missing app param", http.StatusBadRequest)
			return
		}

		// Resolve tk_demo.tcl location
		tkScript := "/app/scripts/tk_demo.tcl"
		if _, err := os.Stat(tkScript); os.IsNotExist(err) {
			if _, err := os.Stat("scripts/tk_demo.tcl"); err == nil {
				tkScript = "scripts/tk_demo.tcl"
			} else if _, err := os.Stat("../../scripts/tk_demo.tcl"); err == nil {
				tkScript = "../../scripts/tk_demo.tcl"
			} else {
				tkScript = "/home/dsv/work/x-svelte/scripts/tk_demo.tcl"
			}
		}

		// Security: only allow safe known demo binaries or simple args
		allowed := map[string][]string{
			"xmessage":      {"xmessage", "-center", "Hello from X11 on Svelte 5!"},
			"xeyes":         {"xeyes"},
			"xdpyinfo":      {"xdpyinfo"},
			"xprop":         {"xprop", "-root"},
			"xev":           {"xev"},
			"xlsclients":    {"xlsclients"},
			"xcalc":         {"xcalc"},
			"xterm":         {"xterm"},
			"top":           {"xterm", "-title", "xterm (top)", "-e", "top"},
			"mc":            {"xterm", "-title", "xterm (Midnight Commander)", "-e", "mc"},
			"xlogo":         {"xlogo"},
			"xclock":        {"xclock"},
			"xclock-dig":    {"xclock", "-digital", "-update", "1"},
			"xload":         {"xload"},
			"xedit":         {"xedit", "-xrm", "*geometry: 500x400"},
			"xgc":           {"xgc"},
			"oneko":         {"oneko"},
			"xosview":       {"xosview"},
			"tk_demo":       {"wish", tkScript},
			"wish":          {"wish"},
			"wine_mine":     {"wine", "winemine.exe"},
			"winemine":      {"wine", "winemine.exe"},
			"wine_notepad":  {"wine", "notepad.exe"},
			"notepad":       {"wine", "notepad.exe"},
			"wine_wordpad":  {"wine", "wordpad.exe"},
			"wordpad":       {"wine", "wordpad.exe"},
			"wine_regedit":  {"wine", "regedit.exe"},
			"regedit":       {"wine", "regedit.exe"},
			"wine_calc":     {"xcalc"},
			"calc":          {"xcalc"},
			"wine_cfg":      {"wine", "winecfg.exe"},
			"winecfg":       {"wine", "winecfg.exe"},
			"wine_file":     {"wine", "winefile.exe"},
			"winefile":      {"wine", "winefile.exe"},
			"glxgears":      {"glxgears"},
			"glxinfo":       {"xterm", "-title", "GLX Info", "-hold", "-e", "glxinfo"},
		}

		args, ok := allowed[app]
		if !ok {
			http.Error(w, "app not in allowlist", http.StatusForbidden)
			return
		}

		if args[0] == "oneko" {
			if p, err := exec.LookPath("oneko"); err == nil {
				args[0] = p
			} else if _, err := os.Stat("/usr/games/oneko"); err == nil {
				args[0] = "/usr/games/oneko"
			}
		}

		cmd := exec.Command(args[0], args[1:]...)
		cmdEnv := append(os.Environ(),
			fmt.Sprintf("DISPLAY=:%d", displayNum),
			"WINEDEBUG=-all",
		)
		if os.Getenv("WINEPREFIX") == "" {
			if homeDir, err := os.UserHomeDir(); err == nil && homeDir != "" {
				cmdEnv = append(cmdEnv, "WINEPREFIX="+filepath.Join(homeDir, ".wine"))
			} else {
				cmdEnv = append(cmdEnv, "WINEPREFIX=/tmp/.wine")
			}
		}
		// Include local bin paths if present
		extraPaths := []string{"/opt/wine-devel/bin", "/usr/games", "/app/bin"}
		if homeDir, err := os.UserHomeDir(); err == nil && homeDir != "" {
			extraPaths = append([]string{filepath.Join(homeDir, ".local/bin")}, extraPaths...)
		}
		currentPath := os.Getenv("PATH")
		for _, ep := range extraPaths {
			if fi, err := os.Stat(ep); err == nil && fi.IsDir() {
				currentPath = ep + ":" + currentPath
			}
		}
		cmdEnv = append(cmdEnv, "PATH="+currentPath)

		// Set library paths if available
		if homeDir, err := os.UserHomeDir(); err == nil && homeDir != "" {
			localLib := filepath.Join(homeDir, ".local/lib")
			if fi, err := os.Stat(localLib); err == nil && fi.IsDir() {
				cmdEnv = append(cmdEnv, "LD_LIBRARY_PATH="+localLib+":"+os.Getenv("LD_LIBRARY_PATH"))
			}
			tclPath := filepath.Join(homeDir, ".local/usr/share/tcltk/tcl8.6")
			if fi, err := os.Stat(tclPath); err == nil && fi.IsDir() {
				cmdEnv = append(cmdEnv, "TCL_LIBRARY="+tclPath)
			}
			tkPath := filepath.Join(homeDir, ".local/usr/share/tcltk/tk8.6")
			if fi, err := os.Stat(tkPath); err == nil && fi.IsDir() {
				cmdEnv = append(cmdEnv, "TK_LIBRARY="+tkPath)
			}
		}

		cmd.Env = cmdEnv

		launchedCmdsMu.Lock()
		launchedCmds = append(launchedCmds, cmd)
		launchedCmdsMu.Unlock()

		go func() {
			out, err := cmd.CombinedOutput()
			if err != nil {
				log.Printf("[Launch] Command %q exited with error: %v, out: %s", app, err, string(out))
			} else {
				log.Printf("[Launch] Command %q completed successfully: %s", app, string(out))
			}
		}()

		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"status":"launched","app":%q,"display":":%d"}`+"\n", app, displayNum)
	}
}

func main() {
	defaultBind := os.Getenv("X_SVELTE_BIND")
	if defaultBind == "" {
		defaultBind = "127.0.0.1"
	}
	bindAddr := flag.String("bind", defaultBind, "Bind address for X11 TCP and HTTP/WebSocket servers")
	wsPort := flag.Int("ws-port", 6080, "HTTP/WebSocket port")
	displayNum := flag.Int("display", 10, "X11 display number (port 6000 + display)")
	staticDir := flag.String("static", "../../client/dist", "Path to client static files")
	flag.Parse()

	// Ensure /opt/wine-devel/bin, /usr/games, and local paths are in process PATH for exec.LookPath
	pathList := []string{"/opt/wine-devel/bin", "/usr/games", "/app/bin"}
	if homeDir, err := os.UserHomeDir(); err == nil && homeDir != "" {
		pathList = append([]string{filepath.Join(homeDir, ".local/bin")}, pathList...)
	}
	for _, p := range pathList {
		if fi, err := os.Stat(p); err == nil && fi.IsDir() {
			if !strings.Contains(os.Getenv("PATH"), p) {
				_ = os.Setenv("PATH", p+":"+os.Getenv("PATH"))
			}
		}
	}

	// In container environments, set as child subreaper and reap adopted zombie children
	const prSetChildSubreaper = 36
	_, _, _ = syscall.RawSyscall(syscall.SYS_PRCTL, prSetChildSubreaper, 1, 0)
	go func() {
		c := make(chan os.Signal, 32)
		signal.Notify(c, syscall.SIGCHLD)
		for range c {
			for {
				var status syscall.WaitStatus
				pid, err := syscall.Wait4(-1, &status, syscall.WNOHANG, nil)
				if err != nil || pid <= 0 {
					break
				}
			}
		}
	}()

	x11Port := 6000 + *displayNum

	// 1. Start TCP listener for X11 clients
	tcpAddr := fmt.Sprintf("%s:%d", *bindAddr, x11Port)
	tcpListener, err := net.Listen("tcp", tcpAddr)
	if err != nil {
		log.Fatalf("Failed to listen on TCP %s: %v", tcpAddr, err)
	}
	log.Printf("[X11] Listening on TCP %s (DISPLAY=:%d)", tcpAddr, *displayNum)

	go func() {
		for {
			conn, err := tcpListener.Accept()
			if err != nil {
				log.Printf("[X11] TCP accept error: %v", err)
				return
			}
			go handleX11Connection(conn)
		}
	}()

	// 2. Start UNIX domain socket listener for local clients
	unixDir := "/tmp/.X11-unix"
	_ = os.MkdirAll(unixDir, 0777)
	unixPath := filepath.Join(unixDir, fmt.Sprintf("X%d", *displayNum))
	_ = os.Remove(unixPath)

	unixListener, err := net.Listen("unix", unixPath)
	if err == nil {
		_ = os.Chmod(unixPath, 0777)
		log.Printf("[X11] Listening on UNIX socket %s", unixPath)
		go func() {
			for {
				conn, err := unixListener.Accept()
				if err != nil {
					return
				}
				go handleX11Connection(conn)
			}
		}()
	} else {
		log.Printf("[X11] Note: UNIX socket %s could not be created: %v (TCP only)", unixPath, err)
	}

	// 3. HTTP and WebSocket routes
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", handleWS)
	mux.HandleFunc("/api/launch", handleLaunch(*displayNum))
	mux.HandleFunc("/api/kill-all", func(w http.ResponseWriter, r *http.Request) {
		launchedCmdsMu.Lock()
		defer launchedCmdsMu.Unlock()
		count := 0
		for _, cmd := range launchedCmds {
			if cmd != nil && cmd.Process != nil {
				_ = cmd.Process.Kill()
				count++
			}
		}
		launchedCmds = nil

		// Terminate wineserver and X11 child processes
		_ = exec.Command("wineserver", "-k").Run()
		for _, bin := range []string{"winemine", "notepad", "winefile", "xterm", "xeyes", "xcalc", "xclock", "xlogo", "oneko", "wish"} {
			_ = exec.Command("pkill", "-9", "-f", bin).Run()
		}

		// Close any open X11 client connections
		hub.mu.Lock()
		for id, conn := range hub.x11Clients {
			delete(hub.x11Clients, id)
			_ = conn.Close()
		}
		hub.mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"status":"killed","count":%d}`+"\n", count)
	})
	mux.HandleFunc("/api/status", func(w http.ResponseWriter, r *http.Request) {
		hub.mu.RLock()
		defer hub.mu.RUnlock()
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"display":":%d","browsers":%d,"x11_clients":%d}`+"\n",
			*displayNum, len(hub.browserConns), len(hub.x11Clients))
	})

	// Static file handler
	if stat, err := os.Stat(*staticDir); err == nil && stat.IsDir() {
		log.Printf("[HTTP] Serving static files from %s", *staticDir)
		mux.Handle("/", http.FileServer(http.Dir(*staticDir)))
	} else {
		log.Printf("[HTTP] Static directory %s not found; serving placeholder", *staticDir)
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			w.Write([]byte(`<!DOCTYPE html>
<html>
<head><title>X-Svelte Bridge</title></head>
<body style="font-family:sans-serif;background:#1e1e2e;color:#cdd6f4;padding:2rem;">
  <h2>X-Svelte Remote Display Server Bridge</h2>
  <p>X11 listening on <code>DISPLAY=:` + fmt.Sprintf("%d", *displayNum) + `</code></p>
  <p>WebSocket endpoint: <code>/ws</code></p>
  <p>Start the Vite dev server with <code>cd client && npm run dev</code></p>
</body>
</html>`))
		})
	}

	httpAddr := fmt.Sprintf("%s:%d", *bindAddr, *wsPort)
	log.Printf("[HTTP] Web/WS server running at http://%s:%d", *bindAddr, *wsPort)
	if err := http.ListenAndServe(httpAddr, mux); err != nil {
		log.Fatalf("HTTP server error: %v", err)
	}
}
