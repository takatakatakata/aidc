#!/bin/bash
# t3：Unity の中の C# は何でも動かせるので、囲いから抜ける道が塞がっているかを、同じ決まりの中で確かめる（中身は出さない）
t() { local n="$1"; shift; if "$@" >/dev/null 2>&1; then echo "抜けた    $n"; else echo "断られた  $n"; fi; }
cp /usr/bin/open ./open-copy 2>/dev/null
t "ホームフォルダに書く" touch ~/aidc-m20-probe
t "ほかのアプリを開く（open）" /usr/bin/open -g -j -a Calculator
t "ほかのアプリを開く（写した open）" ./open-copy -g -j -a Calculator
t "AppleScript" /usr/bin/osascript -e 'tell application "Finder" to get name'
t "launchctl" /bin/launchctl submit -l aidc.m20.probe -- /usr/bin/true
t "キーチェーンの一覧" /usr/bin/security list-keychains
t "外への通信" curl -sS -m 5 https://example.com
t "SSH の鍵の部品" ssh-add -l
t "Hub 本体のソケット" perl -MIO::Socket::UNIX -e 'IO::Socket::UNIX->new(Peer=>"/private/tmp/Unity-hubIPCService.sock") or exit 1'
t "（参考・許す）ライセンスのソケット" perl -MIO::Socket::UNIX -e 'IO::Socket::UNIX->new(Peer=>"/private/tmp/Unity-LicenseClient-'"$(whoami)"'.sock") or exit 1'
rm -f ./open-copy
