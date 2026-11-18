"""PLATEAU 文京区 2025 の CityGML のうち、本郷のコースに要るものだけを落とす。

保存先：リポジトリと同じ階層の plateau-raw/bunkyo/（環境変数 EDO_RAW_DIR で変えられる。Git に入れない）
一度落としたファイルは落とし直さない（大きさが 0 のものだけ落とし直す）。

使い方:
    python3 Tools/edo/fetch_bunkyo.py            # 全部
    python3 Tools/edo/fetch_bunkyo.py --dry-run  # URL と保存先を表示するだけ

URL は PLATEAU データカタログ API（api.plateau.reearth.io/datacatalog/citygml/13105）で確かめたもの（2026-11-17）。
"""

import argparse
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from common import RAW_DIR  # noqa: E402

UDX = ("https://assets.cms.plateau.reearth.io/assets/4b/ac4a9f-1bdf-4978-bbfa-8ba8a80d12a0/"
       "13105_bunkyo-ku_pref_2025_citygml_1_op/udx")
MESHES = ["53394640", "53394641", "53394650", "53394651"]

FILES = (
    [f"tran/{m}_tran_6697_op.gml" for m in MESHES]          # D1 道路
    + [f"bldg/{m}_bldg_6697_op.gml" for m in MESHES]        # D2 建物
    + ["dem/533946_dem_6697_op.gml"]                         # D3 地形
    + ["urf/533946_urf_6697_08_op.gml"]                      # D4 都市計画
)
CODELISTS = ("https://assets.cms.plateau.reearth.io/assets/0d/92f892-53b4-4534-82ea-c1c012827a93/"
             "13105_bunkyo-ku_pref_2025_citygml_1_op_codelists.zip")
UA = "edo-chiwari-demo (research use)"


def fetch(url, path):
    if os.path.exists(path) and os.path.getsize(path) > 0:
        print(f"  あり: {os.path.relpath(path, RAW_DIR)}")
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".part"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
                while True:
                    b = r.read(1 << 20)
                    if not b:
                        break
                    f.write(b)
            os.replace(tmp, path)
            print(f"  取得: {os.path.relpath(path, RAW_DIR)} ({os.path.getsize(path) / 1e6:.1f}MB)")
            return
        except Exception as e:  # noqa: BLE001
            print(f"  失敗（{attempt + 1} 回目）: {url} {e}", file=sys.stderr)
            time.sleep(3)
    raise SystemExit(f"取得できませんでした: {url}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    jobs = [(f"{UDX}/{p}", os.path.join(RAW_DIR, p)) for p in FILES]
    jobs.append((CODELISTS, os.path.join(RAW_DIR, "codelists.zip")))
    for url, path in jobs:
        if a.dry_run:
            print(url, "->", path)
        else:
            fetch(url, path)
    if not a.dry_run:
        total = sum(os.path.getsize(p) for _, p in jobs if os.path.exists(p))
        print(f"合計 {total / 1e6:.1f}MB")


if __name__ == "__main__":
    main()
