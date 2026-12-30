#!/usr/bin/env python3
"""Smoke both simulator families; never install a device IPA or touch a live simulator."""
import json
import plistlib
import re
import subprocess
import sys
import time
import uuid
from pathlib import Path

MODELS = ("iPhone", "iPad")
COMPLETE = "LAUNCH_COMMAND_COMPLETED"


def sim(*args, seconds=150):
    return subprocess.run(["xcrun", "simctl", *args], check=True, text=True,
                          capture_output=True, timeout=seconds).stdout


def smoke(app, output, run=sim):
    plist = plistlib.loads((app / "Info.plist").read_bytes())
    if plist.get("CFBundleSupportedPlatforms") != ["iPhoneSimulator"]:
        raise ValueError("smoke requires an iPhoneSimulator product")
    bundle = plist["CFBundleIdentifier"]
    output.mkdir(exist_ok=True, parents=True)
    report = output / "simulator-launch.json"
    if report.exists() or any((output / f"{m}-launch.png").exists() for m in MODELS):
        raise FileExistsError("smoke requires fresh evidence paths")
    results = {m: {"status": "NOT_RUN", "attempts": []} for m in MODELS}

    def save():
        # Retain completed families and the active stage even if CI interrupts a later step.
        tmp = report.with_suffix(".tmp")
        tmp.write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        tmp.replace(report)

    save()
    try:
        devices = json.loads(run("list", "devices", "available", "-j"))["devices"]
    except (subprocess.SubprocessError, OSError, ValueError, KeyError) as error:
        for result in results.values():
            result["reason"] = f"simulator inventory unavailable: {error}"
        save()
        raise
    known = {d["udid"].lower() for entries in devices.values() for d in entries}
    runtimes = sorted((r for r in devices if ".iOS-" in r), reverse=True)
    available = [(r, d) for r in runtimes for d in devices[r] if d.get("isAvailable")]

    for model in MODELS:
        result = results[model]
        choice = next(((r, d) for r, d in available if d["name"].startswith(model)), None)
        if not choice:
            result["reason"] = "no installed simulator device"
            save()
            continue
        runtime, device = choice
        result.update(status="RUNNING", simulator=device["name"], runtime=runtime)
        screenshot = output / f"{model}-launch.png"

        for attempt in (1, 2):
            # Never install into an already-running device. Retry only a timed-out
            # install or launch on a fresh simulator of the same type and runtime.
            fresh = attempt == 2 or device.get("state") != "Shutdown"
            record = {"number": attempt, "fresh": fresh, "status": "RUNNING", "steps": []}
            result["attempts"].append(record)

            def step(command, *args, seconds=150):
                item = {"stage": command, "status": "RUNNING", "timeoutSeconds": seconds}
                record["steps"].append(item)
                save()
                start = time.monotonic()
                try:
                    value = run(command, *args, seconds=seconds)
                    item["status"] = "OK"
                    return value
                except (subprocess.SubprocessError, OSError) as error:
                    item.update(status="TIMEOUT" if isinstance(error, subprocess.TimeoutExpired) else "FAIL",
                                reason=str(error), stderr=str(getattr(error, "stderr", "") or "")[-500:])
                    raise
                finally:
                    item["elapsedSeconds"] = round(time.monotonic() - start, 3)
                    save()

            sim_id = None
            retry = False
            booted = False
            try:
                if fresh:
                    kind = device.get("deviceTypeIdentifier")
                    if not kind:
                        raise ValueError("device type unavailable for an isolated simulator")
                    created = step("create", f"QFRemote-{model}-{uuid.uuid4().hex[:8]}",
                                   kind, runtime, seconds=60).strip()
                    if str(uuid.UUID(created)) != created.lower() or created.lower() in known:
                        raise ValueError("simctl did not return a new simulator identifier")
                    sim_id = created
                    known.add(sim_id.lower())
                else:
                    sim_id = device["udid"]
                record["device"] = sim_id
                try:
                    step("boot", sim_id)
                    booted = True
                except subprocess.TimeoutExpired:
                    # Boot may have completed after the CLI stopped waiting.
                    booted = True
                    raise
                step("bootstatus", sim_id, "-b", seconds=220)
                step("install", sim_id, str(app))
                launched = step("launch", "--terminate-running-process", sim_id, bundle).strip()
                if not re.fullmatch(re.escape(bundle) + r":\s*[1-9]\d*", launched):
                    raise ValueError("launch did not return the expected bundle and PID")
                step("io", sim_id, "screenshot", str(screenshot))
                png = screenshot.read_bytes()
                if not (png.startswith(b"\x89PNG\r\n\x1a\n") and png.endswith(b"IEND\xaeB\x60\x82")):
                    raise ValueError("simctl did not produce a complete PNG")
                record.update(status=COMPLETE, launch=launched, screenshot=screenshot.name)
            except (subprocess.SubprocessError, OSError, ValueError) as error:
                record.update(status="FAIL", reason=str(error),
                              stderr=str(getattr(error, "stderr", "") or "")[-500:])
                retry = (attempt == 1 and isinstance(error, subprocess.TimeoutExpired)
                         and record["steps"][-1]["stage"] in ("install", "launch")
                         and bool(device.get("deviceTypeIdentifier")))
            finally:
                # Never erase/delete the inventory device. Do not mask cleanup errors.
                for stage in (["shutdown"] if booted else []) + (["delete"] if fresh and sim_id else []):
                    try:
                        step(stage, sim_id, seconds=45)
                    except (subprocess.SubprocessError, OSError) as error:
                        record.update(status="FAIL", cleanupError=str(error))
                        retry = False
                save()
            if not retry:
                break

        result["status"] = record["status"]
        if result["status"] == COMPLETE:
            recovered_stage = next((item["stage"] for item in result["attempts"][0]["steps"]
                                    if item["status"] == "TIMEOUT"), None) if attempt == 2 else None
            result.update(launch=record["launch"], screenshot=screenshot.name,
                          recoveredAfterInstallTimeout=(recovered_stage == "install"),
                          recoveredAfterLaunchTimeout=(recovered_stage == "launch"),
                          note="No UI assertion or performance measurement.")
        else:
            result["reason"] = record.get("reason", record.get("cleanupError"))
            result["stderr"] = record.get("stderr", "")
        save()

    print(json.dumps(results, indent=2, ensure_ascii=False))
    return 0 if all(results[m]["status"] == COMPLETE for m in MODELS) else 1


if __name__ == "__main__":
    sys.exit(smoke(*map(Path, sys.argv[1:3])))
