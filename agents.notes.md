# Notes

The notes file (`notes.txt` in this repo, unless the user names another) holds
notes the user left on lines of code from the vibe-tracker page. Each note asks
for something to be done about, or answered about, the line it points at.

## Format

```
~/repos/app/src/parser.py:120: this runs twice
  the second call is in save()

~/repos/app/README.md:3: shorter
  + A small command-line tool.

~/repos/app/pyproject.toml:41: [7dd7e7a] why this version?

~/repos/app/TODO.md:18: [7dd7e7a^] this was still true, put it back
```

- A note starts on a line with no indent: `<file>:<line>:`, an optional
  `[rev]`, then the text. The indented lines after it belong to it. A blank line
  separates notes.
- `<file>` is the full path and `<line>` counts from 1.
- `[rev]` says which version of the file the line number is in:
  - no rev: the working tree, as it was when the note was written
  - `[7dd7e7a]`: that commit's version, `git show 7dd7e7a:<path>`
  - `[7dd7e7a^]`: a line that commit removed, numbered in its parent,
    `git show 7dd7e7a^:<path>`
  - `[HEAD]`: a line removed by uncommitted changes, numbered in HEAD
- Lines that start with `+ ` (after the indent) are a replacement the user wrote
  for the noted line. Together, in order, they replace that one line.
- Line numbers go stale as files change. When the file has moved on since the
  note, find the line by what the note and its rev show, not by the number.

## Workflow

1. Take the notes on files in the repo you are working in. Leave other repos'
   notes alone unless asked.
2. Do what each note asks, as you would any request from the user, including
   asking when a note is unclear.
3. Once a note is dealt with, delete its block: the header line, its indented
   lines and one blank separator. A note you did not or could not act on stays,
   and you tell the user why.
4. Change nothing else in the file. Remove a block with an exact-text edit of
   that block, never by rewriting the file from a copy you read earlier: the
   page can add a note at any moment.
