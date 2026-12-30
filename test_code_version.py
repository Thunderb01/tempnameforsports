"""python test_code_version.py -- builds throwaway git repos, no network."""
import os
import subprocess
import tempfile

import code_version as cv

os.environ.pop(cv.CHECKED, None)
os.environ.pop(cv.OVERRIDE, None)


def git(repo, *a):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *a],
                   cwd=repo, check=True, capture_output=True)


def write(repo, path, text):
    full = os.path.join(repo, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w") as f:
        f.write(text)


def commit(repo, path, text):
    write(repo, path, text)
    git(repo, "add", "-A")
    git(repo, "commit", "-m", path)


def stops(repo):
    os.environ.pop(cv.CHECKED, None)
    try:
        cv.require_current_code(repo)
        return False
    except SystemExit as e:
        return str(e)


with tempfile.TemporaryDirectory() as tmp:
    a, hub, b = (os.path.join(tmp, n) for n in ("a", "hub", "b"))
    os.mkdir(a)
    git(a, "init", "-b", "main")
    commit(a, "data/nil_budget_tiers.json", "20M")
    commit(a, "metrics.py", "old")
    git(tmp, "clone", "--bare", a, hub)
    git(tmp, "clone", hub, b)
    git(a, "remote", "add", "origin", hub)

    assert not stops(b), "up to date"
    commit(a, "src/page.jsx", "x"); commit(a, "data/torvik_2027.csv", "x"); commit(a, "test_x.py", "x")
    git(a, "push", "origin", "main")
    assert not stops(b), "site, data and test changes don't matter"

    commit(a, "data/nil_budget_tiers.json", "15M"); git(a, "push", "origin", "main")
    assert "nil_budget_tiers.json" in stops(b), "the Dec 29 case: an old budget"
    os.environ[cv.OVERRIDE] = "1"
    assert not stops(b), "override"
    del os.environ[cv.OVERRIDE]
    write(b, "data/nil_budget_tiers.json", "15M")
    assert not stops(b), "same content already here"
    git(b, "checkout", "--", ".")
    git(b, "pull", "origin", "main")
    commit(b, "metrics.py", "my own newer work")
    assert not stops(b), "a branch that is ahead of main"
    commit(a, "metrics.py", "someone else's"); git(a, "push", "origin", "main")
    assert "metrics.py" in stops(b), "both sides changed it"

    git(b, "remote", "set-url", "origin", os.path.join(tmp, "gone"))
    assert "Couldn't check" in stops(b), "main unreachable"
print("code_version: all checks passed")
