"""Linux Swift harness for the candidate gate, without SwiftUI or OS clipboard."""
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
panel = (root / "Sources/RemotePanel.swift").read_text()
engine = root / "Services/Sources/AppleClientServices/ProductViewForeground.swift"
interfaces = panel.split("\nenum NativeTouchAction", 1)[1].split("\nprivate struct NativeProductInputKey", 1)[0]
gate = panel.split("\n@MainActor private final class NativeTouchGate", 1)[1].split(
    "\n@MainActor private final class NativeReadOnlyViewModel", 1
)[0]
source = ("import Foundation\n\nenum NativeTouchAction" + interfaces +
          "\n@MainActor private final class NativeTouchGate" + gate +
          "\n" + Path(__file__).with_name("touch-receipt-lifecycle-fixture.swift").read_text())
with tempfile.TemporaryDirectory() as temp:
    base = Path(temp)
    swift = base / "receipt-harness.swift"
    exe = base / "receipt-harness"
    swift.write_text(source)
    subprocess.run([sys.argv[1], "-parse-as-library", "-module-cache-path", str(base),
                    str(swift), str(engine), str(engine.with_name("ProductSessionContract.swift")), "-o", str(exe)], check=True, timeout=90)
    subprocess.run([str(exe)], check=True, timeout=15)
