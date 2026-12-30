"""Stop a pipeline run from an outdated copy of the code.

On 2026-12-29 an old checkout ran on live data and brought back retired formulas.
stop_if_outdated() compares this copy with origin/main and exits if main has
newer pipeline code. ALLOW_OUTDATED_CODE=1 (run_season_pipeline.py
--allow-outdated) skips it.
"""

import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
# What a run's numbers depend on. Site-only changes don't block a run.
CODE = ["*.py", "data/nil_budget_tiers.json", "data/archetype_rules.json"]


def _git(*args, cwd):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=60,
                          env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})


def missing_commits(cwd=HERE):
    """Newer pipeline commits on origin/main that this copy lacks, or None if it can't tell."""
    try:
        if _git("fetch", "--quiet", "origin", "main", cwd=cwd).returncode != 0:
            return None
        log = _git("log", "--no-merges", "--format=%h %cs %s", "HEAD..FETCH_HEAD", "--", *CODE, cwd=cwd)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return log.stdout.splitlines() if log.returncode == 0 else None


def stop_if_outdated(cwd=HERE):
    if os.environ.get("ALLOW_OUTDATED_CODE") == "1":
        return
    missing = missing_commits(cwd)
    if missing is None:
        print("  ⚠ Couldn't check GitHub for newer pipeline code. Make sure this copy is up to date (git pull).")
    elif missing:
        sys.exit("✗ This copy of the pipeline is out of date, so nothing was written. Run `git pull` and try "
                 "again.\n  Missing:\n" + "\n".join(f"    {m}" for m in missing[:10]))
