"""集計の式を、小さな手作りの例で確かめる。

使い方：python3 -m unittest discover -s Tools/edo/tests
"""

import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
import edo_stats as S  # noqa: E402

B, J, M, R, O = S.BUKE, S.JISHA, S.MACHI, S.ROAD, S.OTHER


class TestShift(unittest.TestCase):
    def test_shift_east_and_south(self):
        g = np.array([[B, M], [J, R]], np.uint8)
        e = S.shift_grid(g, 1, 0)
        np.testing.assert_array_equal(e, [[O, B], [O, J]])
        s = S.shift_grid(g, 0, 1)
        np.testing.assert_array_equal(s, [[O, O], [B, M]])
        w = S.shift_grid(g, -1, -1)
        np.testing.assert_array_equal(w, [[R, O], [O, O]])


class TestLookup(unittest.TestCase):
    def test_lookup_inside_and_outside(self):
        g = np.array([[B, M], [J, R]], np.uint8)
        v = S.lookup(g, [0.2, 1.9, 5.0, -0.1], [0.5, 1.2, 0.0, 0.0])
        np.testing.assert_array_equal(v, [B, R, O, O])


class TestBuildingStats(unittest.TestCase):
    def test_counts_means_shares(self):
        blds = [
            {"h": 10.0, "st": 3, "use": "住宅", "fire": "耐火", "area": 50},
            {"h": 20.0, "st": 5, "use": "業務施設", "fire": "その他", "area": 150},
            {"h": None, "st": None, "use": "不明", "fire": "不明", "area": 30},
            {"h": 6.0, "st": 2, "use": "共同住宅", "fire": "準耐火造", "area": 40},
        ]
        st = S.building_stats(blds, [B, B, B, M])
        self.assertEqual(st[B]["count"], 3)
        self.assertAlmostEqual(st[B]["meanHeightM"], 15.0)        # 高さのない 1 棟は除く
        self.assertAlmostEqual(st[B]["medianStoreys"], 4.0)
        self.assertAlmostEqual(st[B]["residentialShare"], 0.5)    # 「不明」は分母に入れない
        self.assertAlmostEqual(st[B]["notFireproofShare"], 0.5)
        self.assertAlmostEqual(st[B]["meanFootprintM2"], (50 + 150 + 30) / 3)
        self.assertEqual(st[M]["count"], 1)
        self.assertAlmostEqual(st[M]["notFireproofShare"], 1.0)
        self.assertEqual(st[J]["count"], 0)
        self.assertIsNone(st[J]["meanHeightM"])


class TestAreaAndRoads(unittest.TestCase):
    def test_area_share(self):
        z = np.array([[B, B, M, M]], np.uint8)
        m = np.array([[True, False, True, True]])
        a = S.area_stats(z, m)
        self.assertAlmostEqual(a[B], 0.5)
        self.assertAlmostEqual(a[M], 1.0)
        self.assertIsNone(a[J])

    def test_road_share(self):
        zone = np.array([[B, B, B, M, M]], np.uint8)
        width = np.array([[3.0, 5.0, 0.0, 2.0, 3.9]])
        r = S.road_stats(zone, width)
        self.assertAlmostEqual(r[B], 0.5)       # 幅 0 の画素は中心線ではない
        self.assertAlmostEqual(r[M], 1.0)

    def test_nearest_land(self):
        g = np.array([[B, R, R, M]], np.uint8)
        n = S.nearest_land(g)
        self.assertEqual(n[0, 0], B)
        self.assertEqual(n[0, 1], B)
        self.assertEqual(n[0, 2], M)
        self.assertEqual(n[0, 3], M)


class TestDirectionAndAccuracy(unittest.TestCase):
    def test_direction(self):
        self.assertEqual(S.direction(2, 1), 1)
        self.assertEqual(S.direction(1, 2), -1)
        self.assertEqual(S.direction(1, 1), 0)
        self.assertEqual(S.direction(None, 1), 0)

    def test_accuracy(self):
        acc, t = S.accuracy(["a", "a", "b", "b"], ["a", "b", "b", "b"], ["a", "b"])
        self.assertAlmostEqual(acc, 0.75)
        self.assertEqual(t["a"]["b"], 1)
        self.assertEqual(t["b"]["b"], 2)


class TestBorder(unittest.TestCase):
    def test_border_mask_ignores_road_edges(self):
        g = np.full((5, 10), B, np.uint8)
        g[:, 5:] = M
        mask = S.border_mask(g, 1)
        self.assertTrue(mask[2, 4] and mask[2, 5])
        self.assertFalse(mask[2, 0] or mask[2, 9])


if __name__ == "__main__":
    unittest.main()
