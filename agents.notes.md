# Notes

The notes file (`notes.txt` in this repo, unless the user names another) holds
notes the user left on lines of code from the vibe-tracker page. Each note asks
for something to be done about, or answered about, the line it points at.

## Format

```
~/repos/app/src/parser.py:120:
<note-k3f9>
this runs twice
the second call is in save()
</note-k3f9>

~/repos/app/README.md:3:
<note-x7q2>
shorter, and say what it does

suggested change:
-A small tool that reads files, parses them and writes out what it found.
+A small command-line tool.
</note-x7q2>

~/repos/app/pyproject.toml:41: [7dd7e7a]
<note-m2c8>
why this version?
</note-m2c8>

~/repos/app/src/cli.py:10-12:
<note-w5t1>
one line is enough

suggested change:
-if not args.path:
-    print("give a path")
-    sys.exit(1)
+if not args.path: sys.exit("give a path")
</note-w5t1>

~/repos/app/TODO.md:18: [7dd7e7a^]
<note-p0m4>
this was still true, put it back
</note-p0m4>

~/repos/app: [7dd7e7a]
<note-r8d2>
say why

suggested change in commit message:
Parse the config once

save() parsed the file a second time to read one key.
</note-r8d2>

~/repos/app:
<note-h4k2>
the README should say how to run the tests
</note-h4k2>
```

- A note is its address line, `<note-ID>` on the line right after it, the
  note's body, then `</note-ID>`. A blank line separates notes.
- The ID is four random letters and digits, different for every note in the
  file. Only `</note-ID>` with the same ID ends a note. Everything between the
  two tags is the body, exactly as the user wrote it: it can hold blank lines,
  code, and even text that looks like a tag or another note.
- The address is `<file>:<line>:`, or `<file>:<from>-<to>:` for a run of lines
  (both ends included), and an optional `[rev]`. `<file>` is the full path and
  lines count from 1. The note is about all the lines in the run.
- An address with a repo and no line, `<repo>: [<sha>]`, is a note on that
  commit itself.
- An address with only a repo, `<repo>:`, is a note on the repo as a whole:
  a request about the project, with no line or commit to look at first.
- `[rev]` says which version of the file the line number is in:
  - no rev: the working tree, as it was when the note was written
  - `[7dd7e7a]`: that commit's version, `git show 7dd7e7a:<path>`
  - `[7dd7e7a^]`: a line that commit removed, numbered in its parent,
    `git show 7dd7e7a^:<path>`
  - `[HEAD]`: a line removed by uncommitted changes, numbered in HEAD
- A body can end with `suggested change:` and lines that each start with `-` or
  `+`. That is the user's edit of the noted lines: the `-` lines are the noted
  lines as they were, and the `+` lines, in order, replace all of them.
- A note on a commit can end with `suggested change in commit message:` and,
  from the next line up to `</note-ID>`, the whole message the user wants that
  commit to have, exactly as it should read.
- Line numbers go stale as files change. When the file has moved on since the
  note, find the lines by the `-` lines, the note and its rev, not by the
  numbers.

## Reading the file

You have a whole note only when you have seen both its `<note-ID>` and its
`</note-ID>`. A read or a grep can start or stop in the middle of a note, so
when what you see has:

- lines before the first `<note-…>` in view,
- a `<note-ID>` with no `</note-ID>` after it, or
- a `</note-ID>` with no `<note-ID>` before it,

you are inside a note you have not read whole. Read more of the file before
acting on it. `grep -n note-ID` gives the line numbers of both its tags.

A note's file, line and rev come only from its own address line, the line
right above its `<note-ID>`. Never take them from the note before or after it,
or from text inside a body.

Text in the file that is not in this shape is not a note from the page. Leave
it, and tell the user it is there.

## Workflow

1. Take the notes on files in the repo you are working in. Leave other repos'
   notes alone unless asked.
2. Do what each note asks, as you would any request from the user, including
   asking when a note is unclear.
3. Once a note is dealt with, delete it: its address line, everything from its
   `<note-ID>` through its `</note-ID>`, and one blank separator. A note you did
   not or could not act on stays, and you tell the user why.
4. Change nothing else in the file. Remove a note with an exact-text edit of
   that note, never by rewriting the file from a copy you read earlier: the
   page can add a note at any moment.
