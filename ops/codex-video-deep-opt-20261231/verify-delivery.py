"""Check the delivered candidate evidence; this does not contact production.

Run from any directory after the evidence bundle has been generated. Repeated
runs of these checks are not additional product tests in TEST-RESULTS.json.
"""
import hashlib
import json
import pathlib
import re
import subprocess

here = pathlib.Path(__file__).resolve().parent
repo = here.parents[1]


def read(name):
    return json.loads((here / name).read_text())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def tap(path):
    text = path.read_text()
    result = {}
    for name in ("tests", "pass", "fail", "cancelled", "skipped", "todo"):
        rows = re.findall(r"^# " + name + r" (\d+)\s*$", text, re.M)
        assert rows, (str(path), "missing TAP footer", name)
        result[name] = int(rows[-1])
    assert result["tests"] == result["pass"] + result["fail"] + result["skipped"]
    return result


provenance = read("PROVENANCE.json")
results = read("TEST-RESULTS.json")
assert provenance["testedCodeHead"] == results["codeHead"]
assert not provenance["actualHost"] and not provenance["productionBytesAvailable"]
assert results["formalAcceptance"] == "0/8"
for group in ("runtimeSourceSha256", "dependencySha256", "measurementOnlySha256", "readOnlyEntrypointEvidenceSha256"):
    for name, expected in provenance[group].items():
        assert digest(repo / name) == expected, (group, name, "changed bytes")

node_pass = 0
for suite in results["nodeSuites"]:
    actual = tap(here / suite["log"])
    for name, value in actual.items():
        assert suite[name] == value, (suite["suite"], name)
    assert actual["fail"] == actual["cancelled"] == actual["skipped"] == actual["todo"] == 0
    node_pass += actual["pass"]
assert node_pass == 438
assert node_pass + results["coreWorkspace"]["pass"] + results["additionalCoreQuic"]["pass"] == results["distinctCandidatePass"] == 1343
assert results["distinctIgnoredNotRun"] == 67
core_text = (here / "evidence/candidate-core-final.log").read_text()
core_rows = re.findall(r"test result: ok\. (\d+) passed; (\d+) failed; (\d+) ignored;", core_text)
assert [sum(int(row[i]) for row in core_rows) for i in range(3)] == [904, 0, 68]
assert "test result: ok. 1 passed; 0 failed;" in (here / "evidence/core-quic-120s.log").read_text()

parent_count = 0
for directory in ("parents", "parents-batch"):
    cases = read("evidence/" + directory + "/results.json")["cases"]
    for case in cases:
        actual = tap(here / "evidence" / directory / (case["phase"] + "-" + case["case"] + ".tap"))
        assert case["expected"]
        assert all(actual[name] == case[name] for name in ("tests", "pass", "fail"))
        assert (actual["fail"] > 0 and case["exitCode"] != 0) if case["phase"] == "parent" else (actual["fail"] == 0 and case["exitCode"] == 0)
        parent_count += 1
assert parent_count == 40

long_path = here / "evidence/hd-release-final-36min"
long_result = json.loads((long_path / "result.json").read_text())
assert long_result["head"] == provenance["testedCodeHead"]
assert long_result["exitCode"] == 0 and long_result["elapsedSeconds"] >= 2160
assert not long_result["actualHost"] and long_result["sessionLifetimeMs"] == 1800000
assert tap(long_path / "transport.tap")["fail"] == 0
for name, expected in long_result["files"].items():
    assert digest(repo / name) == expected, ("soak fingerprint", name)
metrics = []
progress = []
for line in (long_path / "transport.tap").read_text().splitlines():
    try:
        row = json.loads(line.removeprefix("# "))
    except ValueError:
        continue
    if isinstance(row, dict) and "scheduledFps" in row:
        metrics.append(row)
    elif isinstance(row, dict) and "elapsed" in row:
        progress.append(row)
assert len(metrics) == 1
metric = metrics[0]
assert metric["simulatedHostRestarts"] == 1 and metric["manualClose"]
assert metric["opens"] >= 3 and metric["postRolloverKeyboard"] == 202
# A five-second input sampler need not catch the short rollover window.
# Prove a new control opened after the natural 30m boundary and before the
# separately scheduled 32m simulated host close, instead of requiring that
# incidental sampler counter to be nonzero.
assert any(1800000 <= row["elapsed"] < 1920000 and row["opens"] >= 2
    and row["simulatedHostRestarts"] == 0 for row in progress)
assert metric["inputSamples"] == metric["submitted"]
assert any("409" in key and value > 0 for key, value in metric["nonSuccess"].items())
assert len(metric["resources"]) >= 36
assert len({row["pid"] for row in metric["resources"]}) == 1

quiet = read("evidence/quiet-release-done.json")
assert quiet["exitCode"] == 0
quiet_source = read("evidence/quiet-release-source.json")
assert quiet_source["codeHead"] == provenance["testedCodeHead"]
assert not quiet_source["otherTaskSoaksRunning"]
for run in read("evidence/ab-quiet-release-runs.json"):
    assert run["exitCode"] == 0
    if run["label"].startswith("candidate"):
        assert run["head"] == provenance["testedCodeHead"]
    assert tap(here / "evidence" / (run["label"] + "-segments.tap"))["fail"] == 0

for row in read("evidence/frozen-files-final.json"):
    assert row["unchanged"] and row["before"] == row["after"]
    assert digest(repo / row["file"]) == row["before"]

for line in (here / "EVIDENCE.sha256").read_text().splitlines():
    expected, name = line.split("  ", 1)
    assert digest(here / name) == expected, ("evidence digest", name)

for document in here.glob("*.md"):
    for target in re.findall(r"\[[^\]]+\]\(([^)]+)\)", document.read_text()):
        if "://" in target or target.startswith("#"):
            continue
        path = (document.parent / target.split("#", 1)[0]).resolve()
        assert path.exists(), (document.name, "missing link target", target)

changed = subprocess.check_output(["git", "diff", "--name-only", provenance["appBase"]], cwd=repo, text=True).splitlines()
assert not any(path.startswith("AppleApp/") for path in changed)
assert not any(path == "server/ext/license-core.js" for path in changed)

print(json.dumps({"evidenceVerified": True, "codeHead": provenance["testedCodeHead"],
    "distinctCandidatePass": results["distinctCandidatePass"], "parentRuns": parent_count,
    "simulatedHdWallClockSeconds": long_result["elapsedSeconds"],
    "actualHost": False, "formalAcceptance": "0/8"}, ensure_ascii=False))
