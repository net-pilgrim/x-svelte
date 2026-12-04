const std = @import("std");
const net = std.net;
const posix = std.posix;

const MSG_CONNECT: u8 = 1;
const MSG_DATA: u8 = 2;
const MSG_DISCONNECT: u8 = 3;

const MAGIC_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const Hub = struct {
    mutex: std.Thread.Mutex = .{},
    allocator: std.mem.Allocator,
    browser_stream: ?net.Stream = null,
    clients: std.AutoHashMap(u32, net.Stream),
    next_client_id: u32 = 1,
    display_num: u32 = 10,

    pub fn init(allocator: std.mem.Allocator, display_num: u32) Hub {
        return .{
            .allocator = allocator,
            .clients = std.AutoHashMap(u32, net.Stream).init(allocator),
            .display_num = display_num,
        };
    }

    pub fn setBrowser(self: *Hub, stream: net.Stream) void {
        self.mutex.lock();
        if (self.browser_stream) |old| {
            old.close();
        }
        self.browser_stream = stream;
        std.debug.print("[Hub] Browser connected!\n", .{});

        var it = self.clients.iterator();
        while (it.next()) |entry| {
            var msg: [5]u8 = undefined;
            msg[0] = MSG_CONNECT;
            std.mem.writeInt(u32, msg[1..5], entry.key_ptr.*, .big);
            sendWsBinary(stream, &msg) catch {};
        }
        self.mutex.unlock();
    }

    pub fn clearBrowser(self: *Hub, stream: net.Stream) void {
        self.mutex.lock();
        defer self.mutex.unlock();
        if (self.browser_stream) |b| {
            if (b.handle == stream.handle) {
                self.browser_stream = null;
                std.debug.print("[Hub] Browser disconnected\n", .{});
            }
        }
    }

    pub fn registerX11Client(self: *Hub, stream: net.Stream) !u32 {
        self.mutex.lock();
        const id = self.next_client_id;
        self.next_client_id += 1;
        try self.clients.put(id, stream);
        const b_stream = self.browser_stream;
        self.mutex.unlock();

        std.debug.print("[Hub] X11 client #{} connected\n", .{id});

        if (b_stream) |b| {
            var msg: [5]u8 = undefined;
            msg[0] = MSG_CONNECT;
            std.mem.writeInt(u32, msg[1..5], id, .big);
            sendWsBinary(b, &msg) catch {};
        }
        return id;
    }

    pub fn unregisterX11Client(self: *Hub, id: u32) void {
        self.mutex.lock();
        const removed = self.clients.fetchRemove(id);
        const b_stream = self.browser_stream;
        self.mutex.unlock();

        if (removed) |entry| {
            entry.value.close();
            std.debug.print("[Hub] X11 client #{} disconnected\n", .{id});
            if (b_stream) |b| {
                var msg: [5]u8 = undefined;
                msg[0] = MSG_DISCONNECT;
                std.mem.writeInt(u32, msg[1..5], id, .big);
                sendWsBinary(b, &msg) catch {};
            }
        }
    }

    pub fn sendToBrowser(self: *Hub, client_id: u32, data: []const u8) !void {
        self.mutex.lock();
        const b_stream = self.browser_stream;
        self.mutex.unlock();

        if (b_stream) |b| {
            const total_len = 5 + data.len;
            var packet = try self.allocator.alloc(u8, total_len);
            defer self.allocator.free(packet);
            packet[0] = MSG_DATA;
            std.mem.writeInt(u32, packet[1..5], client_id, .big);
            @memcpy(packet[5..], data);
            try sendWsBinary(b, packet);
        }
    }

    pub fn sendToX11Client(self: *Hub, client_id: u32, data: []const u8) void {
        self.mutex.lock();
        const client_stream = self.clients.get(client_id);
        self.mutex.unlock();

        if (client_stream) |s| {
            s.writeAll(data) catch {
                self.unregisterX11Client(client_id);
            };
        }
    }
};

fn sendWsBinary(stream: net.Stream, payload: []const u8) !void {
    var header_buf: [10]u8 = undefined;
    header_buf[0] = 0x82; // FIN=1, Opcode=2 (binary)

    var header_len: usize = 2;
    if (payload.len < 126) {
        header_buf[1] = @intCast(payload.len);
    } else if (payload.len <= 0xFFFF) {
        header_buf[1] = 126;
        std.mem.writeInt(u16, header_buf[2..4], @intCast(payload.len), .big);
        header_len = 4;
    } else {
        header_buf[1] = 127;
        std.mem.writeInt(u64, header_buf[2..10], @intCast(payload.len), .big);
        header_len = 10;
    }

    try stream.writeAll(header_buf[0..header_len]);
    try stream.writeAll(payload);
}

fn handleX11Conn(hub: *Hub, stream: net.Stream) void {
    const id = hub.registerX11Client(stream) catch {
        stream.close();
        return;
    };
    defer hub.unregisterX11Client(id);

    var buf: [65536]u8 = undefined;
    while (true) {
        const n = stream.read(&buf) catch break;
        if (n == 0) break;
        hub.sendToBrowser(id, buf[0..n]) catch break;
    }
}

fn getMimeType(path: []const u8) []const u8 {
    if (std.mem.endsWith(u8, path, ".html")) return "text/html";
    if (std.mem.endsWith(u8, path, ".js")) return "application/javascript";
    if (std.mem.endsWith(u8, path, ".css")) return "text/css";
    if (std.mem.endsWith(u8, path, ".svg")) return "image/svg+xml";
    if (std.mem.endsWith(u8, path, ".png")) return "image/png";
    if (std.mem.endsWith(u8, path, ".json")) return "application/json";
    return "application/octet-stream";
}

fn serveFile(allocator: std.mem.Allocator, stream: net.Stream, file_path: []const u8, content_type: []const u8) !bool {
    const file = std.fs.cwd().openFile(file_path, .{}) catch return false;
    defer file.close();

    const stat = try file.stat();
    const body = try file.readToEndAlloc(allocator, @intCast(stat.size));
    defer allocator.free(body);

    var hdr_buf: [256]u8 = undefined;
    const hdr = try std.fmt.bufPrint(
        &hdr_buf,
        "HTTP/1.1 200 OK\r\nContent-Type: {s}\r\nContent-Length: {d}\r\nConnection: close\r\n\r\n",
        .{ content_type, body.len },
    );
    try stream.writeAll(hdr);
    try stream.writeAll(body);
    return true;
}

fn handleHttpConn(hub: *Hub, allocator: std.mem.Allocator, stream: net.Stream) void {
    var req_buf: [4096]u8 = undefined;
    const n = stream.read(&req_buf) catch {
        stream.close();
        return;
    };
    if (n == 0) {
        stream.close();
        return;
    }

    const req = req_buf[0..n];

    // 1. WebSocket upgrade
    const is_ws = std.ascii.indexOfIgnoreCase(req, "upgrade: websocket") != null;
    if (is_ws) {
        const needle = "sec-websocket-key:";
        if (std.ascii.indexOfIgnoreCase(req, needle)) |idx| {
            var start = idx + needle.len;
            while (start < req.len and (req[start] == ' ' or req[start] == '\t')) : (start += 1) {}
            const end = std.mem.indexOfPos(u8, req, start, "\r\n") orelse (start + 24);
            const key = std.mem.trim(u8, req[start..end], " \t\r\n");

            var combined_buf: [128]u8 = undefined;
            const combined = std.fmt.bufPrint(&combined_buf, "{s}{s}", .{ key, MAGIC_WS_GUID }) catch return;

            var hash: [20]u8 = undefined;
            std.crypto.hash.Sha1.hash(combined, &hash, .{});

            var accept_buf: [32]u8 = undefined;
            const accept_str = std.base64.standard.Encoder.encode(&accept_buf, &hash);

            var response_buf: [512]u8 = undefined;
            const response = std.fmt.bufPrint(
                &response_buf,
                "HTTP/1.1 101 Switching Protocols\r\n" ++
                    "Upgrade: websocket\r\n" ++
                    "Connection: Upgrade\r\n" ++
                    "Sec-WebSocket-Accept: {s}\r\n\r\n",
                .{accept_str},
            ) catch return;

            stream.writeAll(response) catch return;

            hub.setBrowser(stream);
            defer hub.clearBrowser(stream);

            handleWsFrames(hub, allocator, stream);
            return;
        }
    }

    // 2. /api/status endpoint
    if (std.mem.startsWith(u8, req, "GET /api/status")) {
        var resp_buf: [256]u8 = undefined;
        const resp = std.fmt.bufPrint(
            &resp_buf,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n" ++
                "{{\"display\":\":{d}\",\"browsers\":{d},\"x11_clients\":{d}}}\n",
            .{ hub.display_num, if (hub.browser_stream != null) @as(usize, 1) else 0, hub.clients.count() },
        ) catch return;
        _ = stream.writeAll(resp) catch {};
        stream.close();
        return;
    }

    // 3. /api/launch?app=... endpoint
    if (std.mem.startsWith(u8, req, "GET /api/launch")) {
        const query_start = std.mem.indexOf(u8, req, "?app=");
        if (query_start) |q_idx| {
            const start = q_idx + 5;
            const end = std.mem.indexOfAnyPos(u8, req, start, " \r\n&") orelse (start + 16);
            const app_name = req[start..end];

            const display_env = std.fmt.allocPrint(allocator, "DISPLAY=:{d}", .{hub.display_num}) catch "";
            defer if (display_env.len > 0) allocator.free(display_env);

            var argv = std.ArrayList([]const u8).init(allocator);
            defer argv.deinit();

            if (std.mem.eql(u8, app_name, "xmessage")) {
                argv.appendSlice(&[_][]const u8{ "xmessage", "-center", "Hello from X11 on Svelte 5!" }) catch {};
            } else if (std.mem.eql(u8, app_name, "xeyes")) {
                argv.append("xeyes") catch {};
            } else if (std.mem.eql(u8, app_name, "xdpyinfo")) {
                argv.append("xdpyinfo") catch {};
            } else if (std.mem.eql(u8, app_name, "xcalc")) {
                argv.append("xcalc") catch {};
            } else if (std.mem.eql(u8, app_name, "xev")) {
                argv.append("xev") catch {};
            } else if (std.mem.eql(u8, app_name, "xterm")) {
                argv.append("xterm") catch {};
            } else if (std.mem.eql(u8, app_name, "top")) {
                argv.appendSlice(&[_][]const u8{ "xterm", "-title", "xterm (top)", "-e", "top" }) catch {};
            } else if (std.mem.eql(u8, app_name, "mc")) {
                argv.appendSlice(&[_][]const u8{ "xterm", "-title", "xterm (Midnight Commander)", "-e", "mc" }) catch {};
            } else if (std.mem.eql(u8, app_name, "xlogo")) {
                argv.append("xlogo") catch {};
            } else if (std.mem.eql(u8, app_name, "xclock")) {
                argv.append("xclock") catch {};
            } else if (std.mem.eql(u8, app_name, "xclock-dig")) {
                argv.appendSlice(&[_][]const u8{ "xclock", "-digital", "-update", "1" }) catch {};
            } else if (std.mem.eql(u8, app_name, "xload")) {
                argv.append("xload") catch {};
            } else if (std.mem.eql(u8, app_name, "xedit")) {
                argv.appendSlice(&[_][]const u8{ "xedit", "-xrm", "*geometry: 500x400" }) catch {};
            } else if (std.mem.eql(u8, app_name, "xgc")) {
                argv.append("xgc") catch {};
            } else if (std.mem.eql(u8, app_name, "oneko")) {
                argv.append("oneko") catch {};
            } else if (std.mem.eql(u8, app_name, "xosview")) {
                argv.append("xosview") catch {};
            } else if (std.mem.eql(u8, app_name, "wine_notepad") or std.mem.eql(u8, app_name, "notepad")) {
                argv.appendSlice(&[_][]const u8{ "wine", "notepad.exe" }) catch {};
            } else if (std.mem.eql(u8, app_name, "wine_mine") or std.mem.eql(u8, app_name, "winemine")) {
                argv.appendSlice(&[_][]const u8{ "wine", "winemine.exe" }) catch {};
            } else if (std.mem.eql(u8, app_name, "wine_calc") or std.mem.eql(u8, app_name, "calc")) {
                argv.appendSlice(&[_][]const u8{ "wine", "calc.exe" }) catch {};
            } else if (std.mem.eql(u8, app_name, "wine_cfg") or std.mem.eql(u8, app_name, "winecfg")) {
                argv.appendSlice(&[_][]const u8{ "wine", "winecfg.exe" }) catch {};
            } else if (std.mem.eql(u8, app_name, "wine_file") or std.mem.eql(u8, app_name, "winefile")) {
                argv.appendSlice(&[_][]const u8{ "wine", "winefile.exe" }) catch {};
            } else {
                _ = stream.writeAll("HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{\"error\":\"app not in allowlist\"}\n") catch {};
                stream.close();
                return;
            }

            if (argv.items.len > 0) {
                var child = std.process.Child.init(argv.items, allocator);
                child.spawn() catch {};
            }

            var resp_buf: [256]u8 = undefined;
            const resp = std.fmt.bufPrint(
                &resp_buf,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n" ++
                    "{{\"status\":\"launched\",\"app\":\"{s}\",\"display\":\":{d}\"}}\n",
                .{ app_name, hub.display_num },
            ) catch return;
            _ = stream.writeAll(resp) catch {};
            stream.close();
            return;
        }
    }

    // 4. Static file serving (HTML/CSS/JS)
    if (std.mem.startsWith(u8, req, "GET ")) {
        const start = 4;
        const end = std.mem.indexOfPos(u8, req, start, " ") orelse (start + 1);
        const raw_path = req[start..end];

        var rel_path: []const u8 = "index.html";
        if (!std.mem.eql(u8, raw_path, "/")) {
            rel_path = if (raw_path[0] == '/') raw_path[1..] else raw_path;
        }

        const mime = getMimeType(rel_path);

        // Try primary client/dist directory
        var path_buf: [512]u8 = undefined;
        if (std.fmt.bufPrint(&path_buf, "client/dist/{s}", .{rel_path})) |p| {
            if (serveFile(allocator, stream, p, mime) catch false) {
                stream.close();
                return;
            }
        } else |_| {}

        // Try relative ../../client/dist directory
        if (std.fmt.bufPrint(&path_buf, "../../client/dist/{s}", .{rel_path})) |p| {
            if (serveFile(allocator, stream, p, mime) catch false) {
                stream.close();
                return;
            }
        } else |_| {}

        // SPA fallback: serve index.html for navigation routes
        const served_index = (serveFile(allocator, stream, "client/dist/index.html", "text/html") catch false) or
            (serveFile(allocator, stream, "../../client/dist/index.html", "text/html") catch false);

        if (!served_index) {
            // Embedded fallback
            const body =
                "<!DOCTYPE html><html><head><title>X-Svelte Bridge (Zig)</title></head>" ++
                "<body style='font-family:sans-serif;background:#1e1e2e;color:#cdd6f4;padding:2rem;'>" ++
                "<h2>X-Svelte In-Browser X11 Display Server (Zig Bridge)</h2>" ++
                "<p>X11 Port: <code>6010 (DISPLAY=:10)</code></p>" ++
                "<p>WebSocket: <code>/ws</code></p>" ++
                "</body></html>";

            var resp_buf: [512]u8 = undefined;
            const resp = std.fmt.bufPrint(
                &resp_buf,
                "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {d}\r\nConnection: close\r\n\r\n{s}",
                .{ body.len, body },
            ) catch return;
            _ = stream.writeAll(resp) catch {};
        }
    }

    stream.close();
}

fn handleWsFrames(hub: *Hub, allocator: std.mem.Allocator, stream: net.Stream) void {
    while (true) {
        var hdr: [2]u8 = undefined;
        stream.reader().readNoEof(&hdr) catch break;

        const opcode = hdr[0] & 0x0F;
        if (opcode == 8) {
            break; // Close
        }

        const is_masked = (hdr[1] & 0x80) != 0;
        var len: u64 = hdr[1] & 0x7F;

        if (len == 126) {
            var ext: [2]u8 = undefined;
            stream.reader().readNoEof(&ext) catch break;
            len = std.mem.readInt(u16, &ext, .big);
        } else if (len == 127) {
            var ext: [8]u8 = undefined;
            stream.reader().readNoEof(&ext) catch break;
            len = std.mem.readInt(u64, &ext, .big);
        }

        var mask: [4]u8 = [_]u8{ 0, 0, 0, 0 };
        if (is_masked) {
            stream.reader().readNoEof(&mask) catch break;
        }

        const payload = allocator.alloc(u8, @intCast(len)) catch break;
        defer allocator.free(payload);

        stream.reader().readNoEof(payload) catch break;

        if (is_masked) {
            for (payload, 0..) |*b, i| {
                b.* ^= mask[i % 4];
            }
        }

        if (opcode == 2 and payload.len >= 5) {
            const op = payload[0];
            const client_id = std.mem.readInt(u32, payload[1..5], .big);
            const msg_data = payload[5..];

            if (op == MSG_DATA) {
                hub.sendToX11Client(client_id, msg_data);
            } else if (op == MSG_DISCONNECT) {
                hub.unregisterX11Client(client_id);
            }
        }
    }
}

pub fn main() !void {
    var gpa = std.heap.GeneralPurposeAllocator(.{}){};
    const allocator = gpa.allocator();

    var hub = Hub.init(allocator, 10);

    const bind_ip = std.posix.getenv("X_SVELTE_BIND") orelse "127.0.0.1";

    const x11_addr = try net.Address.parseIp4(bind_ip, 6010);
    var x11_server = try x11_addr.listen(.{ .reuse_address = true });
    defer x11_server.deinit();
    std.debug.print("[Zig Bridge] X11 listening on {s}:6010 (DISPLAY=:10)\n", .{bind_ip});

    const http_addr = try net.Address.parseIp4(bind_ip, 6080);
    var http_server = try http_addr.listen(.{ .reuse_address = true });
    defer http_server.deinit();
    std.debug.print("[Zig Bridge] HTTP/WS listening on http://{s}:6080\n", .{bind_ip});

    // Thread for X11 TCP listener
    _ = try std.Thread.spawn(.{}, struct {
        fn run(h: *Hub, s: *net.Server) void {
            while (true) {
                const conn = s.accept() catch continue;
                _ = std.Thread.spawn(.{}, struct {
                    fn runConn(hub_ptr: *Hub, stream: net.Stream) void {
                        handleX11Conn(hub_ptr, stream);
                    }
                }.runConn, .{ h, conn.stream }) catch {
                    conn.stream.close();
                };
            }
        }
    }.run, .{ &hub, &x11_server });

    // Main thread for HTTP/WS
    while (true) {
        const conn = try http_server.accept();
        _ = try std.Thread.spawn(.{}, struct {
            fn runHttp(hub_ptr: *Hub, alloc: std.mem.Allocator, stream: net.Stream) void {
                handleHttpConn(hub_ptr, alloc, stream);
            }
        }.runHttp, .{ &hub, allocator, conn.stream });
    }
}
