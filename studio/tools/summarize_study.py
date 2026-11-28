#!/usr/bin/env python3
"""Summarise interaction recordings made with Settings → Study in the studio.

Each recording is one JSONL file in output/user_study/, an event per line (see
the README's "Recording a user study"). This writes one row per recording:
how long it ran, how much of it the participant was active, how long they
waited on the agent, and counts of presses, drags, scrolls, keys and edits,
with clicks broken down by UI area. With --events it also writes every event
as one flat table, for analyses the summary does not cover.

Usage, from studio/:
    python3 tools/summarize_study.py
    python3 tools/summarize_study.py output/user_study/2026-10-28T14-02-11-410Z_P07.jsonl
    python3 tools/summarize_study.py --out summary.csv --events events.csv

Standard library only; any Python 3.9+ runs it.
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STUDY_DIR = ROOT / "output" / "user_study"

# The UI areas studyEvents.ts names, in screen order, plus anything outside them.
AREAS = [
    "sidebar", "settings", "load_menu", "toolbar", "mirror_menu", "viewport",
    "inputs", "render_preview", "right_tabs", "properties", "chat", "other",
]
INPUT_TYPES = {"press", "key", "wheel", "paste", "drop"}
KEY_CATEGORIES = ["char", "delete", "nav", "shortcut", "command", "other"]
COUNTED = [
    "box_select", "box_add", "box_remove", "box_drag", "property_edit", "box_update", "box_undo", "box_redo",
    "drafts_accept", "brief_edit", "image_note_edit", "images_add", "image_remove",
    "launch", "message_send", "message_queue", "turn_interrupt", "camera_reset",
    "session_open", "draft_open", "template_load", "template_save", "confirm",
]


def read_events(path: Path) -> tuple[list[dict], int]:
    """The recording's events in order, and how many lines would not parse."""
    events, broken = [], 0
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            try:
                events.append(json.loads(line))
            except json.JSONDecodeError:
                broken += 1
    # In time order: a press or scroll is written when it ends but stamped when it began.
    events.sort(key=lambda event: (event.get("ts", 0), event.get("seq", 0)))
    return events, broken


def iso(ms: float | None) -> str:
    if ms is None:
        return ""
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).isoformat(timespec="seconds")


def parse_time(text: str | None) -> float | None:
    if not text:
        return None
    return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() * 1000


def union_length(intervals: list[tuple[float, float]]) -> float:
    total, end = 0.0, float("-inf")
    for start, stop in sorted(intervals):
        if stop <= end:
            continue
        total += stop - max(start, end)
        end = stop
    return total


def agent_busy(events: list[dict], start: float, stop: float) -> tuple[float, int]:
    """Time some turn was running within the recording, and turns that ended in it."""
    runs: dict[str, dict] = {}
    for event in events:
        if event.get("type") == "turn_status":
            runs[event["runId"]] = event
    intervals, finished = [], 0
    for run in runs.values():
        begin = parse_time(run.get("startedAt"))
        end = parse_time(run.get("finishedAt")) or (stop if run.get("status") == "running" else None)
        if begin is None or end is None:
            continue
        if run.get("status") != "running" and start <= end <= stop:
            finished += 1
        intervals.append((max(begin, start), min(end, stop)))
    return union_length([(a, b) for a, b in intervals if b > a]), finished


def away_time(events: list[dict], stop: float) -> float:
    """Time the page was hidden or the window was not focused."""
    away, since = 0.0, None
    for event in events:
        kind = event.get("type")
        leaving = (kind == "visibility" and event.get("state") == "hidden") or (kind == "window" and not event.get("focused"))
        back = (kind == "visibility" and event.get("state") == "visible") or (kind == "window" and event.get("focused"))
        if leaving and since is None:
            since = event["ts"]
        elif back and since is not None:
            away += event["ts"] - since
            since = None
    if since is not None:
        away += stop - since
    return away


def summarize(path: Path, idle_s: float) -> dict:
    events, broken = read_events(path)
    if not events:
        return {"recording": path.stem, "events": 0, "unreadable_lines": broken}
    first = next((event for event in events if event.get("type") == "recording_start"), events[0])
    start = first["ts"]
    stop_event = next((event for event in events if event.get("type") == "recording_stop"), None)
    stop = stop_event["ts"] if stop_event else max(event.get("ts", start) for event in events)

    seqs = sorted({event["seq"] for event in events if isinstance(event.get("seq"), int)})
    missing = (seqs[-1] - seqs[0] + 1 - len(seqs)) if seqs else 0

    inputs = sorted(event["ts"] for event in events if event.get("type") in INPUT_TYPES)
    gaps = [later - earlier for earlier, later in zip(inputs, inputs[1:])]
    active = sum(gap for gap in gaps if gap <= idle_s * 1000)

    presses = Counter()
    for event in events:
        if event.get("type") == "press":
            presses[(event.get("kind"), event.get("area") or "other")] += 1
    keys = Counter(event.get("cat") for event in events if event.get("type") == "key")
    types = Counter(event.get("type") for event in events)
    wheels = [event for event in events if event.get("type") == "wheel"]
    cameras = [event for event in events if event.get("type") == "camera"]
    launches = Counter(event.get("task") for event in events if event.get("type") == "launch")
    busy, turns = agent_busy(events, start, stop)

    row = {
        "recording": path.stem,
        "participant": first.get("participant", ""),
        "start": iso(start),
        "stop": iso(stop),
        "stopped": bool(stop_event),
        "duration_min": round((stop - start) / 60000, 2),
        f"active_min_gaps_le_{idle_s:g}s": round(active / 60000, 2),
        "agent_running_min": round(busy / 60000, 2),
        "away_min": round(away_time(events, stop) / 60000, 2),
        "events": len(events),
        "missing_events": missing,
        "unreadable_lines": broken,
        "page_loads": types["page_load"],
        "clicks": sum(count for (kind, _), count in presses.items() if kind == "click"),
        "drags": sum(count for (kind, _), count in presses.items() if kind == "drag"),
        "wheel_gestures": len(wheels),
        "wheel_ticks": sum(event.get("ticks", 0) for event in wheels),
        "keys": sum(keys.values()),
        **{f"keys_{category}": keys[category] for category in KEY_CATEGORIES},
        "pastes": types["paste"],
        "camera_moves": sum(event.get("edits", 1) for event in cameras),
        "launch_model": launches["model"],
        "launch_draft": launches["draft"],
        "turns_finished": turns,
        **{name: types[name] for name in COUNTED},
        **{f"clicks_{area}": presses[("click", area)] for area in AREAS},
        **{f"drags_{area}": presses[("drag", area)] for area in AREAS},
    }
    return row


FLAT = ["recording", "participant", "seq", "ts", "time", "t_s", "type", "area", "target", "kind", "cat", "key"]


def flat_rows(path: Path):
    events, _ = read_events(path)
    if not events:
        return
    participant = next((event.get("participant", "") for event in events if event.get("type") == "recording_start"), "")
    start = events[0].get("ts", 0)
    for event in events:
        rest = {key: value for key, value in event.items() if key not in FLAT}
        yield {
            "recording": path.stem,
            "participant": participant,
            **{key: event.get(key, "") for key in FLAT[2:] if key not in ("time", "t_s")},
            "time": iso(event.get("ts")),
            "t_s": round((event.get("ts", start) - start) / 1000, 3),
            "data": json.dumps(rest, ensure_ascii=False) if rest else "",
        }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("files", nargs="*", type=Path, help=f"recordings (default: every .jsonl in {STUDY_DIR})")
    parser.add_argument("--out", type=Path, default=STUDY_DIR / "summary.csv", help="summary CSV (default: %(default)s)")
    parser.add_argument("--events", type=Path, help="also write every event as one flat CSV here")
    parser.add_argument("--idle", type=float, default=30, help="input gaps longer than this many seconds count as idle (default: 30)")
    args = parser.parse_args(argv)

    files = args.files or sorted(STUDY_DIR.glob("*.jsonl"))
    if not files:
        print(f"No recordings in {STUDY_DIR}", file=sys.stderr)
        return 1

    rows = [summarize(path, args.idle) for path in files]
    columns = list(dict.fromkeys(key for row in rows for key in row))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=columns, restval="")
        writer.writeheader()
        writer.writerows(rows)
    print(f"{len(rows)} recording(s) → {args.out}")

    if args.events:
        args.events.parent.mkdir(parents=True, exist_ok=True)
        with args.events.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=[*FLAT, "data"], restval="")
            writer.writeheader()
            count = 0
            for path in files:
                for row in flat_rows(path):
                    writer.writerow(row)
                    count += 1
        print(f"{count} event(s) → {args.events}")

    for row in rows:
        if row.get("missing_events"):
            print(f"warning: {row['recording']} is missing {row['missing_events']} event(s)", file=sys.stderr)
        if row.get("events") and not row.get("stopped"):
            print(f"note: {row['recording']} was never stopped; it ends at its last event", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
