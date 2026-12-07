// A plain window over the given rectangle (x y width height from the top left), never focused: covers a browser window for covered-real.spec.ts.
import AppKit
let n = CommandLine.arguments.dropFirst().map { CGFloat(Double($0)!) }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let top = NSScreen.screens[0].frame.height
let window = NSWindow(contentRect: NSRect(x: n[0], y: top - n[1] - n[3], width: n[2], height: n[3]), styleMask: .borderless, backing: .buffered, defer: false)
window.isOpaque = true
window.backgroundColor = .darkGray
window.level = .floating
window.orderFrontRegardless()
app.run()
