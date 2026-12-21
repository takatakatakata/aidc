#!/bin/bash
# AIDC のサンドボックスが断ったものを、種類ごとに数えて出す（名前や番号は伏せる）
grep -oE '[A-Za-z0-9._ -]+\([0-9]+\) deny.*' "$1" | sed -E "s|$HOME|~|g; s/$(whoami)/me/g; s/\([0-9]+\) deny\([0-9]+\)//; s/ *AIDCM20//; s/[0-9a-f]{8}-[0-9a-f-]{27}/<guid>/g; s/[0-9a-f]{32}/<hash>/g; s/[0-9]{4,}/<n>/g" | sort | uniq -c | sort -rn | head -${2:-40}
