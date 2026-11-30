#!/bin/bash
set -euo pipefail
cat > "$RUNNER_TEMP/window.swift" <<'SWIFT'
import AppKit
import CoreGraphics
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 160, y: 160, width: 420, height: 140),
                      styleMask: [.titled], backing: .buffered, defer: false)
window.title = "PR 201741 runner capability probe"
window.backgroundColor = .systemPurple
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
try String(window.windowNumber).write(toFile: CommandLine.arguments[1], atomically: true, encoding: .utf8)
app.run()
SWIFT
swiftc "$RUNNER_TEMP/window.swift" -o "$RUNNER_TEMP/window"
record="$RUNNER_TEMP/probe-window-id"
"$RUNNER_TEMP/window" "$record" &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in {1..30}; do [[ -s "$record" ]] && break; sleep 1; done
test -s "$record"
sleep 2
/usr/sbin/screencapture -x -o -l "$(cat "$record")" probe.png
sips -g pixelWidth -g pixelHeight probe.png
