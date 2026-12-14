#!/usr/bin/env python3
"""Judge a directory of saved Apple simulator launch evidence.

Reads simulator-launch.json, the screenshot it names, and ui-readiness.json.
Does not start a simulator and does not contact CI.

Acceptance (VERDICT: PASS) for every family requires all of:
  - the last launch step completed and the saved status is LAUNCH_COMMAND_COMPLETED
  - a launch receipt containing a positive PID
  - a complete PNG screenshot with at least one non-black pixel
  - ui-readiness.json with asserted true and one present observation

A launch timeout, an empty stderr field, a black screenshot, or the saved note
"No UI assertion or performance measurement." does not satisfy those items.
When an item is absent, the result names it. The result does not explain why
a product build produced the saved evidence.
"""
import json
import struct
import sys
import zlib
from pathlib import Path

COMPLETE = "LAUNCH_COMMAND_COMPLETED"
DISCLAIMER = "No UI assertion or performance measurement."
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
PNG_IEND = b"IEND\xaeB`\x82"


def classify_png(data):
    """Return black, non-black, incomplete, or undecoded. Does not interpret a scene."""
    if not isinstance(data, (bytes, bytearray)) or not data.startswith(PNG_MAGIC) or not data.endswith(PNG_IEND):
        return "incomplete"
    pos = 8
    width = height = bit = color = interlace = None
    idat = bytearray()
    saw_end = False
    try:
        while pos + 8 <= len(data):
            length = struct.unpack(">I", data[pos:pos + 4])[0]
            tag = data[pos + 4:pos + 8]
            start = pos + 8
            end = start + length
            if end + 4 > len(data):
                return "incomplete"
            chunk = data[start:end]
            if tag == b"IHDR":
                if length < 13:
                    return "incomplete"
                width, height, bit, color, _compression, _filt, interlace = struct.unpack(">IIBBBBB", chunk[:13])
            elif tag == b"IDAT":
                idat.extend(chunk)
            elif tag == b"IEND":
                saw_end = True
                break
            pos = end + 4
    except struct.error:
        return "incomplete"
    channels = {0: 1, 2: 3, 4: 2, 6: 4}.get(color)
    if not saw_end or width is None or not width or not height or bit != 8 or channels is None or interlace != 0:
        return "undecoded" if saw_end else "incomplete"
    try:
        raw = zlib.decompress(bytes(idat))
    except zlib.error:
        return "incomplete"
    stride = width * channels
    expected = height * (stride + 1)
    if len(raw) < expected:
        return "incomplete"
    previous = bytearray(stride)
    offset = 0
    saw_pixel = False
    for _y in range(height):
        filter_type = raw[offset]
        offset += 1
        row = bytearray(raw[offset:offset + stride])
        offset += stride
        if filter_type > 4:
            return "undecoded"
        for index in range(stride):
            left = row[index - channels] if index >= channels else 0
            up = previous[index]
            up_left = previous[index - channels] if index >= channels else 0
            if filter_type == 1:
                row[index] = (row[index] + left) & 255
            elif filter_type == 2:
                row[index] = (row[index] + up) & 255
            elif filter_type == 3:
                row[index] = (row[index] + ((left + up) // 2)) & 255
            elif filter_type == 4:
                row[index] = (row[index] + _paeth(left, up, up_left)) & 255
        for x in range(width):
            saw_pixel = True
            pixel = row[x * channels:(x + 1) * channels]
            gray = channels in (1, 2)
            rgb = pixel[:1] * 3 if gray else pixel[:3]
            if rgb != b"\x00\x00\x00":
                return "non-black"
        previous = row
    return "black" if saw_pixel else "incomplete"


def _paeth(left, up, up_left):
    estimate = left + up - up_left
    distances = (abs(estimate - left), abs(estimate - up), abs(estimate - up_left))
    return (left, up, up_left)[distances.index(min(distances))]


def _load_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8")), None
    except (OSError, UnicodeError, json.JSONDecodeError):
        return None, "unreadable"


def _screenshot_name(family, attempt):
    for source in (family, attempt):
        name = source.get("screenshot")
        if isinstance(name, str):
            return name
    return None


def _launch_receipt(family, attempt):
    for source in (family, attempt):
        receipt = source.get("launch")
        if isinstance(receipt, str):
            return receipt.strip()
    return ""


def _pid(receipt):
    if not receipt or ":" not in receipt:
        return None
    bundle, _, pid = receipt.rpartition(":")
    pid = pid.strip()
    if bundle.strip() and pid.isdigit() and not pid.startswith("0"):
        return pid
    return None


def _stderr_line(family, attempt, launch_step):
    for source in (launch_step, attempt, family):
        if isinstance(source, dict) and "stderr" in source:
            value = source.get("stderr")
            if value is None or (isinstance(value, str) and value.strip() == ""):
                return "stderr: empty"
            if isinstance(value, str):
                return "stderr: non-empty"
            return "stderr: unreadable"
    return "missing: stderr"


def _readiness_block(payload, family_name, family_count):
    if not isinstance(payload, dict):
        return None
    families = payload.get("families")
    if isinstance(families, dict):
        return families.get(family_name)
    if payload.get("family") == family_name:
        return payload
    if "family" not in payload and "families" not in payload and family_count == 1:
        return payload
    return None


def _readiness_present(block):
    if not isinstance(block, dict) or block.get("asserted") is not True:
        return False
    observations = block.get("observations")
    if not isinstance(observations, list):
        return False
    for item in observations:
        if not isinstance(item, dict) or item.get("present") is not True:
            continue
        name = item.get("name")
        if isinstance(name, str) and name.strip() and name.strip() != DISCLAIMER:
            return True
    return False


def _safe_file(directory, name):
    if not isinstance(name, str) or not name or Path(name).name != name:
        return None
    path = directory / name
    if path.is_file():
        return path
    return None


def judge_family(directory, family_name, family, readiness, family_count):
    attempt = {}
    attempts = family.get("attempts")
    if isinstance(attempts, list) and attempts and isinstance(attempts[-1], dict):
        attempt = attempts[-1]
    steps = attempt.get("steps") if isinstance(attempt.get("steps"), list) else []
    launch_steps = [step for step in steps if isinstance(step, dict) and step.get("stage") == "launch"]
    launch_step = launch_steps[-1] if launch_steps else None
    receipt = _launch_receipt(family, attempt)
    pid = _pid(receipt)
    lines = [f"family: {family_name}"]
    passed = True

    if launch_step is None:
        lines.append("missing: launch")
        passed = False
        launch_status = None
    else:
        launch_status = launch_step.get("status")
        if launch_status == "TIMEOUT":
            lines.append("launch: TIMEOUT")
            passed = False
        elif launch_status == "OK" and family.get("status") == COMPLETE and pid:
            lines.append(f"launch: {COMPLETE}")
        elif launch_status == "OK":
            lines.append("launch: OK")
            passed = False
        else:
            lines.append(f"launch: {launch_status if isinstance(launch_status, str) else 'unreadable'}")
            passed = False

    if launch_step is not None and launch_status != "OK":
        lines.append(_stderr_line(family, attempt, launch_step))

    if pid:
        lines.append(f"pid: {pid}")
    else:
        lines.append("missing: pid")
        passed = False

    shot_name = _screenshot_name(family, attempt)
    shot_path = _safe_file(directory, shot_name) if shot_name else None
    if shot_path is None:
        lines.append("missing: screenshot")
        passed = False
    else:
        kind = classify_png(shot_path.read_bytes())
        lines.append(f"screenshot: {kind}")
        if kind != "non-black":
            passed = False

    block = _readiness_block(readiness, family_name, family_count)
    if _readiness_present(block):
        lines.append("ui-readiness: present")
    else:
        lines.append("missing: ui-readiness")
        passed = False

    verdict = "PASS" if passed else "NOT_PASS"
    lines.append(f"family-verdict: {verdict}")
    return "\n".join(lines), verdict


def judge_directory(directory):
    directory = Path(directory)
    report_path = directory / "simulator-launch.json"
    if not directory.is_dir() or not report_path.is_file():
        return "missing: simulator-launch.json\nVERDICT: NOT_PASS\n", 1
    report, error = _load_json(report_path)
    if error or not isinstance(report, dict):
        return "missing: simulator-launch.json\nVERDICT: NOT_PASS\n", 1
    families = [(name, body) for name, body in report.items() if isinstance(body, dict)]
    if not families:
        return "missing: launch\nVERDICT: NOT_PASS\n", 1
    readiness = None
    readiness_path = directory / "ui-readiness.json"
    if readiness_path.is_file():
        readiness, error = _load_json(readiness_path)
        if error:
            readiness = None
    blocks = []
    verdicts = []
    for name, body in families:
        block, verdict = judge_family(directory, name, body, readiness, len(families))
        blocks.append(block)
        verdicts.append(verdict)
    overall = "PASS" if verdicts and all(item == "PASS" for item in verdicts) else "NOT_PASS"
    text = "\n\n".join(blocks) + f"\nVERDICT: {overall}\n"
    return text, 0 if overall == "PASS" else 1


def main(argv):
    if len(argv) != 2:
        print("usage: check_launch_evidence.py <evidence-dir>", file=sys.stderr)
        return 2
    text, code = judge_directory(argv[1])
    sys.stdout.write(text)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv))
