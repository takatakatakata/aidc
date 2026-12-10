#!/bin/sh
# 使い方：swap.sh <終わるのを待つpid> <入れ替える.app> <新しい.app> <データ領域> <新しい版>
pid=$1; target=$2; staged=$3; data=$4; version=$5; old="$data/update/old.app"
log() { echo "$(date '+%H:%M:%S') $*" >> "$data/swap.log"; }
i=0; while kill -0 "$pid" 2>/dev/null; do i=$((i+1)); [ $i -gt 120 ] && { log "終わらないのでやめる"; exit 1; }; sleep 0.25; done
if ! err=$(mv "$target" "$old" 2>&1); then log "元を退けられない: $err"; open -n "$target"; exit 1; fi
if ! err=$(mv "$staged" "$target" 2>&1); then log "新しい版を置けない: $err"; mv "$old" "$target"; open -n "$target"; exit 1; fi
log "入れ替えた"
open -n "$target"; log "開いた status=$?"
i=0; while [ "$(cat "$data/started" 2>/dev/null)" != "$version" ]; do
  i=$((i+1)); if [ $i -gt 60 ]; then
    log "新しい版が動き出さないので元に戻す"
    mv "$target" "$data/update/failed.app" && mv "$old" "$target" && open -n "$target"; log "戻した status=$?"; exit 1
  fi; sleep 0.25; done
rm -rf "$old"; log "完了 $version"
