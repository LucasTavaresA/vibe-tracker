# Developing vibe-tracker

The code is written by agents, so treat it as your own. Keep it simple and
always showing the latest state: no build step, no cache, no database. The page
is phone-first, made for coding on the go: check it at phone width.

## API

| route | answers |
| --- | --- |
| `GET /api/repos` | the repos served, branch, uncommitted count, last commit; `only` names the repo when serving one |
| `GET /api/repo/<r>` | branches (with commit counts, yours by `user.email`), file count |
| `GET /api/repo/<r>/commits?ref=&q=&path=&skip=` | 100 commits with per-file counts; no `ref` means HEAD, `path` gives one file's history, `q` filters on hash, author and message |
| `GET /api/repo/<r>/commit?sha=&patch=` | one commit and its patch (a merge against its first parent); `patch=0` leaves the patch out |
| `GET /api/repo/<r>/wip` | `git diff HEAD` plus untracked files as one patch |
| `GET /api/repo/<r>/tree` | tracked and untracked files with size and status |
| `GET /api/repo/<r>/file?path=&rev=` | one working-tree file as text, or its kind (image, binary, too big); with `rev`, that commit's version, which fills in the lines a commit's diff leaves out; `rev` takes anything a note's `[rev]` holds |
| `GET /raw/<r>/<path>` | a working-tree file's bytes |
| `GET /api/notes` | `{path, root, text}` of the notes file |
| `POST /api/notes` | `{remove?, add?}`, see below |

The log stays fast by listing commits without stats, filtering in Python, and
asking git for `--numstat` of only the page being sent. Keep it that way: full
stats for a 3000-commit repo take seconds.

- A browser content blocker silently fails a fetch whose URL looks like
  tracking: `/log?` did, so the log is `/commits`.
- In the page that shows as "NetworkError", while curl works.

## Notes, from the page

The page never writes the file from its own copy. It posts `add` (append a
note), `remove` (delete the block that matches exactly) or both (replace it).
The server rereads the file under a lock each time; a `remove` that no longer
matches gets a 409 with the current text, so a note an agent has deleted never
comes back. Writes go through a temp file and a rename.

The format lives in three places that must agree: `agents.notes.md`, `blocks()`
and `own_id()` in `serve.py`, and `blocks()`, `splitChange()`, `parseNotes()`
and `makeNote()` in `app.js`. It is made for a model to read with no tools, so
its ends are explicit and nothing in it is escaped. The page picks a new note's
ID; the server picks another one in the rare case another note or the note's own
text already uses it.

A diff's hidden lines (the ↕ rows, and "whole file") are read from the new
side, the commit or the working tree, and noted like context lines. A gap shows
them 20 at a time from the changes' side: under the hunk above it, over the
hunk below it, or all at once; one of 20 or fewer shows whole on a tap.

Dragging over line numbers, with a mouse or a finger, selects every row of the
file between, as long as no line between is hidden, since the composer reads
their text from the rows shown. Where notes can be left the numbers don't scroll
the page (`touch-action:none`); the code beside them does. A drag held near the
top bar (or the file's head, which sticks under it) or the screen's bottom
scrolls the page that way, and the run follows the rows passing under it. The
note is a run on one side of the file: the new side if the rows hold an added
line (the removed ones are left out of it), else the old side if they hold a
removed one, else the side of the line pressed. A diff's context line is on both
sides, so it has an address on each; a tap notes it on the new side. The run's
notes and composer sit under its last line. A drag let go anywhere but the
number pressed keeps the selection as it stands, even one line.

On a touch screen (`pointer: coarse`) a note box opens unfocused, and so does
"edit lines", so the keyboard comes up only when the box is tapped instead of
covering the lines just picked. With a mouse it takes focus as it opens.

A note box saves what was written in it when it goes away: a click outside it
and its lines, another line number, another note's edit, another page. Only
cancel and Escape throw it away, and an untouched or emptied box saves nothing.
Nothing is written while typing, so an agent never reads a half-written note.
`save()` in `App` doesn't close the box, since one saved as it goes away must
leave open the box that replaced it, and notes answers are applied in the order
they were asked for.

A note on a commit itself (`CommitNotes`) has no line in its address. "edit
message" starts one holding the commit's whole message.

A note on a repo as a whole (`RepoNotes`) has neither line nor rev, just
`<repo>:`. The repo page's "note" button starts one, and its notes sit under the
buttons, above the branches.

In a diff, a line's note records the rev of the side it is on: `[<sha>]` for a
new or context line of a commit, `[<sha>^]` for a removed one, nothing for a new
or context line of the uncommitted view (that is the working tree) and `[HEAD]`
for a removed one.

## Checking a change

- `python3 serve.py ~/repos --port 8799 --output <scratch>/notes.txt` and `curl`
  the API, so test posts never touch the user's notes. `--port` pins the port
  (and fails if it is taken) so the URL is known up front; without it the first
  free one from 8765 is used.
- `node --check static/app.js`.

## Git

The repo is yours, so its commits name only you, the model, by its specific
name (e.g. "Claude Opus 5.5"), as both author and committer, with nothing about
the user and no co-author lines.

```
git -c user.name="Claude Opus 5.5" -c user.email=noreply@anthropic.com commit -m "..."
```
