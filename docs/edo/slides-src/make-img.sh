#!/bin/sh
# スライドの画面写真を作る。動画の字幕なしの映像（edo-demo/video-work）と静止画（edo-demo/stills）、
# 実装の写真（edo-demo/shots-impl、web-edo/scripts/walkthrough.mjs で撮ったもの）から、JPEG にして img/ に置く。
# 先に docs/edo/video/scripts の record → sync → edit → stills を走らせておく。
set -e
FF=${FFMPEG:-/opt/homebrew/bin/ffmpeg}
HERE=$(cd "$(dirname "$0")" && pwd)
D=${EDO_DEMO_DIR:-$(cd "$HERE/../../../.." && pwd)/edo-demo}  # 既定はリポジトリと同じ階層の edo-demo/
mkdir -p "$HERE/img"
for n in 01-bunkyo 02-terrain 03-landuse 04-buildings 06-narrow 07-slope 08-limits; do
  "$FF" -v error -y -i "$D/stills/$n.png" -vf scale=1440:-2 -q:v 4 "$HERE/img/$n.jpg"
done
# 数のカード（場面 5、印 s5_cov の 1 秒後の説明欄）
T=$(node -e "const m=require('$D/video-work/work/vmarks-main.json');console.log(m.find(x=>x.name==='s5_cov').t+1.0)")
"$FF" -v error -y -ss "$T" -i "$D/video-work/work/main.mp4" -frames:v 1 -vf "crop=600:1000:1320:56" -q:v 3 "$HERE/img/cards-panel.jpg"
# スマホの幅（375×812）の区画の色
"$FF" -v error -y -i "$D/shots-impl/375x812_03.png" -q:v 3 "$HERE/img/mobile-landuse.jpg"
ls -la "$HERE/img"
