import importlib.util
import io
from pathlib import Path
import unittest


spec = importlib.util.spec_from_file_location("export_searches", Path(__file__).resolve().parents[2] / "ops/analytics/export-searches.py")
export = importlib.util.module_from_spec(spec)
spec.loader.exec_module(export)


def item(day, key, count=0):
    return {"searchId": {"S": key}, "createdAt": {"S": f"2026-11-{day:02d}T17:00:00.000Z"}, "tripsShown": {"N": str(count)}}


class SearchesExportTest(unittest.TestCase):
    def test_date_filter_and_chronological_pagination_cross_unordered_scan_pages(self):
        calls = []
        pages = {None: {"Items": [item(28, "older"), item(29, "a")], "LastEvaluatedKey": {"k": {"S": "one"}}},
                 "one": {"Items": [], "LastEvaluatedKey": {"k": {"S": "two"}}},
                 "two": {"Items": [item(30, "nov30", 1), item(29, "b"), item(27, "outside"), item(30, "zzz")]}}

        def scan(params):
            calls.append(params)
            return pages[params.get("ExclusiveStartKey", {}).get("k", {}).get("S")]

        result = export.export_page(scan, table="test", start="2026-11-28", end="2026-11-30T17:00:00Z", limit=2)
        self.assertEqual([row["searchId"] for row in result["rows"]], ["b", "a"])
        self.assertEqual([row["tripsShown"] for row in result["rows"]], [0, 0])
        self.assertEqual(len(calls), 3)
        self.assertEqual(calls[0]["ExpressionAttributeValues"][":start"], {"S": "2026-11-28T00:00:00.000Z"})
        self.assertTrue(all(call["ConsistentRead"] for call in calls))
        next_page = export.export_page(scan, table="test", limit=2, cursor=result["nextCursor"])
        self.assertEqual([row["searchId"] for row in next_page["rows"]], ["older"])
        self.assertIsNone(next_page["nextCursor"])
        with self.assertRaisesRegex(ValueError, "cursor does not match"):
            export.export_page(scan, table="other", cursor=result["nextCursor"])

    def test_csv_is_ready_to_export_and_keeps_outcome_columns(self):
        result = {"rows": [{"searchId": "run1", "createdAt": "2026-11-30T18:00:00.000Z",
                            "browserOutcome": {"outcome": "timeout"}, "parentSearchId": "parent"}]}
        out = io.StringIO()
        export.write_export(out, result, "csv")
        self.assertEqual(out.getvalue().splitlines()[0], "createdAt,searchId,browserOutcome,parentSearchId")
        self.assertIn("timeout", out.getvalue())


if __name__ == "__main__":
    unittest.main()
