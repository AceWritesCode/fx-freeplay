import os
import sys
import unittest

BRIDGE_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if BRIDGE_DIR not in sys.path:
    sys.path.insert(0, BRIDGE_DIR)

from timeframes import InvalidTimeframeError, TimeframeService


class TestTimeframeService(unittest.TestCase):
    def test_shared_fixtures(self):
        spec = TimeframeService.get_spec()
        fixtures = spec["test_fixtures"]
        self.assertGreater(len(fixtures), 10)

        for fx in fixtures:
            with self.subTest(input=fx["input"]):
                avail = fx.get("available_sources")
                res = TimeframeService.resolve(fx["input"], avail)
                self.assertEqual(res["valid"], fx["valid"])

                if not fx["valid"]:
                    self.assertEqual(res["error_code"], fx["error_code"])
                    self.assertIsNone(res["canonical_id"])
                    with self.assertRaises(InvalidTimeframeError):
                        TimeframeService.to_mt5_enum(fx["input"])
                    continue

                self.assertEqual(res["canonical_id"], fx["canonical_id"])
                self.assertEqual(res["label"], fx["label"])
                self.assertEqual(res["kind"], fx["kind"])
                self.assertEqual(res["duration_ms"], fx["duration_ms"])
                self.assertEqual(res["mt5_native"], fx["mt5_native"])
                self.assertEqual(res["mt5_constant"], fx["mt5_constant"])
                self.assertEqual(res["mt5_enum"], fx["mt5_enum"])
                self.assertEqual(res["is_custom"], fx["is_custom"])
                self.assertEqual(res["chart_engine_supported"], fx["chart_engine_supported"])
                self.assertEqual(res["resolution_mode"], fx["resolution_mode"])

                if "selected_source" in fx:
                    self.assertEqual(res["selected_source"], fx["selected_source"])

                if fx["mt5_native"]:
                    self.assertEqual(TimeframeService.to_mt5_enum(fx["input"]), fx["mt5_enum"])
                else:
                    with self.assertRaises(InvalidTimeframeError) as ctx:
                        TimeframeService.to_mt5_enum(fx["input"])
                    self.assertEqual(ctx.exception.code, "NOT_MT5_NATIVE")

    def test_calendar_timeframes_have_no_fixed_duration(self):
        for cal_id in ("D", "W", "M"):
            res = TimeframeService.resolve(cal_id)
            self.assertTrue(res["valid"])
            self.assertEqual(res["kind"], "calendar")
            self.assertIsNone(res["duration_ms"])

    def test_ambiguous_1m_variants_rejected(self):
        for bad in ("1M", "2M", "15M"):
            res = TimeframeService.resolve(bad)
            self.assertFalse(res["valid"])
            self.assertEqual(res["error_code"], "AMBIGUOUS_TIMEFRAME")

        res_m1 = TimeframeService.resolve("M1")
        self.assertTrue(res_m1["valid"])
        self.assertEqual(res_m1["canonical_id"], "1m")

        res_mn1 = TimeframeService.resolve("MN1")
        self.assertTrue(res_mn1["valid"])
        self.assertEqual(res_mn1["canonical_id"], "M")

    def test_standard_selector_exposes_all_twenty_one_native_timeframes(self):
        selector_ids = [item["id"] for item in TimeframeService.get_standard_selector_timeframes()]
        expected_ids = [
            "1m", "2m", "3m", "4m", "5m", "6m", "10m", "12m", "15m", "20m", "30m",
            "1h", "2h", "3h", "4h", "6h", "8h", "12h",
            "D", "W", "M",
        ]
        self.assertEqual(selector_ids, expected_ids)
        for tf in expected_ids:
            self.assertTrue(TimeframeService.is_standard_selector_supported(tf))
            res = TimeframeService.resolve(tf)
            self.assertTrue(res["selector_supported"])
            self.assertTrue(res["mt5_native"])
            self.assertEqual(TimeframeService.normalize_or_raise(tf), tf)
        # Custom timeframes remain valid via aggregate_local, not native selector
        for custom in ("7m", "45m", "5h", "2D", "3W"):
            self.assertFalse(TimeframeService.is_standard_selector_supported(custom))
            res = TimeframeService.resolve(custom)
            self.assertTrue(res["valid"])
            self.assertTrue(res["is_custom"])
            self.assertFalse(res["mt5_native"])
            self.assertFalse(res["selector_supported"])


if __name__ == "__main__":
    unittest.main()
