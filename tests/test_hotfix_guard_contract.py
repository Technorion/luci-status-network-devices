#!/usr/bin/env python3
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "packaging" / "router_hotfix_delayed_rollback.sh"


def main() -> int:
    text = SCRIPT.read_text(encoding="utf-8")

    assert 'if [ "${1:-}" = "start" ]' in text
    assert 'start-stop-daemon -S -b -m -p "$pidfile" -x "$0" -- run "$@"' in text
    assert 'if [ "${1:-}" = "run" ]' in text
    assert "nohup" not in text

    shell = shutil.which("sh")
    if shell:
        subprocess.run([shell, "-n", str(SCRIPT)], check=True)

    print("hotfix rollback guard contract: PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
