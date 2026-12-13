import Cocoa
import WebKit
import Network
import CoreImage

// Custom URL scheme handler serving bundled Resources/web/ under recalldeck://app/
class LocalWebSchemeHandler: NSObject, WKURLSchemeHandler {
    let webRoot: URL

    init(webRoot: URL) {
        self.webRoot = webRoot
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let reqURL = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: "RecallDeck", code: 400))
            return
        }

        var path = reqURL.path
        if path.isEmpty || path == "/" {
            path = "/index.html"
        }
        let relPath = String(path.dropFirst())
        let fileURL = webRoot.appendingPathComponent(relPath).standardizedFileURL

        guard fileURL.path.hasPrefix(webRoot.standardizedFileURL.path),
              let data = try? Data(contentsOf: fileURL) else {
            urlSchemeTask.didFailWithError(NSError(domain: "RecallDeck", code: 404))
            return
        }

        let mime = mimeType(for: fileURL.pathExtension)
        let response = URLResponse(
            url: reqURL,
            mimeType: mime,
            expectedContentLength: data.count,
            textEncodingName: mime.hasPrefix("text/") || mime.contains("javascript") || mime.contains("json") ? "utf-8" : nil
        )
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

func mimeType(for ext: String) -> String {
    switch ext.lowercased() {
    case "html": return "text/html"
    case "css": return "text/css"
    case "js": return "application/javascript"
    case "json": return "application/json"
    case "png": return "image/png"
    case "svg": return "image/svg+xml"
    case "ico": return "image/x-icon"
    default: return "application/octet-stream"
    }
}

func httpContentType(for ext: String) -> String {
    let base = mimeType(for: ext)
    if base.hasPrefix("text/") || base.contains("javascript") || base.contains("json") {
        return "\(base); charset=utf-8"
    }
    return base
}

func getWiFiIPv4Address() -> String? {
    var ifaddr: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&ifaddr) == 0, let firstAddr = ifaddr else { return nil }
    defer { freeifaddrs(ifaddr) }

    var fallback: String? = nil
    var ptr: UnsafeMutablePointer<ifaddrs>? = firstAddr
    while let current = ptr {
        let flags = Int32(current.pointee.ifa_flags)
        let addr = current.pointee.ifa_addr
        if (flags & (IFF_UP | IFF_RUNNING)) == (IFF_UP | IFF_RUNNING),
           (flags & IFF_LOOPBACK) == 0,
           let addr = addr, addr.pointee.sa_family == UInt8(AF_INET) {
            let name = String(cString: current.pointee.ifa_name)
            var hostname = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(addr, socklen_t(addr.pointee.sa_len), &hostname, socklen_t(hostname.count), nil, 0, NI_NUMERICHOST) == 0 {
                let ip = String(cString: hostname)
                if name == "en0" { return ip }
                if fallback == nil && (name.hasPrefix("en") || name.hasPrefix("bridge")) {
                    fallback = ip
                }
            }
        }
        ptr = current.pointee.ifa_next
    }
    return fallback
}

func generateQRCodeBase64(for text: String) -> String? {
    guard let data = text.data(using: .utf8),
          let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
    filter.setValue(data, forKey: "inputMessage")
    filter.setValue("M", forKey: "inputCorrectionLevel")
    guard let outputImage = filter.outputImage else { return nil }
    let scaled = outputImage.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
    let context = CIContext()
    guard let cgImage = context.createCGImage(scaled, from: scaled.extent) else { return nil }
    let rep = NSBitmapImageRep(cgImage: cgImage)
    return rep.representation(using: .png, properties: [:])?.base64EncodedString()
}

// Embedded lightweight HTTP server for same-Wi-Fi iPhone <-> Mac instant sync
class LanSyncServer {
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "com.local.recalldeck.lansync")
    let webRoot: URL
    private(set) var port: UInt16 = 8792
    private(set) var isRunning = false
    var onSyncPayload: ((String, @escaping (String) -> Void) -> Void)?

    init(webRoot: URL) {
        self.webRoot = webRoot
    }

    func start(preferredPort: UInt16 = 8792) {
        tryStart(port: preferredPort, attemptsLeft: 5)
    }

    private func tryStart(port candidate: UInt16, attemptsLeft: Int) {
        guard let nwPort = NWEndpoint.Port(rawValue: candidate) else { return }
        do {
            let l = try NWListener(using: .tcp, on: nwPort)
            l.stateUpdateHandler = { [weak self] state in
                guard let self = self else { return }
                switch state {
                case .ready:
                    self.port = candidate
                    self.isRunning = true
                case .failed:
                    self.isRunning = false
                    l.cancel()
                    if attemptsLeft > 0 {
                        self.tryStart(port: candidate + 1, attemptsLeft: attemptsLeft - 1)
                    }
                case .cancelled:
                    self.isRunning = false
                default:
                    break
                }
            }
            l.newConnectionHandler = { [weak self] conn in
                self?.handleConnection(conn)
            }
            listener = l
            l.start(queue: queue)
        } catch {
            if attemptsLeft > 0 {
                tryStart(port: candidate + 1, attemptsLeft: attemptsLeft - 1)
            }
        }
    }

    func stop() {
        listener?.cancel()
        listener = nil
        isRunning = false
    }

    private func handleConnection(_ conn: NWConnection) {
        conn.start(queue: queue)
        receiveRequest(conn, buffer: Data())
    }

    private func receiveRequest(_ conn: NWConnection, buffer: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self = self else { return }
            var acc = buffer
            if let d = data { acc.append(d) }

            let sep = Data("\r\n\r\n".utf8)
            if let range = acc.range(of: sep) {
                let headerData = acc.subdata(in: 0..<range.lowerBound)
                let bodyStart = range.upperBound
                let headerStr = String(data: headerData, encoding: .utf8) ?? ""
                let lines = headerStr.components(separatedBy: "\r\n")
                var contentLength = 0
                for line in lines.dropFirst() {
                    let parts = line.split(separator: ":", maxSplits: 1)
                    if parts.count == 2 && parts[0].trimmingCharacters(in: .whitespaces).lowercased() == "content-length" {
                        contentLength = Int(parts[1].trimmingCharacters(in: .whitespaces)) ?? 0
                    }
                }

                if acc.count - bodyStart >= contentLength {
                    let bodyData = acc.subdata(in: bodyStart..<(bodyStart + contentLength))
                    self.routeRequest(conn: conn, requestLine: lines.first ?? "", body: bodyData)
                    return
                }
            }

            if isComplete || error != nil {
                conn.cancel()
                return
            }
            if acc.count > 20 * 1024 * 1024 {
                self.sendResponse(conn, status: "413 Payload Too Large", contentType: "text/plain", body: Data("Too large".utf8))
                return
            }
            self.receiveRequest(conn, buffer: acc)
        }
    }

    private func routeRequest(conn: NWConnection, requestLine: String, body: Data) {
        let parts = requestLine.split(separator: " ")
        guard parts.count >= 2 else {
            sendResponse(conn, status: "400 Bad Request", contentType: "text/plain", body: Data("Bad Request".utf8))
            return
        }
        let method = String(parts[0]).uppercased()
        let rawTarget = String(parts[1])
        let pathOnly = rawTarget.split(separator: "?", maxSplits: 1).first.map(String.init) ?? "/"

        if method == "OPTIONS" {
            sendResponse(conn, status: "204 No Content", contentType: "text/plain", body: Data())
            return
        }

        if method == "GET" && pathOnly == "/api/ping" {
            let info = "{\"ok\":true,\"app\":\"RecallDeck\",\"port\":\(port)}"
            sendResponse(conn, status: "200 OK", contentType: "application/json; charset=utf-8", body: Data(info.utf8))
            return
        }

        if method == "POST" && pathOnly == "/api/sync" {
            let bodyStr = String(data: body, encoding: .utf8) ?? "{}"
            guard let handler = onSyncPayload else {
                sendResponse(conn, status: "503 Service Unavailable", contentType: "application/json", body: Data("{\"ok\":false}".utf8))
                return
            }
            handler(bodyStr) { [weak self] resultJson in
                self?.sendResponse(conn, status: "200 OK", contentType: "application/json; charset=utf-8", body: Data(resultJson.utf8))
            }
            return
        }

        if method == "GET" {
            var rel = pathOnly == "/" ? "index.html" : String(pathOnly.dropFirst())
            rel = rel.removingPercentEncoding ?? rel
            let fileURL = webRoot.appendingPathComponent(rel).standardizedFileURL
            if fileURL.path.hasPrefix(webRoot.standardizedFileURL.path),
               let fileData = try? Data(contentsOf: fileURL) {
                sendResponse(conn, status: "200 OK", contentType: httpContentType(for: fileURL.pathExtension), body: fileData)
                return
            }
            sendResponse(conn, status: "404 Not Found", contentType: "text/plain", body: Data("Not Found".utf8))
            return
        }

        sendResponse(conn, status: "405 Method Not Allowed", contentType: "text/plain", body: Data())
    }

    private func sendResponse(_ conn: NWConnection, status: String, contentType: String, body: Data) {
        var headers = "HTTP/1.1 \(status)\r\n"
        headers += "Content-Type: \(contentType)\r\n"
        headers += "Content-Length: \(body.count)\r\n"
        headers += "Access-Control-Allow-Origin: *\r\n"
        headers += "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
        headers += "Access-Control-Allow-Headers: Content-Type\r\n"
        headers += "Cache-Control: no-store\r\n"
        headers += "Connection: close\r\n\r\n"

        var payload = Data(headers.utf8)
        payload.append(body)
        conn.send(content: payload, completion: .contentProcessed { _ in
            conn.cancel()
        })
    }
}

class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKUIDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var stateFileURL: URL!
    var backupFileURL: URL!
    var lanServer: LanSyncServer!

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupStoragePaths()
        setupMenuBar()
        setupWindowAndWebView()
        setupLanServer()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        lanServer?.stop()
        return true
    }

    private func setupStoragePaths() {
        let fm = FileManager.default
        let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let dir = appSupport.appendingPathComponent("RecallDeck", isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        stateFileURL = dir.appendingPathComponent("state.json")
        backupFileURL = dir.appendingPathComponent("state.bak.json")
    }

    private func setupLanServer() {
        let webRoot = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true)
        lanServer = LanSyncServer(webRoot: webRoot)
        lanServer.onSyncPayload = { [weak self] incomingJson, reply in
            guard let self = self else {
                reply("{\"ok\":false,\"error\":\"App unavailable\"}")
                return
            }
            DispatchQueue.main.async {
                let js = "window.__handleIncomingLanSync && window.__handleIncomingLanSync(\(self.jsonLiteral(incomingJson)));"
                self.webView.evaluateJavaScript(js) { result, error in
                    if let resultStr = result as? String {
                        reply(resultStr)
                    } else {
                        reply("{\"ok\":false,\"error\":\"Sync hook failed\"}")
                    }
                }
            }
        }
        lanServer.start(preferredPort: 8792)
    }

    private func setupMenuBar() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关于 RecallDeck", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "隐藏 RecallDeck", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "退出 RecallDeck", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        let windowMenuItem = NSMenuItem()
        mainMenu.addItem(windowMenuItem)
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenuItem.submenu = windowMenu

        NSApp.mainMenu = mainMenu
    }

    private func setupWindowAndWebView() {
        let config = WKWebViewConfiguration()
        let contentController = WKUserContentController()
        contentController.add(self, name: "nativeStore")
        contentController.add(self, name: "nativeExport")
        contentController.add(self, name: "nativeLan")
        contentController.add(self, name: "nativeUpdate")
        config.userContentController = contentController

        let webRoot = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true)
        config.setURLSchemeHandler(LocalWebSchemeHandler(webRoot: webRoot), forURLScheme: "recalldeck")

        let rect = NSRect(x: 0, y: 0, width: 1080, height: 780)
        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "RecallDeck · 智能翻卡背词"
        window.backgroundColor = NSColor(calibratedRed: 0.965, green: 0.969, blue: 0.976, alpha: 1.0)
        window.minSize = NSSize(width: 420, height: 600)
        window.center()
        window.setFrameAutosaveName("RecallDeckMainWindow")

        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.uiDelegate = self
        webView.navigationDelegate = self

        window.contentView?.addSubview(webView)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        let startURL = URL(string: "recalldeck://app/index.html")!
        webView.load(URLRequest(url: startURL))
    }

    // MARK: - Native Bridges
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "nativeStore", let body = message.body as? [String: Any], let action = body["action"] as? String {
            if action == "load", let cb = body["callback"] as? String {
                let jsonStr = readStateFromDisk()
                let encoded = (try? JSONSerialization.data(withJSONObject: [jsonStr as Any]))
                    .flatMap { String(data: $0, encoding: .utf8) } ?? "[null]"
                let js = "window[\(jsonLiteral(cb))] && window[\(jsonLiteral(cb))](\(encoded)[0]);"
                DispatchQueue.main.async {
                    self.webView.evaluateJavaScript(js, completionHandler: nil)
                }
            } else if action == "save", let payload = body["payload"] as? String {
                writeStateToDisk(payload)
            }
        } else if message.name == "nativeLan", let body = message.body as? [String: Any],
                  let cb = body["callback"] as? String {
            let ip = getWiFiIPv4Address()
            let port = lanServer?.port ?? 8792
            let running = lanServer?.isRunning ?? false
            let url = ip != nil ? "http://\(ip!):\(port)" : ""
            let qr = !url.isEmpty ? (generateQRCodeBase64(for: url) ?? "") : ""
            let infoDict: [String: Any] = [
                "running": running,
                "url": url,
                "port": Int(port),
                "qrBase64": qr
            ]
            let jsonStr = (try? JSONSerialization.data(withJSONObject: infoDict))
                .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
            let js = "window[\(jsonLiteral(cb))] && window[\(jsonLiteral(cb))](\(jsonLiteral(jsonStr)));"
            DispatchQueue.main.async {
                self.webView.evaluateJavaScript(js, completionHandler: nil)
            }
        } else if message.name == "nativeUpdate", let body = message.body as? [String: Any],
                  let action = body["action"] as? String, action == "downloadAndInstall",
                  let zipUrl = body["zipUrl"] as? String {
            handleNativeUpdate(zipUrlStr: zipUrl)
        } else if message.name == "nativeExport", let body = message.body as? [String: Any],
                  let filename = body["filename"] as? String,
                  let content = body["content"] as? String {
            DispatchQueue.main.async {
                let panel = NSSavePanel()
                panel.nameFieldStringValue = filename
                panel.canCreateDirectories = true
                if panel.runModal() == .OK, let dest = panel.url {
                    try? content.data(using: .utf8)?.write(to: dest, options: .atomic)
                }
            }
        }
    }

    private func reportUpdateProgress(_ msg: String, isError: Bool = false) {
        let js = "window.__onNativeUpdateProgress && window.__onNativeUpdateProgress(\(jsonLiteral(msg)), \(isError ? "true" : "false"));"
        DispatchQueue.main.async {
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func runShellTool(_ path: String, args: [String]) -> Int32 {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        do {
            try p.run()
            p.waitUntilExit()
            return p.terminationStatus
        } catch {
            return -1
        }
    }

    private func handleNativeUpdate(zipUrlStr: String) {
        guard zipUrlStr.hasPrefix("https://github.com/boyuhappy2018-eng/RecallDeck/"),
              let url = URL(string: zipUrlStr) else {
            reportUpdateProgress("无效的更新下载地址", isError: true)
            return
        }

        reportUpdateProgress("正在连接 GitHub 下载…")
        let task = URLSession.shared.downloadTask(with: url) { [weak self] tempURL, response, error in
            guard let self = self else { return }
            if let error = error {
                self.reportUpdateProgress("下载失败：\(error.localizedDescription)", isError: true)
                return
            }
            guard let tempURL = tempURL,
                  let httpResp = response as? HTTPURLResponse,
                  (200...299).contains(httpResp.statusCode) else {
                self.reportUpdateProgress("下载更新包失败（请稍后重试）", isError: true)
                return
            }

            self.reportUpdateProgress("正在校验并安装更新…")
            let fm = FileManager.default
            let workDir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("RecallDeck_upd_\(ProcessInfo.processInfo.processIdentifier)")
            try? fm.removeItem(at: workDir)
            try? fm.createDirectory(at: workDir, withIntermediateDirectories: true)

            let zipFile = workDir.appendingPathComponent("update.zip")
            try? fm.moveItem(at: tempURL, to: zipFile)

            let extractDir = workDir.appendingPathComponent("out")
            try? fm.createDirectory(at: extractDir, withIntermediateDirectories: true)

            guard self.runShellTool("/usr/bin/ditto", args: ["-xk", zipFile.path, extractDir.path]) == 0 else {
                self.reportUpdateProgress("解压更新包失败", isError: true)
                return
            }

            let newApp = extractDir.appendingPathComponent("RecallDeck.app")
            guard fm.fileExists(atPath: newApp.path) else {
                self.reportUpdateProgress("更新包内未找到 RecallDeck.app", isError: true)
                return
            }

            _ = self.runShellTool("/usr/bin/xattr", args: ["-cr", newApp.path])
            guard self.runShellTool("/usr/bin/codesign", args: ["--verify", "--deep", "--strict", newApp.path]) == 0 else {
                self.reportUpdateProgress("更新包签名校验未通过", isError: true)
                return
            }

            let sysDest = URL(fileURLWithPath: "/Applications/RecallDeck.app")
            try? fm.removeItem(at: sysDest)
            _ = self.runShellTool("/usr/bin/ditto", args: ["--norsrc", newApp.path, sysDest.path])
            _ = self.runShellTool("/usr/bin/xattr", args: ["-cr", sysDest.path])

            let currentBundle = Bundle.main.bundleURL.standardizedFileURL
            if currentBundle.path != sysDest.path && currentBundle.path.hasSuffix(".app") {
                try? fm.removeItem(at: currentBundle)
                _ = self.runShellTool("/usr/bin/ditto", args: ["--norsrc", newApp.path, currentBundle.path])
                _ = self.runShellTool("/usr/bin/xattr", args: ["-cr", currentBundle.path])
            }

            try? fm.removeItem(at: workDir)
            self.reportUpdateProgress("更新完成，正在重启…")

            let relaunchTarget = sysDest.path
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                self.lanServer?.stop()
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/bin/sh")
                p.arguments = ["-c", "sleep 0.6 && open -n \"\(relaunchTarget)\""]
                try? p.run()
                NSApp.terminate(nil)
            }
        }
        task.resume()
    }

    private func jsonLiteral(_ s: String) -> String {
        let data = try! JSONSerialization.data(withJSONObject: [s])
        let arr = String(data: data, encoding: .utf8)!
        return String(arr.dropFirst().dropLast())
    }

    private func readStateFromDisk() -> String? {
        if let s = try? String(contentsOf: stateFileURL, encoding: .utf8), !s.isEmpty {
            return s
        }
        if let b = try? String(contentsOf: backupFileURL, encoding: .utf8), !b.isEmpty {
            return b
        }
        return nil
    }

    private func writeStateToDisk(_ json: String) {
        guard let data = json.data(using: .utf8) else { return }
        if FileManager.default.fileExists(atPath: stateFileURL.path) {
            try? FileManager.default.removeItem(at: backupFileURL)
            try? FileManager.default.copyItem(at: stateFileURL, to: backupFileURL)
        }
        try? data.write(to: stateFileURL, options: .atomic)
    }

    // MARK: - Native UI Panels
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "RecallDeck"
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "请确认"
        alert.informativeText = message
        alert.addButton(withTitle: "确认")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { resp in
            completionHandler(resp == .alertFirstButtonReturn)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert()
        alert.messageText = prompt
        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        input.stringValue = defaultText ?? ""
        alert.accessoryView = input
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { resp in
            completionHandler(resp == .alertFirstButtonReturn ? input.stringValue : nil)
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
