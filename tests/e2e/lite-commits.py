#!/usr/bin/env python3
"""TEST-ONLY: print a fixture commits JSON array (newest first).

Usage: lite-commits.py sha:parent:dateIso:lines:prefix [...]
  lines  = total meaningful added lines, spread over files of <=5
           (the verifier's per-file estimate shape, like codeFiles)
  prefix = filename prefix (distinct prefixes -> distinct diffs)
A parent of "-" means no parents (root commit).
"""
import json
import sys

commits = []
for spec in sys.argv[1:]:
    # sha:parent:dateIso:lines:prefix — the date itself contains
    # colons, so split sha/parent off the front and lines/prefix
    # off the back.
    sha, rest = spec.split(":", 1)
    parent, rest = rest.split(":", 1)
    date, lines, prefix = rest.rsplit(":", 2)
    lines = int(lines)
    files = []
    remaining = lines
    i = 1
    while remaining > 0:
        chunk = min(5, remaining)
        files.append({
            "filename": f"docs/{prefix}{i}.md" if prefix.endswith("-docs") else f"src/feature/{prefix}{i}.ts",
            "status": "added",
            "additions": chunk,
            "deletions": 0,
            "changes": chunk,
        })
        remaining -= chunk
        i += 1
    commits.append({
        "sha": sha,
        "message": f"feat: {prefix}",
        "date": date,
        "authorLogin": "testauthor",
        "parents": [] if parent == "-" else [parent],
        "files": files,
    })
print(json.dumps(commits))
