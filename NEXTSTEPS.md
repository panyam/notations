# Next steps

Where each line of work left off. Work items live in GitHub issues; this file points at them.
Maintained by /checkpoint: one thread per branch, pruned when the branch merges.

## At a glance

- master — mission #86 at 4/8 — next: the user proofreads the varnam; next ready ticket #116 (region picker row suggestions), then #117, #124, #126.
- #86's exercise last ran 2026-11-30 at 9b3dbcb: steps 1, 2 (real API, Kedaram, $0.18, 78 s, 10 doubts) and 4 work on desktop, and `pnpm run exercise:86 --phone --pdf` passes. Steps 3 and 5 not run. No PR merged since.
- #48 is paused at 11/20; playback waits on panyam/thambura#214, then panyam/thambura#53.
- This run: PRs 132, 135, 136 and 138 merged on master; deleted the merged remote branches; re-ran #86's exercise; reconciled a concurrent checkpoint (330d647), keeping the newer exercise run.

## Across threads

- The docs site deploys from `.github/workflows/docs.yml` after CI passes on master. Nobody pushes `gh-pages` any more.
- panyam/notation links notations master, not npm, so it picks up a merge when `web/node_modules/notations` is rebuilt (its CLAUDE.md says how).

## master

- **Last touched**: 2026-11-30 (Srirams-MBP:~/projects/notations/docs)
- **Ticket**: #86 (mission): the Valachi Vachi notebook, nine ragas over two pages, transcribed from photos with little hand fixing.
- **Where it stopped**: all nine sections transcribe in one round each (CLI, about $0.96). Doubts flag about 9% of swara slots. Output is library-ready. Nothing has been proofread, so hand fixes aren't counted and #124's scoring waits.
- **Next action**: the user proofreads the varnam on the page (the doubts strip) and counts fixes; then exercise step 5 adds it to notation_demos with `pnpm run library --bump`.
- **Open questions**: layout attributes on nodes, such as `\section("x", cycle = ..., breaks = "4 4", beatDuration = 4)` and `\line(cycle = ...)`, with flat commands kept as shorthand. #122's kalai would fold in as one more attribute. Discussed after #121, not filed; the user wants to revisit it. Custom providers for the transcriber (an OpenAI-compatible adapter) were discussed, not filed. The CLI output in the repo root (`NavaRagamalikaVarnam.{sng,grid.json,report.txt}`) is untracked; don't commit it.
