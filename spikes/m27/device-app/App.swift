import SwiftUI

// 引数 --check があれば、画面を写して Documents に置き、自分で終わる
@main struct HitokotoApp: App {
  var body: some Scene { WindowGroup { ContentView() } }
}

struct ContentView: View {
  @State private var count = 0
  var body: some View {
    VStack(spacing: 24) {
      Text("実機の確かめ").font(.largeTitle)
      Text("\(count) 回押しました").font(.title2)
      Button("押す") { count += 1; print("押した回数 \(count)") }.buttonStyle(.borderedProminent)
    }
    .task {
      guard CommandLine.arguments.contains("--check") else { return }
      try? await Task.sleep(for: .seconds(2))
      count = 3
      try? await Task.sleep(for: .seconds(1))
      check()
    }
  }
  @MainActor func check() {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    guard let window = scene?.windows.first else { print("画面がない"); exit(2) }
    let png = UIGraphicsImageRenderer(bounds: window.bounds).pngData { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
    try? png.write(to: docs.appendingPathComponent("check.png"))
    let d = UIDevice.current
    print("確かめ終わり \(d.model) \(d.systemName) \(d.systemVersion) \(Int(window.bounds.width))x\(Int(window.bounds.height)) 回数\(count)")
    exit(0)
  }
}
