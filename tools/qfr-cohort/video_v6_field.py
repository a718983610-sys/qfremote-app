"""Offline V6 field-evidence intake for the QFRemote video stream.

This tool validates a physical three-group, five-stage evidence document that a
parent-line reviewer supplies. It does not authenticate people, devices or
signatures and it never contacts a host. A passing document still returns
release_verified=false: only independent human review of the original field
evidence can release the gate.

Groups: ordinary / pro / pro_expired, each with independent account, device,
ticket and session identities. Metrics: first_feedback, first_frame,
first_input_echo, reconnect, continuous_60s. Observed values need a bound raw
proof (unique reference and digest); 60 s continuity is acceptable only for an
entitled Pro group and only at >= 60000 ms. Expired groups cannot observe a fast
stream, input echo or continuity.
"""

import json
import re
import sys

GROUPS = ("ordinary", "pro", "pro_expired")
METRICS = ("first_feedback", "first_frame", "first_input_echo", "reconnect", "continuous_60s")
STATES = ("observed", "timeout", "blocked", "not_run", "rejected")
IDENTITIES = ("account", "device", "ticket", "session")
META = ("group", "account", "device", "ticket", "session", "build", "scope", "revision",
        "deployment", "reviewer", "origin", "artifact_sha256")
ROW_KEYS = set(META) | {"entitlement", "real_device", "fast_authorized",
                        "stream_authorized", "evidence_ref", "metrics"}
SAMPLE_KEYS = set(META) | {"entitlement", "real_device", "fast_authorized",
                           "stream_authorized", "stage_proofs"}
EXPECTED_AUTH = {
    "ordinary": {"entitlement": "ordinary", "fast_authorized": False, "stream_authorized": False},
    "pro": {"entitlement": "pro_current", "fast_authorized": True, "stream_authorized": True},
    "pro_expired": {"entitlement": "expired", "fast_authorized": False, "stream_authorized": False},
}
EXPECTED_MIN_OBSERVED = {
    "first_feedback": 30,
    "first_frame": 30,
    "first_input_echo": 30,
    "reconnect": 30,
    "continuous_60s": 5,
}


def slug(value, maxlen=80):
    return isinstance(value, str) and re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,%d}" % (maxlen - 1), value) is not None


def digest(value, length=64):
    return isinstance(value, str) and len(value) == length and re.fullmatch(r"[a-f0-9]+", value) is not None and any(c != "0" for c in value)


def check(document):
    if not isinstance(document, dict):
        raise ValueError("document must be an object")
    manifest = document.get("manifest")
    rows = document.get("rows")
    if not isinstance(manifest, dict):
        raise ValueError("manifest required")
    if not digest(manifest.get("revision"), 40):
        raise ValueError("pinned 40-hex revision required")
    if not slug(manifest.get("deployment"), 40):
        raise ValueError("deployment slug required")
    samples = manifest.get("samples")
    if not isinstance(samples, dict) or not samples:
        raise ValueError("independent sample manifest required")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 1000:
        raise ValueError("rows must contain 1..1000 samples")

    seen_refs = set()
    seen_artifacts = set()
    proof_refs = set()
    proof_shas = set()
    group_identities = {g: {k: set() for k in IDENTITIES} for g in GROUPS}
    counts = {g: {m: {s: 0 for s in STATES} for m in METRICS} for g in GROUPS}
    observed_ms = {g: {m: [] for m in METRICS} for g in GROUPS}
    groups_seen = set()

    for row in rows:
        if not isinstance(row, dict) or set(row) != ROW_KEYS:
            raise ValueError("invalid row fields")
        group = row["group"]
        if group not in GROUPS:
            raise ValueError("unknown group")
        groups_seen.add(group)
        evidence_ref = row["evidence_ref"]
        if not slug(evidence_ref) or evidence_ref in seen_refs:
            raise ValueError("duplicate or invalid evidence reference")
        seen_refs.add(evidence_ref)
        sample = samples.get(evidence_ref)
        if not isinstance(sample, dict):
            raise ValueError("independent reviewer sample missing")
        if set(sample) != SAMPLE_KEYS:
            raise ValueError("invalid independent sample fields")
        for key in META:
            if sample.get(key) != row.get(key):
                raise ValueError("independent sample binding mismatch: %s" % key)
        if row["revision"] != manifest["revision"] or row["deployment"] != manifest["deployment"]:
            raise ValueError("revision/deployment is not the pinned build")
        if row["scope"] != "authorized-device":
            raise ValueError("not an authorized-device sample")
        if row["origin"] != "physical" or row["real_device"] is not True:
            raise ValueError("physical real-device sample required")
        if not digest(row["artifact_sha256"]):
            raise ValueError("artifact digest required")
        if row["artifact_sha256"] in seen_artifacts:
            raise ValueError("reused evidence artifact")
        seen_artifacts.add(row["artifact_sha256"])
        if not digest(row["build"]):
            raise ValueError("pinned build digest required")
        if not slug(row["reviewer"]):
            raise ValueError("independent reviewer alias required")
        expected = EXPECTED_AUTH[group]
        for key, value in expected.items():
            if row[key] != value:
                raise ValueError("invalid %s authorization fact for %s" % (key, group))
        if group == "ordinary" and (row["fast_authorized"] or row["stream_authorized"]):
            raise ValueError("ordinary group cannot be authorized for fast/stream")
        if group == "pro_expired" and (row["fast_authorized"] or row["stream_authorized"]):
            raise ValueError("expired group cannot be authorized for fast/stream")
        for identity in IDENTITIES:
            if not slug(row[identity]):
                raise ValueError("invalid identity: %s" % identity)
            group_identities[group][identity].add(row[identity])

        proofs = sample["stage_proofs"]
        metrics = row["metrics"]
        if not isinstance(proofs, dict) or not isinstance(metrics, dict):
            raise ValueError("stage proofs and metrics required")
        if set(metrics) != set(METRICS):
            raise ValueError("all five metrics required")
        for metric in METRICS:
            value = metrics[metric]
            if not isinstance(value, dict) or set(value) != {"state", "ms", "proof_ref"}:
                raise ValueError("invalid metric %s" % metric)
            state = value["state"]
            ms = value["ms"]
            proof_ref = value["proof_ref"]
            if state not in STATES:
                raise ValueError("invalid metric state")
            observed_required = state in ("observed", "timeout")
            if observed_required:
                if not isinstance(ms, int) or isinstance(ms, bool) or not 1 <= ms <= 3600000:
                    raise ValueError("measured metric needs integer ms")
                if not slug(proof_ref):
                    raise ValueError("measured metric needs an independent proof")
            elif state == "rejected":
                if ms is not None:
                    raise ValueError("rejected metric must not carry a timing")
                if not slug(proof_ref):
                    raise ValueError("rejected metric needs an independent proof")
            else:
                if ms is not None or proof_ref is not None:
                    raise ValueError("unmeasured metric must be empty")
            if proof_ref is not None:
                proof = proofs.get(metric)
                if not isinstance(proof, dict) or proof.get("ref") != proof_ref or proof.get("state") != state or proof.get("ms") != ms:
                    raise ValueError("metric proof is not independently bound")
                if set(proof) != {"ref", "state", "ms", "started_at_ms", "ended_at_ms", "clock_source", "sha256"}:
                    raise ValueError("invalid proof fields")
                if proof["ref"] in proof_refs or proof["sha256"] in proof_shas:
                    raise ValueError("reused proof")
                proof_refs.add(proof["ref"])
                proof_shas.add(proof["sha256"])
                if not digest(proof["sha256"]):
                    raise ValueError("proof digest required")
                if proof["clock_source"] not in ("host-monotonic", "host-wall", "bridge-monotonic"):
                    raise ValueError("unsupported clock source")
                started, ended = proof["started_at_ms"], proof["ended_at_ms"]
                if not isinstance(started, int) or not isinstance(ended, int) or isinstance(started, bool) or isinstance(ended, bool) or ended < started:
                    raise ValueError("invalid proof time window")
                if ms is not None and ended - started != ms:
                    raise ValueError("proof window does not match reported timing")
            if metric == "continuous_60s":
                if state == "observed" and (group != "pro" or ms < 60000):
                    raise ValueError("continuous 60 s can only be observed by an entitled Pro group at >= 60000 ms")
                if group in ("ordinary", "pro_expired") and state == "observed":
                    raise ValueError("non-Pro group cannot claim continuous fast video")
            if metric in ("first_feedback", "first_frame", "first_input_echo") and group == "pro_expired" and state == "observed":
                raise ValueError("expired group cannot observe a current stream or input echo")
            counts[group][metric][state] += 1
            if state == "observed":
                observed_ms[group][metric].append(ms)

    if groups_seen != set(GROUPS):
        raise ValueError("all three independent groups are required")
    for i, left in enumerate(GROUPS):
        for right in GROUPS[i + 1:]:
            for identity in IDENTITIES:
                shared = group_identities[left][identity] & group_identities[right][identity]
                if shared:
                    raise ValueError("cross-group identity reuse: %s %s" % (identity, sorted(shared)[0]))

    summary = {}
    sufficient = True
    for group in GROUPS:
        summary[group] = {}
        for metric in METRICS:
            values = observed_ms[group][metric]
            entry = {"observed": len(values), "states": counts[group][metric]}
            if values:
                values_sorted = sorted(values)
                entry["p50_ms"] = values_sorted[(len(values_sorted) - 1) // 2]
                if len(values_sorted) >= 20:
                    rank = max(1, -(-95 * len(values_sorted) // 100))
                    entry["p95_ms"] = values_sorted[min(len(values_sorted) - 1, rank - 1)]
                else:
                    entry["p95_ms"] = None
                    entry["p95_note"] = "fewer than 20 observed samples; no p95 reported"
            needed = EXPECTED_MIN_OBSERVED[metric]
            if group == "pro_expired":
                needed = 0
            elif metric == "continuous_60s" and group != "pro":
                needed = 0
            if len(values) < needed:
                sufficient = False
                entry["needed"] = needed
            summary[group][metric] = entry

    return {
        "classification": "offline_field_manifest_check_only",
        "release_verified": False,
        "reported_groups": len(groups_seen),
        "missing_groups": [g for g in GROUPS if g not in groups_seen],
        "samples": len(rows),
        "sufficient_samples": sufficient,
        "metrics": summary,
        "note": "A passing check is not a release. Original evidence, identities and authorizations require independent human review.",
    }


def blank_template():
    return {
        "note": "BLANK_TEMPLATE_NOT_EVIDENCE",
        "schema": "video-v6-field-1",
        "manifest": {"revision": None, "deployment": None, "samples": {}},
        "rows": [],
        "required_groups": list(GROUPS),
        "required_metrics": list(METRICS),
        "hint": "Fill only from authorized physical evidence; secrets never belong here.",
    }


def main(argv):
    if "--template" in argv:
        out = argv[argv.index("--template") + 1] if len(argv) > argv.index("--template") + 1 else None
        text = json.dumps(blank_template(), indent=2, ensure_ascii=False) + "\n"
        if out:
            with open(out, "w", encoding="utf-8") as handle:
                handle.write(text)
        else:
            sys.stdout.write(text)
        return 0
    if "--check" in argv:
        path = argv[argv.index("--check") + 1]
        with open(path, "r", encoding="utf-8") as handle:
            document = json.load(handle)
        try:
            result = check(document)
        except ValueError as error:
            sys.stdout.write(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False) + "\n")
            return 1
        sys.stdout.write(json.dumps({"ok": True, **result}, ensure_ascii=False, indent=2) + "\n")
        return 0
    sys.stderr.write("usage: video_v6_field.py --template [file] | --check <evidence.json>\n")
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
