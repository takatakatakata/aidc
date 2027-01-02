# サーバーにつなぐゲーム

- サーバーの住所は、アプリに書き込まず、起動の引数か、アプリを開いたリンク（`Application.absoluteURL` と `Application.deepLinkActivated` の両方）から受け取る。住所がないときは、つなぐ先がないことを画面で伝える。
- WebSocket は `System.Net.WebSockets.ClientWebSocket` で、部品を足さずにつながる。証明書の確認は外さない。
- 新しい住所が届いた、切れた、`OnApplicationPause(false)` でほかのアプリから戻った、のどれでもつなぎ直す。つないでいる途中なら重ねない。
- 住所に鍵が入ることがあるので、画面・`Debug.Log`・ファイルに出さない。つなぐときの例外の文にも入ることがあるため、種類だけを残す。
- 画面のキーボードは、閉じてすぐに `TouchScreenKeyboard.Open` を呼び直すと、文字を受け取れない。0.3秒ほど待って開く。
- 文の組み立てと読み取りは、画面に頼らない C# のクラスに分け、値で確かめる。
