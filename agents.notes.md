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

~/repos/app/TODO.md:18: [7dd7e7a^]
<note-p0m4>
this was still true, put it back
</note-p0m4>
```

- A note is its address line, `<note-ID>` on the line right after it, the
  note's body, then `</note-ID>`. A blank line separates notes.
- The ID is four random letters and digits, different for every note in the
  file. Only `</note-ID>` with the same ID ends a note. Everything between the
  two tags is the body, exactly as the user wrote it: it can hold blank lines,
  code, and even text that looks like a tag or another note.
- The address is `<file>:<line>:` and an optional `[rev]`. `<file>` is the full
  path and `<line>` counts from 1.
- `[rev]` says which version of the file the line number is in:
  - no rev: the working tree, as it was when the note was written
  - `[7dd7e7a]`: that commit's version, `git show 7dd7e7a:<path>`
  - `[7dd7e7a^]`: a line that commit removed, numbered in its parent,
    `git show 7dd7e7a^:<path>`
  - `[HEAD]`: a line removed by uncommitted changes, numbered in HEAD
- A body can end with `suggested change:` and lines that each start with `-` or
  `+`. That is the user's edit of the noted line: the `-` line is the noted
  line as it was, and the `+` lines, in order, replace it.
- Line numbers go stale as files change. When the file has moved on since the
  note, find the line by its `-` line, the note and its rev, not by the number.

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
