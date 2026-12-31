// M25 F1：「iPhone にインストール」で入れるアプリの代わり。リンク（aidcf1://open#aidc=…）で接続先を受け取り、WebSocket でつなぐ
import SwiftUI

final class Link: ObservableObject {
  @Published var state = "接続先を待っています"
  @Published var log: [String] = []
  var task: URLSessionWebSocketTask?

  func open(_ url: URL) {
    guard let f = URLComponents(url: url, resolvingAgainstBaseURL: false)?.fragment, f.hasPrefix("aidc="),
      let to = URL(string: String(f.dropFirst(5)))
    else { state = "リンクに接続先がありません"; return }
    task?.cancel(with: .goingAway, reason: nil)
    let t = URLSession.shared.webSocketTask(with: to)
    task = t
    state = "つないでいます"
    t.resume()
    t.send(.string("{\"hello\":\"native\"}")) { e in
      DispatchQueue.main.async { self.state = e.map { "つながりません：\($0.localizedDescription)" } ?? "つながりました" }
    }
    read(t)
  }
  func read(_ t: URLSessionWebSocketTask) {
    t.receive { r in
      DispatchQueue.main.async {
        guard t === self.task else { return }
        switch r {
        case .success(.string(let s)): self.log.insert(s, at: 0); self.read(t)
        case .success: self.read(t)
        case .failure: self.state = "切れました"
        }
      }
    }
  }
  func send() { task?.send(.string("{\"say\":\"インストールしたアプリから\"}")) { _ in } }
}

@main struct F1: App {
  @StateObject var link = Link()
  var body: some Scene {
    WindowGroup {
      VStack(alignment: .leading, spacing: 16) {
        Text(link.state).font(.title2)
        Button("送る") { link.send() }.font(.title2)
        ForEach(Array(link.log.enumerated()), id: \.offset) { Text($1) }
        Spacer()
      }.padding(24).frame(maxWidth: .infinity, alignment: .leading).onOpenURL { link.open($0) }
    }
  }
}
