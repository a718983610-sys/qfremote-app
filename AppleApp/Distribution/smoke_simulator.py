#!/usr/bin/env python3
"""Launch installed unsigned simulator builds, never a physical iPhone/iPad."""
from pathlib import Path
import json
import plistlib
import subprocess
import sys
import time

app, output = map(Path, sys.argv[1:3])
output.mkdir(exist_ok=True, parents=True)
plist = plistlib.loads((app / "Info.plist").read_bytes())
if "iPhoneSimulator" not in plist.get("CFBundleSupportedPlatforms", []):
    raise ValueError("smoke requires an iPhoneSimulator product")
def sim(*args, seconds=150):
    print("START", list(args), flush=True)
    ts=time.monotonic()
    try:
        return subprocess.run(["xcrun", "simctl", *args], check=True, text=True, capture_output=True, timeout=seconds).stdout
    finally:
        print("FINISH/EXIT",args[0],round(time.monotonic()-ts,2),flush=True)

devices = json.loads(sim("list", "devices", "available", "-j"))["devices"]
iphoneos = [r for r in sorted(devices, reverse=True) if ".iOS-" in r]
available = [d for r in iphoneos for d in devices[r] if d.get("isAvailable")]
results = {}
for model in ("iPhone", "iPad"):
    d = next((d for d in available if (d["name"] == "iPhone 17 Pro" if model=="iPhone" else d["name"].startswith("iPad Pro") and "(M5)" in d["name"])), None)
    if d is None:
        results[model] = {"status": "NOT_RUN", "reason": "required exact model not installed; no fallback"}
        continue
    sim_id = d["udid"]
    name = d["name"]
    started = d.get("state") == "Shutdown"
    try:
        if started:
            sim("boot", sim_id)
        sim("bootstatus", sim_id, "-b", seconds=220)
        sim("install", sim_id, str(app))
        # Simulator launch is flaky on CI (run 48835865847: iPhone launch
        # timed out at 150s while iPad launched in 31s). Retry with a
        # longer timeout; terminate any half-launched instance between tries.
        launched = None
        for attempt in range(3):
            try:
                launched = sim("launch", sim_id, plist["CFBundleIdentifier"], seconds=240)
                break
            except subprocess.TimeoutExpired:
                if attempt == 2:
                    raise
                try: sim("terminate", sim_id, plist["CFBundleIdentifier"], seconds=60)
                except (subprocess.SubprocessError, OSError): pass
                time.sleep(5)
        screenshot = output / f"{model}-launch.png"
        sim("io", sim_id, "screenshot", str(screenshot))
        results[model] = {"status":"LAUNCH_COMMAND_COMPLETED", "simulator":name,
                          "launch":launched.strip(), "screenshot":screenshot.name,
                          "note":"No UI assertion or performance measurement."}
    except (subprocess.SubprocessError, OSError) as error:
        results[model] = {"status":"FAIL", "simulator":name,
                          "reason":str(error), "stderr":str(getattr(error, "stderr", "") or "")[-500:]}
    finally:
        if started:
            try: sim("shutdown", sim_id)
            except (subprocess.SubprocessError, OSError): pass
with (output / "simulator-launch.json").open("x", encoding="utf-8") as f:
    json.dump(results, f, indent=2, ensure_ascii=False)
print(json.dumps(results, indent=2, ensure_ascii=False))
if not all(x["status"] == "LAUNCH_COMMAND_COMPLETED" for x in results.values()):
    sys.exit(1)
