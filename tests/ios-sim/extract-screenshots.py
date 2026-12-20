#!/usr/bin/env python3
"""Extract PNG screenshot attachments from an Xcode .xcresult bundle."""
import json
import os
import subprocess
import sys


def run_xcresulttool(args):
    cmd = ["xcrun", "xcresulttool"] + args
    proc = subprocess.run(cmd, capture_output=True, text=True)
    return proc.returncode, proc.stdout, proc.stderr


def main():
    if len(sys.argv) < 3:
        print("Usage: extract-screenshots.py <xcresult-path> <output-dir>", file=sys.stderr)
        sys.exit(1)

    xcresult = sys.argv[1]
    out_dir = sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)

    # Xcode 16+ supports `xcresulttool export attachments` directly.
    code, out, err = run_xcresulttool([
        "export", "attachments",
        "--path", xcresult,
        "--output-path", out_dir,
    ])
    if code == 0:
        manifest_path = os.path.join(out_dir, "manifest.json")
        if os.path.exists(manifest_path):
            with open(manifest_path, "r", encoding="utf-8") as f:
                manifest = json.load(f)
            for test_entry in manifest:
                for att in test_entry.get("attachments", []):
                    exported = att.get("exportedFileName")
                    suggested = att.get("suggestedHumanReadableName") or exported
                    if not exported:
                        continue
                    src = os.path.join(out_dir, exported)
                    if not os.path.exists(src):
                        continue
                    # Normalize suggested name (strip random UUID suffixes if present)
                    clean = suggested.split("_")[0] if "_" in suggested and suggested.endswith(".png") else suggested
                    if not clean.endswith(".png"):
                        clean += ".png"
                    dst = os.path.join(out_dir, clean)
                    if src != dst and not os.path.exists(dst):
                        os.link(src, dst)
        print(f"Exported attachments via xcresulttool export attachments into {out_dir}")
        return

    # Fallback for Xcode 15 `xcresulttool get --legacy`
    code, raw, err = run_xcresulttool(["get", "--format", "json", "--path", xcresult, "--legacy"])
    if code != 0:
        code, raw, err = run_xcresulttool(["get", "--format", "json", "--path", xcresult])
    if code != 0:
        print(f"Warning: could not inspect xcresult: {err}", file=sys.stderr)
        return

    root = json.loads(raw)
    refs = []

    def walk_ids(obj):
        if isinstance(obj, dict):
            t = obj.get("_type", {}).get("_name")
            if t == "Reference" and "id" in obj:
                refs.append(obj["id"].get("_value"))
            for v in obj.values():
                walk_ids(v)
        elif isinstance(obj, list):
            for v in obj:
                walk_ids(v)

    walk_ids(root)
    visited = set()
    queue = [r for r in refs if r]
    exported_count = 0

    while queue:
        ref_id = queue.pop(0)
        if ref_id in visited:
            continue
        visited.add(ref_id)
        c, r_out, _ = run_xcresulttool(["get", "--format", "json", "--path", xcresult, "--id", ref_id, "--legacy"])
        if c != 0:
            c, r_out, _ = run_xcresulttool(["get", "--format", "json", "--path", xcresult, "--id", ref_id])
        if c != 0:
            continue
        try:
            node = json.loads(r_out)
        except json.JSONDecodeError:
            continue

        def walk_attachments(obj):
            nonlocal exported_count
            if isinstance(obj, dict):
                t = obj.get("_type", {}).get("_name")
                if t == "ActionTestAttachment":
                    name = obj.get("name", {}).get("_value", f"shot-{exported_count}")
                    payload_id = obj.get("payloadRef", {}).get("id", {}).get("_value")
                    if payload_id:
                        safe_name = "".join(ch if ch.isalnum() or ch in "-_." else "_" for ch in name)
                        if not safe_name.endswith(".png"):
                            safe_name += ".png"
                        dst = os.path.join(out_dir, safe_name)
                        run_xcresulttool([
                            "export", "--type", "file",
                            "--path", xcresult,
                            "--id", payload_id,
                            "--output-path", dst,
                            "--legacy",
                        ])
                        exported_count += 1
                elif t == "Reference" and "id" in obj:
                    rid = obj["id"].get("_value")
                    if rid and rid not in visited:
                        queue.append(rid)
                for v in obj.values():
                    walk_attachments(v)
            elif isinstance(obj, list):
                for v in obj:
                    walk_attachments(v)

        walk_attachments(node)

    print(f"Exported {exported_count} screenshots via legacy fallback into {out_dir}")


if __name__ == "__main__":
    main()
