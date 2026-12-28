// The screen of GitHub's macOS runners, before the window tests (release.yml, job unix, macOS only).
//
// In the third release run (2026-12-28) the Apple-silicon runner failed the two reader tests that had failed on
// Windows when its screen was 1024 x 768 (reader.spec.ts 459 and 531); the Intel runner passed them. The size of the
// runners' screens is not known. This prints the main display's size in points, as the window sees it; when it is
// smaller than the window tests need (1440 x 960) and GITHUB_ACTIONS is true, it lists the modes the display offers,
// switches to the smallest that is large enough (or else the largest) for this login session only, and prints the
// size again. It stores nothing. Without GITHUB_ACTIONS it only reads and checks, so it never changes a person's
// screen.
//
//   swift tools/platforms/ci-macos-screen.swift
//
// Exit 0 when the screen is large enough at the end, 1 otherwise. Not yet run on a Mac when written: release.yml runs
// it with continue-on-error, so the tests, not this step, decide.
import CoreGraphics
import Foundation

let needWidth = 1440, needHeight = 960
let display = CGMainDisplayID()

func points() -> (Int, Int) {
  let b = CGDisplayBounds(display)
  return (Int(b.width), Int(b.height))
}

func largeEnough(_ s: (Int, Int)) -> Bool { s.0 >= needWidth && s.1 >= needHeight }

let before = points()
print("screen: \(before.0) x \(before.1)")
if largeEnough(before) {
  print("large enough for the window tests (\(needWidth) x \(needHeight))")
  exit(0)
}
guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true" else {
  print("smaller than the window tests need (\(needWidth) x \(needHeight)); not changed outside GitHub's runners")
  exit(1)
}
let options = [kCGDisplayShowDuplicateLowResolutionModes: kCFBooleanTrue] as CFDictionary
guard let modes = CGDisplayCopyAllDisplayModes(display, options) as? [CGDisplayMode], !modes.isEmpty else {
  print("the display offers no modes")
  exit(1)
}
print("modes offered: " + modes.map { "\($0.width) x \($0.height)" }.joined(separator: ", "))
// The smallest mode that is large enough (review R5-7a-g-06), or else the largest there is.
let area = { (m: CGDisplayMode) in m.width * m.height }
let enough = modes.filter { $0.width >= needWidth && $0.height >= needHeight }
let best = enough.min { area($0) < area($1) } ?? modes.max { area($0) < area($1) }!
var config: CGDisplayConfigRef?
var err = CGBeginDisplayConfiguration(&config)
if err == .success {
  err = CGConfigureDisplayWithDisplayMode(config, display, best, nil)
}
if err == .success {
  err = CGCompleteDisplayConfiguration(config, .forSession)
} else {
  CGCancelDisplayConfiguration(config)
}
print("asked for \(best.width) x \(best.height); the configuration answered \(err.rawValue)")
let after = points()
print("screen now: \(after.0) x \(after.1)")
if largeEnough(after) {
  print("large enough for the window tests (\(needWidth) x \(needHeight))")
  exit(0)
}
print("still smaller than the window tests need (\(needWidth) x \(needHeight))")
exit(1)
