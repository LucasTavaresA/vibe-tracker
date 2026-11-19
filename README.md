# vibe-tracker

A page for reading the git repos in a folder, and for leaving notes on them for
an AI agent.

```fish
python3 serve.py ~/repos --open
```

That serves http://127.0.0.1:8765/ and opens it. The folder argument is
required and is the only way to choose the repos: every subdirectory of it with
a `.git` is a repo, and the folder itself is not one, so pointing it at a single
repo shows nothing. One server shows one folder; for another folder, run a
second server with `--port`. `~/repos` stands for that folder throughout these
files.

Nothing is cached. Every page asks git again, so reloading shows the current
state. An edit to the page (`static/`) shows on a reload, and an edit to
`serve.py` needs a restart.

## Notes

Tap a line number to leave a note on that line. "edit line"
adds a replacement for the line under the note. The notes go into
`~/repos/vibe-tracker/notes.txt`, plain text, one per block:

```
~/repos/app/README.md:3: shorter
  + A small command-line tool.
```

After taking your notes, point your AI agent at this repo's `AGENTS.md`.
