"""Static checks for an illustrative local-only preference UI; no product execution."""
import json
import subprocess
from html.parser import HTMLParser

BASE = "f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa"
SPEC = "ops/integrate-20261230/channel-preference-consent-spec-20261231.json"
MOCK = "docs/CHANNEL-PREFERENCE-DEMO-20261231.html"
CHECK = "ops/integrate-20261230/check-channel-preference-consent-20261231.py"
WORKFLOW = ".github/workflows/channel-preference-consent-20261231.yml"

def git(*args):
    return subprocess.check_output(["git", *args])

def gt(*args):
    return git(*args).decode().strip()

def need(cond, label):
    if not cond:
        raise SystemExit("DEMO_INCONSISTENT " + label)

class LocalMarkup(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.inputs = []
        self.buttons = []
        self.forbidden = []
        self.unavailable = []
        self.csp = []
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in {"script", "form", "iframe", "object", "embed", "link", "audio", "video", "img"}:
            self.forbidden.append(tag)
        for k in a:
            if k.startswith("on") or k in {"href", "src", "srcset", "action", "formaction", "srcdoc"}:
                self.forbidden.append(tag + ":" + k)
        if tag == "input":
            self.inputs.append(a)
        if tag == "button":
            self.buttons.append(a)
        if "unavailable" in a.get("class", "").split():
            self.unavailable.append(a)
        if tag == "meta" and a.get("http-equiv") == "Content-Security-Policy":
            self.csp.append(a.get("content", ""))

head = gt("rev-parse", "HEAD")
print("HEAD=" + head)
print("BASE=" + BASE)
need(gt("merge-base", BASE, head) == BASE, "base")
changes = set(git("diff", "--name-only", "-z", "--no-renames", BASE, head).decode().split("\x00")) - {""}
need(changes == {SPEC, MOCK, CHECK, WORKFLOW}, "non-product changed paths")
print("NON_PRODUCT_PATHS 4/4")
path = "server/ext/license-core.js"
need(gt("rev-parse", f"{BASE}:{path}") == gt("rev-parse", f"{head}:{path}"),
     "frozen source")
print("FROZEN_LICENSE_UNCHANGED PASS")

spec = json.loads(git("show", f"{head}:{SPEC}"))
need(spec["kind"] == "NON_OPERATIONAL_USER_PREFERENCE_SPEC" and spec["base"] == BASE,
     "spec scope")
need(spec["current_owner_direction"]["recorded"].startswith("13:39 CST"),
     "latest direction recorded")
tiers = {x["id"]: x for x in spec["tiers"]}
ordinary, pro = tiers["ordinary"], tiers["pro"]
need(ordinary["visible_preferences"] == ["snapshot"] and ordinary["unavailable_preferences"] == ["video"]
     and ordinary["display_default"] == "snapshot"
     and ordinary["intended_entitlement_policy"] == "ORDINARY_SNAPSHOT_ONLY", "ordinary only snapshot")
need(pro["visible_preferences"] == ["snapshot", "video"] and pro["display_default"] == "video"
     and pro["intended_entitlement_policy"] == "PRO_TWO_PREFERENCES_AFTER_AUTHORIZATION",
     "Pro default and choice")
need(all(t["actual_entitlement_verification"] == "UNVERIFIED" for t in tiers.values()), "actual policy verification")
print("ORDINARY_SNAPSHOT_ONLY PASS (policy display)")
print("PRO_DEFAULT_VIDEO_WITH_SNAPSHOT_PREFERENCE PASS (policy display)")
hyp = spec["hypothetical_pro_visual_state"]
need(hyp["selected_preference"] == hyp["hypothetical_active_display"] == "video"
     and hyp["hypothetical_suspended_display"] == "snapshot", "hypothetical selected/unselected labels")
need(not any(hyp[k] for k in ("actual_authorization", "actual_session", "actual_preconnect_or_warm_up",
                             "actual_parallel_operations", "actual_channel_readiness_proven")),
     "no real channels")
print("PRO_HYPOTHETICAL_ACTIVE_SUSPENDED PASS (display only; not actual channels)")
need(spec["historical_entitlement_conflict"]["actual_entitlement_identity"] == "UNVERIFIED_HOLD"
     and not spec["historical_entitlement_conflict"]["permission_or_license_change"]
     and not spec["explicit_preference"]["silently_override"]
     and all(spec["guardrails"].values()), "authorization and unavailable choice boundaries")
need(not any(spec["execution_limits"].values())
     and not spec["demonstration"]["product_runtime_connection"]
     and not spec["demonstration"]["actual_channel_wired"]
     and spec["formal_acceptance"] == {"passed": 0, "total": 8}, "no operations")
print("CONSENT_EXPIRY_REVOCATION_AND_STOP_PRESERVED PASS (spec only)")
print("UNAVAILABLE_CHOICE_NOT_SILENTLY_REROUTED PASS (spec only)")

raw = git("show", f"{head}:{MOCK}").decode()
parser = LocalMarkup()
parser.feed(raw)
need(not parser.forbidden and len(parser.csp) == 1 and "default-src 'none'" in parser.csp[0]
     and "form-action 'none'" in parser.csp[0] and "url(" not in raw.lower(),
     "no remote/script/submission surface")
need(len(parser.inputs) == 3 and all(x.get("type") == "radio" for x in parser.inputs),
     "illustrative solo radio selections only")
o = [x for x in parser.inputs if x["name"] == "ordinary-preference"]
p = [x for x in parser.inputs if x["name"] == "pro-preference"]
need(len(o) == 1 and o[0]["value"] == "snapshot" and "checked" in o[0], "ordinary local choice")
need({x["value"] for x in p} == {"snapshot", "video"} and
     [x["value"] for x in p if "checked" in x] == ["video"], "Pro local default")
need(len(parser.unavailable) == 1 and parser.unavailable[0].get("aria-disabled") == "true"
     and "普通会员不可用" in parser.unavailable[0].get("aria-label", ""), "ordinary video unavailable")
need(len(parser.buttons) == 2 and all("disabled" in x and x.get("type") == "button" for x in parser.buttons),
     "all actual-use controls inert")
print("STATIC_LOCAL_PREFERENCES 1/1 ordinary; 2/2 Pro; defaults verified")
print("ORDINARY_VIDEO_NONSELECTABLE PASS")
print("ACTUAL_USE_CONTROLS_DISABLED 2/2")
print("NO_SCRIPT_NO_EXTERNAL_IO_NO_SUBMISSION PASS")
labels = ["13", "假设活动", "假设挂起", "没有建立、预热、并行或切换任何实际通道",
          "实际通道未接线", "不悄悄改成快照", "用户主动断开：停止", "敏感操作需明确确认",
          "授权与同意未确认"]
# The latest timestamp is in the JSON, not required on the user-facing mock.
need(all(t in raw for t in labels[1:]), "explicit visible limitations")
print("VISIBLE_BOUNDARY_LABELS PASS")
print("PREFERENCE_SPEC_AND_MOCK_STRUCTURE PASS (illustrative only)")
print("ACTUAL_CHANNELS_WIRED 0")
print("FORMAL_ACCEPTANCE 0/8")
print("STATIC_ONLY no product, remote action, routing, authorization change, deploy or signing")
