# Next steps

Where each line of work left off. Work items live in GitHub issues; this file points at them.
Maintained by /checkpoint: one thread per branch, pruned when the branch merges.

## At a glance

- master — mission #86 at 2/8 — next ready: #118 (phone dock layout), then #116, #117, #124, #126.
- #86's exercise last ran 2026-11-29 after PR 123: Kedaram on the page works with the doubts strip. Steps 3 to 5 (all sections on the page, the library) not run since; PR 125 (#115, library-ready header) merged after it.
- #48 is paused at 11/20; playback waits on panyam/thambura#214, then panyam/thambura#53.
- This run: PRs 120 and 123 (#114 doubts) and 125 (#115 header) merged; #124 and #126 filed on #86.

## Across threads

- The docs site deploys from `.github/workflows/docs.yml` after CI passes on master. Nobody pushes `gh-pages` any more.
- panyam/notation links notations master, not npm, so it picks up a merge when `web/node_modules/notations` is rebuilt (its CLAUDE.md says how).

## master

- **Last touched**: 2026-11-29 (Srirams-MBP:~/projects/notations/master)
- **Ticket**: #86 (mission): the Valachi Vachi notebook, nine ragas over two pages, transcribed from photos with little hand fixing.
- **Where it stopped**: all nine sections transcribe in one round each (CLI, about $0.96). Doubts flag about 9% of swara slots. Output is library-ready. Nothing has been proofread, so hand fixes aren't counted and #124's scoring waits.
- **Next action**: the user proofreads the varnam on the page (the doubts strip) and counts fixes; then exercise step 5 adds it to notation_demos with `pnpm run library --bump`.
- **Open questions**: custom providers for the transcriber (an OpenAI-compatible adapter rather than chakra via wasm, since chakra's providers take no images) was discussed, not filed. The CLI output in the repo root (`NavaRagamalikaVarnam.{sng,grid.json,report.txt}`) is untracked; don't commit it.
