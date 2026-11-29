# The Bash tool's shell is zsh — `for f in $FILES` loops ONCE, and a break sweep's backups silently fail

<!-- scope: global — the trap surfaces through the Bash tool's shell during a break-on-purpose sweep, not through editing any file -->

The tool's shell is **zsh**, which does not word-split an unquoted parameter.
So the bash idiom

```bash
F="lib/draw.js public/js/game-info.js"
for f in $F; do cp "$f" "$BAK/$f"; done     # ONE iteration, f = the whole string
```

runs its body once with `f` set to both paths joined by a space. Every `cp`
fails, every backup is missing — and in a break sweep
(`.claude/rules/break-the-code-on-purpose.md`) the restore after each break
fails too, so **the breaks accumulate in the working tree**. Measured on #1877:
ten breaks across six files stacked up unrestored. The sweep output still
looked plausible — each break reddened tests — because each later run was
measuring the sum of every earlier break.

## The tells, and the fix

- `cp: … No such file or directory` / `mkdir: …: File exists` lines in the
  sweep's output, and a red list that only ever GROWS from break to break.
  A correct sweep shows a different, usually smaller, set per break.
- Name the files literally in the `for` list (`for f in lib/draw.js public/js/game-info.js`),
  or use `${=F}` / an array. Never rely on splitting a string.
- Make the sweep **refuse to run without a backup**: restore from it before
  each break (`cp "$BAK/$1" "$1"` first) and `cmp` after the restore, printing
  a loud line when either fails. An `ls | grep -c` of the backup dir against
  the number of files is a one-line check before the first break.

If it happens anyway: do not reach for `git checkout` (it discards the whole
uncommitted change). Reverse each break by its own substitution and `grep` every
reversed line back, then re-run the specs before trusting anything.

**Related:** `.claude/rules/break-the-code-on-purpose.md` (habit 3: back up
every file the break touches),
`.claude/rules/test-file-names-collide-silently.md` (the flat-backup collision,
the other way a sweep's backup goes wrong).
