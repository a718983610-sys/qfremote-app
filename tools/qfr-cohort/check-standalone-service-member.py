"""Assert that a QFCore standalone delivery cannot install a compat unit."""
import sys
from zipfile import ZipFile

with ZipFile(sys.argv[1]) as archive:
    units = {name for name in archive.namelist() if name.endswith(".service")}
    assert units == {"server/product-session/qfremote-product-session.service"}, units
    unit = archive.read(next(iter(units))).decode()
    start = [line for line in unit.splitlines() if line.startswith("ExecStart=")]
    assert start == ["ExecStart=/usr/bin/env node /opt/qfremote-product-session/server/product-session/standalone.cjs"], start
    assert not any(name.startswith("server/ext/") or name.startswith("server/meshcentral/") for name in archive.namelist())
    print("Only QFCore systemd unit is in the standalone archive.")
