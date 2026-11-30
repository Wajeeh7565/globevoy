#!/usr/bin/env python3
"""Read-only search analytics export. Dates are UTC and the upper bound is exclusive."""

import argparse
import base64
import csv
from datetime import datetime, timezone
import heapq
import json
from pathlib import Path
import subprocess
import sys
import tempfile


def timestamp(value):
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        if len(value) != 10:
            raise ValueError("timestamps need a timezone")
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def encode_cursor(cursor):
    return base64.urlsafe_b64encode(json.dumps(cursor, separators=(",", ":")).encode()).decode().rstrip("=")


def decode_cursor(token):
    if len(token) > 1024:
        raise ValueError("invalid cursor")
    cursor = json.loads(base64.urlsafe_b64decode(token + "=" * (-len(token) % 4)))
    if not isinstance(cursor, dict) or set(cursor) != {"from", "to", "before", "table"}:
        raise ValueError("invalid cursor")
    before = cursor["before"]
    if not isinstance(before, list) or len(before) != 2 or not all(isinstance(v, str) for v in before):
        raise ValueError("invalid cursor key")
    if timestamp(before[0]) != before[0] or not before[1] or len(before[1]) > 64:
        raise ValueError("invalid cursor key")
    if not isinstance(cursor["to"], str) or timestamp(cursor["to"]) != cursor["to"]:
        raise ValueError("invalid cursor date")
    if cursor["from"] is not None and (not isinstance(cursor["from"], str) or timestamp(cursor["from"]) != cursor["from"]):
        raise ValueError("invalid cursor date")
    return cursor


def scan_items(scan, table, start, end):
    params = {"TableName": table, "ConsistentRead": True, "FilterExpression": "#date < :end",
              "ExpressionAttributeNames": {"#date": "createdAt"},
              "ExpressionAttributeValues": {":end": {"S": end}}}
    if start:
        params["FilterExpression"] += " AND #date >= :start"
        params["ExpressionAttributeValues"][":start"] = {"S": start}
    while True:
        page = scan(params)
        yield from page.get("Items", [])
        key = page.get("LastEvaluatedKey")
        if not key:
            return
        params = {**params, "ExclusiveStartKey": key}


def attr(value):
    kind, data = next(iter(value.items()))
    if kind == "M":
        return {key: attr(item) for key, item in data.items()}
    if kind == "L":
        return [attr(item) for item in data]
    if kind == "N":
        return int(data) if data.lstrip("-").isdigit() else float(data)
    return None if kind == "NULL" else data


def export_page(scan, *, table, start=None, end=None, limit=50, cursor=None, now=None):
    if not 1 <= limit <= 1000:
        raise ValueError("limit must be between 1 and 1000")
    previous = decode_cursor(cursor) if cursor else None
    start = timestamp(start) if start else previous["from"] if previous else None
    end = timestamp(end) if end else previous["to"] if previous else timestamp(now or datetime.now(timezone.utc).isoformat())
    if start and start >= end:
        raise ValueError("--from must precede --to")
    if previous and (table, start, end) != (previous["table"], previous["from"], previous["to"]):
        raise ValueError("cursor does not match this export")
    before = tuple(previous["before"]) if previous else None

    def key(item):
        return item["createdAt"]["S"], item["searchId"]["S"]

    # A DynamoDB Scan page is unordered and can be empty despite having a
    # continuation key. Read every service page before returning newest rows.
    def eligible():
        for item in scan_items(scan, table, start, end):
            if "createdAt" not in item or "searchId" not in item:
                continue
            item_key = key(item)
            if (not start or item_key[0] >= start) and item_key[0] < end and (not before or item_key < before):
                yield item

    newest = heapq.nlargest(limit + 1, eligible(), key=key)
    rows = [{name: attr(value) for name, value in item.items()} for item in newest[:limit]]
    next_cursor = (encode_cursor({"table": table, "from": start, "to": end, "before": list(key(newest[limit - 1]))})
                   if len(newest) > limit else None)
    return {"from": start, "to": end, "order": "newest-first", "nextCursor": next_cursor, "rows": rows}


def cli_scan(profile, region):
    def scan(params):
        with tempfile.TemporaryDirectory() as folder:
            request = Path(folder) / "export-scan.json"
            request.write_text(json.dumps(params), encoding="utf-8")
            command = ["aws", "dynamodb", "scan", "--region", region, "--no-paginate", "--no-cli-pager",
                       "--output", "json", "--cli-input-json", "file://" + request.as_posix()]
            if profile:
                command += ["--profile", profile]
            return json.loads(subprocess.run(command, check=True, capture_output=True, encoding="utf-8").stdout)
    return scan


def write_export(out, result, output_format):
    if output_format == "json":
        json.dump(result, out, indent=2)
        out.write("\n")
        return
    rows = result["rows"]
    keys = ["createdAt", "searchId"]
    fields = keys + sorted({key for row in rows for key in row} - set(keys))
    writer = csv.DictWriter(out, fieldnames=fields)
    writer.writeheader()
    for row in rows:
        writer.writerow({key: json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else value
                         for key, value in row.items()})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from", dest="start")
    parser.add_argument("--to", dest="end")
    parser.add_argument("--limit", type=int, default=50)
    parser.add_argument("--cursor")
    parser.add_argument("--table", default="globevoy-analytics-searches")
    parser.add_argument("--region", default="us-east-2")
    parser.add_argument("--profile")
    parser.add_argument("--format", choices=["json", "csv"], default="json")
    parser.add_argument("--out", type=Path)
    options = parser.parse_args()
    try:
        result = export_page(cli_scan(options.profile, options.region), table=options.table,
                             start=options.start, end=options.end, limit=options.limit, cursor=options.cursor)
    except ValueError as error:
        parser.error(str(error))
    except subprocess.CalledProcessError as error:
        parser.exit(1, f"DynamoDB scan failed: {error.stderr}")
    if options.out:
        with options.out.open("w", encoding="utf-8", newline="") as output:
            write_export(output, result, options.format)
    else:
        write_export(sys.stdout, result, options.format)
    if options.format == "csv":
        print(json.dumps({key: value for key, value in result.items() if key != "rows"}), file=sys.stderr)


if __name__ == "__main__":
    main()
