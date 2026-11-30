# Next steps

Where each line of work left off. Work items live in GitHub issues; this file points at them.
Maintained by /checkpoint: one thread per branch, pruned when the branch merges.

## At a glance

- master — mission #86 at 3/8 — next: the user proofreads the varnam; next ready ticket #116 (region picker row suggestions), then #117, #124, #126.
- #119 (phone transcriber) is in PR #136 from another session; the issue lacks the `in-progress` label, so `queue.sh` still lists it as ready.
- #86's exercise last ran 2026-11-30 at 56756a5 (after PR 132, #118): steps 1 and 4 work at 1280x800 and 390x844. Step 2 not re-run. 1 PR merged since (#135, editor selection sync).
- #48 is paused at 11/20; playback waits on panyam/thambura#214, then panyam/thambura#53.
- This run: PRs 128, 130, 132 and 135 merged on master; no threads to prune.

## Across threads

- The docs site deploys from `.github/workflows/docs.yml` after CI passes on master. Nobody pushes `gh-pages` any more.
- panyam/notation links notations master, not npm, so it picks up a merge when `web/node_modules/notations` is rebuilt (its CLAUDE.md says how).

## master

- **Last touched**: 2026-11-30 (Srirams-MBP:~/projects/notations/master)
- **Ticket**: #86 (mission): the Valachi Vachi notebook, nine ragas over two pages, transcribed from photos with little hand fixing.
- **Where it stopped**: all nine sections transcribe in one round each (CLI, about $0.96). Doubts flag about 9% of swara slots. Output is library-ready. Nothing has been proofread, so hand fixes aren't counted and #124's scoring waits.
- **Next action**: the user proofreads the varnam on the page (the doubts strip) and counts fixes; then exercise step 5 adds it to notation_demos with `pnpm run library --bump`.
- **Open questions**: layout attributes on nodes, such as `\section("x", cycle = ..., breaks = "4 4", beatDuration = 4)` and `\line(cycle = ...)`, with flat commands kept as shorthand. #122's kalai would fold in as one more attribute. Discussed after #121, not filed; the user wants to revisit it. Custom providers for the transcriber (an OpenAI-compatible adapter) were discussed, not filed. The CLI output in the repo root (`NavaRagamalikaVarnam.{sng,grid.json,report.txt}`) is untracked; don't commit it.
