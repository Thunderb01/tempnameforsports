"""
Stops a script from writing to Supabase when this checkout is missing changes that
are already on main.

Why: on 2026-12-29 the season pipeline ran from an outdated checkout. It brought back
old formulas and the $20M high-major budget, and roughly doubled many live prices.

    from code_version import require_current_code
    require_current_code()        # before the first write, never on a dry run

"Missing" = main changed a Python script in the repo root or data/nil_budget_tiers.json
since this branch last took main in, and the copy here differs. Other files (the site,
new season data) never stop a run. If main can't be checked (offline, no git), it stops
too. Set ALLOW_OUTDATED_CODE=1 to run anyway.

An outdated checkout doesn't have this file, so supabase/block_outdated_prices.sql
guards the same thing inside the database.
"""

import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CHECKED = "BTP_CODE_CHECKED"   # set for the steps run_season_pipeline.py starts
OVERRIDE = "ALLOW_OUTDATED_CODE"


def _git(*args, repo):
    r = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip() or f"git {args[0]} failed")
    return r.stdout


def _matters(path):
    return path == "data/nil_budget_tiers.json" or ("/" not in path and path.endswith(".py") and not path.startswith("test_"))


def outdated_files(repo=HERE):
    """Files main has a newer version of. Raises if main can't be checked."""
    main = _git("ls-remote", "origin", "refs/heads/main", repo=repo).split()
    if not main:
        raise RuntimeError("no main branch on origin")
    main = main[0]
    try:
        _git("cat-file", "-e", f"{main}^{{commit}}", repo=repo)
    except RuntimeError:
        _git("fetch", "--quiet", "origin", "main", repo=repo)
    base = _git("merge-base", "HEAD", main, repo=repo).strip()
    changed = [f for f in _git("diff", "--name-only", base, main, repo=repo).splitlines() if _matters(f)]
    # Compared with the working copy, so changes already brought in by hand or by a squash merge pass.
    return [f for f in changed if _git("diff", "--name-only", main, "--", f, repo=repo).strip()]


def require_current_code(repo=HERE):
    if os.environ.get(CHECKED) or os.environ.get(OVERRIDE):
        return
    try:
        old = outdated_files(repo)
    except (RuntimeError, OSError, subprocess.TimeoutExpired) as e:
        sys.exit(f"\n✗ Couldn't check this code against main ({e}). Nothing was written.\n"
                 f"  Check your connection and try again, or set {OVERRIDE}=1 to run anyway.")
    if old:
        sys.exit("\n✗ This copy of the code is out of date. Nothing was written.\n"
                 f"  Newer on main: {', '.join(old)}\n"
                 "  Run `git pull origin main`, then try again.")
    os.environ[CHECKED] = "1"
