#!/usr/bin/env python3
"""Inspect JSONL audit logs written by mcp-http-server.js or cdp/mcp_gateway.js."""
import argparse
import collections
import json
import os
import sys


def main() -> None:
    parser = argparse.ArgumentParser(description="Analyze BlockBench MCP JSONL audit logs")
    parser.add_argument("logfile", nargs="?", default=os.environ.get("MCP_AUDIT_LOG", "/tmp/mcp-audit.jsonl"))
    parser.add_argument("--slow-ms", type=int, default=0, help="Only show calls slower than N ms")
    parser.add_argument("--summary", action="store_true", help="Print aggregate tool call stats")
    args = parser.parse_args()

    if not os.path.exists(args.logfile):
        print(f"No audit log found at {args.logfile}", file=sys.stderr)
        sys.exit(1)

    counts = collections.Counter()
    durations = collections.defaultdict(list)

    with open(args.logfile, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            ms = int(rec.get("ms", 0))
            key = rec.get("tool") or rec.get("method") or "unknown"
            counts[key] += 1
            durations[key].append(ms)
            if not args.summary and ms >= args.slow_ms:
                print(json.dumps(rec))

    if args.summary:
        for key, count in counts.most_common():
            avg = sum(durations[key]) / max(1, len(durations[key]))
            mx = max(durations[key], default=0)
            print(f"{key:30s} calls={count:4d}  avg={avg:6.1f}ms  max={mx:5d}ms")


if __name__ == "__main__":
    main()
