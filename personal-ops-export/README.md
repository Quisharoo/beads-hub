# Personal ops export

Files that belong to one owner's machines, moved out of `ops/` because neither
the Pro's dispatcher (`ops/dispatch.py`) nor hel's ops-sync (`ops/sync.py`,
`ops/weekly.py`) loads them. They are staged here to move to a private repo.

- `coach_otlp_archive.py`, its test and `coach-otlp-archive.json.example`: the
  Coach OTLP archive job (hel to NAS).
- `com.quisharoo.coach-otlp-archive.plist.template`: its launchd job. To
  install it before it moves, copy it back beside `ops/install-launchd.sh`.

Nothing here runs under `npm run all`. Run the test from this folder with
`python3 -m unittest -b coach_otlp_archive_test`.
