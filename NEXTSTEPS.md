# Next steps

Where each line of work left off. Work items live in GitHub issues; this file points at them.
Maintained by /checkpoint: one thread per branch, pruned when the branch merges.

## At a glance

- master — mission #86 at 6/8 — next: the user proofreads the varnam; then #124 (score the doubts) and #126 (library page width).
- #86's exercise last ran 2026-11-30 at 817d838 with `pnpm run exercise:86 --pdf <notebook> --all`: steps 1 to 4 work on the page, all nine sections in one round each, 7 min 17 s, about $0.97. `--mock` and `--phone` pass on the merge f2140d4. Step 5 waits on proofreading.
- #48 is paused at 11/20; playback waits on panyam/thambura#214, then panyam/thambura#53.
- This run: PR 139 (#116 section suggestions, #117 exercise script) merged; #140 filed (CLI `--crop` edge warnings, waiting).

## Across threads

- The docs site deploys from `.github/workflows/docs.yml` after CI passes on master. Nobody pushes `gh-pages` any more.
- panyam/notation links notations master, not npm, so it picks up a merge when `web/node_modules/notations` is rebuilt (its CLAUDE.md says how).

## master

- **Last touched**: 2026-11-30 (Srirams-MBP:~/projects/notations/docs)
- **Ticket**: #86 (mission): the Valachi Vachi notebook, nine ragas over two pages, transcribed from photos with little hand fixing.
- **Where it stopped**: all nine sections transcribe from the page in one round each, through "Find sections" and "Add every section" (#139). Nothing has been proofread, so hand fixes aren't counted and #124's scoring waits.
- **Next action**: the user proofreads the varnam on the page (the doubts strip) and counts fixes; then exercise step 5 adds it to notation_demos with `pnpm run library --bump`.
- **Open questions**: layout attributes on nodes, such as `\section("x", cycle = ..., breaks = "4 4", beatDuration = 4)` and `\line(cycle = ...)`, with flat commands kept as shorthand. #122's kalai would fold in as one more attribute. Discussed after #121, not filed; the user wants to revisit it. Custom providers for the transcriber (an OpenAI-compatible adapter) were discussed, not filed. The CLI output in the repo root (`NavaRagamalikaVarnam.{sng,grid.json,report.txt}`) is untracked; don't commit it.
