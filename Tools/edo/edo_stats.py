"""段階 2 の集計の式（小さな関数に分け、tests/test_edo_stats.py で確かめる）。"""

import numpy as np
from scipy import ndimage

OTHER, BUKE, JISHA, MACHI, ROAD, WATER, GREEN = 0, 1, 2, 3, 4, 5, 6
NAMES = {OTHER: "その他", BUKE: "武家地", JISHA: "寺社", MACHI: "町屋", ROAD: "道", WATER: "水", GREEN: "緑地"}
ZONES = (BUKE, MACHI, JISHA)          # 数を出す区域
RESIDENTIAL = {"住宅", "共同住宅", "店舗等併用住宅", "店舗等併用共同住宅", "作業所併用住宅"}
NOT_FIREPROOF = {"準耐火造", "その他"}  # 「耐火」以外（不明は数えない）


def shift_grid(cls, dx, dy, fill=OTHER):
    """種類の格子を、東へ dx・南へ dy 画素ずらす（はみ出した所は fill）。"""
    out = np.full_like(cls, fill)
    h, w = cls.shape
    xs0, xs1 = max(0, -dx), min(w, w - dx)
    ys0, ys1 = max(0, -dy), min(h, h - dy)
    out[ys0 + dy:ys1 + dy, xs0 + dx:xs1 + dx] = cls[ys0:ys1, xs0:xs1]
    return out


def lookup(cls, px, py):
    """画素の位置（小数）の種類。範囲の外は OTHER。"""
    h, w = cls.shape
    xi = np.floor(np.asarray(px)).astype(int)
    yi = np.floor(np.asarray(py)).astype(int)
    ok = (xi >= 0) & (xi < w) & (yi >= 0) & (yi < h)
    out = np.full(xi.shape, OTHER, dtype=cls.dtype)
    out[ok] = cls[yi[ok], xi[ok]]
    return out


def border_mask(cls, dist_px):
    """種類の境（道との境は除く）から dist_px 画素以内の所。"""
    land = np.where(cls == ROAD, OTHER, cls)
    edge = np.zeros(cls.shape, bool)
    for k in ZONES:
        m = land == k
        edge |= m & ~ndimage.binary_erosion(m, iterations=1, border_value=1) & (cls != ROAD)
    # 道に面した縁は境としない（道の向こうも同じ種類のことが多い）
    nearroad = ndimage.binary_dilation(cls == ROAD, iterations=2)
    edge &= ~nearroad
    if not edge.any():
        return np.zeros(cls.shape, bool)
    return ndimage.distance_transform_edt(~edge) <= dist_px


def nearest_land(cls):
    """各画素に、いちばん近い「道・その他でない」種類を入れた格子（道の上の画素を区域に割り当てるため）。"""
    hole = np.isin(cls, (ROAD, OTHER))
    if not hole.any():
        return cls.copy()
    if hole.all():
        return cls.copy()
    idx = ndimage.distance_transform_edt(hole, return_distances=False, return_indices=True)
    return cls[tuple(idx)]


def share(num, den):
    return None if den == 0 else num / den


def building_stats(blds, zone_of):
    """建物の一覧（dict）と、各建物の区域の番号 → 区域ごとの集計。"""
    out = {}
    zone_of = np.asarray(zone_of)
    for k in ZONES:
        sel = [b for b, z in zip(blds, zone_of) if z == k]
        hs = [b["h"] for b in sel if b.get("h") is not None]
        sts = [b["st"] for b in sel if b.get("st") is not None]
        uses = [b["use"] for b in sel if b.get("use") not in (None, "不明")]
        fires = [b["fire"] for b in sel if b.get("fire") not in (None, "不明")]
        out[k] = {
            "count": len(sel),
            "meanHeightM": float(np.mean(hs)) if hs else None,
            "medianStoreys": float(np.median(sts)) if sts else None,
            "residentialShare": share(sum(u in RESIDENTIAL for u in uses), len(uses)),
            "notFireproofShare": share(sum(f in NOT_FIREPROOF for f in fires), len(fires)),
            "meanFootprintM2": float(np.mean([b["area"] for b in sel])) if sel else None,
        }
    return out


def area_stats(zone_grid, mask_grid, keep=None):
    """区域ごとに、mask_grid（真偽）の面積の割合。keep で数える画素をしぼる。"""
    out = {}
    for k in ZONES:
        z = zone_grid == k
        if keep is not None:
            z &= keep
        out[k] = share(int((z & mask_grid).sum()), int(z.sum()))
    return out


def road_stats(zone_on_road, width, threshold=4.0):
    """中心線の画素（width>0）を区域に割り当て、幅 threshold 未満の延長の割合。"""
    c = width > 0
    out = {}
    for k in ZONES:
        m = c & (zone_on_road == k)
        out[k] = share(int((m & (width < threshold)).sum()), int(m.sum()))
    return out


def direction(a, b, tol=0.0):
    """a と b のどちらが大きいか（+1 / -1 / 0）。"""
    if a is None or b is None:
        return 0
    if abs(a - b) <= tol:
        return 0
    return 1 if a > b else -1


def accuracy(truth, pred, classes):
    """一致率と取り違えの表（行＝目で見たラベル、列＝読み取り）。"""
    n = len(truth)
    hit = sum(t == p for t, p in zip(truth, pred))
    table = {t: {p: 0 for p in classes} for t in classes}
    for t, p in zip(truth, pred):
        table[t][p] += 1
    return hit / n if n else None, table
