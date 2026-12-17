# vibe-tracker

A page for reading the git repos in a folder, and for leaving notes on them for
an AI agent.

<p>
<img src="screenshots/desktop.png" width="73%" alt="a commit's diff on a desktop, with lines selected, a note box open under them and a note suggesting a change">
<img src="screenshots/mobile.png" width="25%" alt="the same diff on a phone">
</p>

```fish
python3 serve.py ~/repos --open
python3 serve.py ~/repos --open --port 8800   # on a port of your choosing
python3 serve.py ~/repos --open --output ~/notes.txt   # notes in a file of your choosing
```

That serves http://127.0.0.1:8765/ and opens it. Give it a folder to show the
repos directly inside it, or a repo to show just that one.

Nothing is cached. Every page asks git again, so reloading shows the current
state. An edit to the page (`static/`) shows on a reload, and an edit to
`serve.py` needs a restart.

## Notes

Tap a line number to leave a note on that line, or drag over line numbers (with
a mouse or a finger) to note several. The box holds the note exactly as it is
written to the file, and "edit line" adds a suggested change for the lines to
it. A click anywhere else drops the box while nothing is typed in it. On a
commit, "edit message" starts a note holding its whole message, for you to
rewrite. The
notes go into `notes.txt` beside `serve.py`, as plain text:

```
~/repos/app/README.md:3:
<note-x7q2>
shorter

suggested change:
-A small tool that reads files, parses them and writes out what it found.
+A small command-line tool.
</note-x7q2>
```

After taking your notes, point your AI agent at this repo's `AGENTS.md` and the
notes file.
