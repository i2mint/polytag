# polytag playground

Private workspace app (not published as a package). `pnpm --filter polytag-playground dev` serves it; `pnpm build` at the repo root builds it to `apps/playground/dist/`, a static site that works from any path. The playground is [i2mint/polytag#5](https://github.com/i2mint/polytag/issues/5).

The flow, top to bottom: paste text or upload a file (or pick a sample), see the detected format and grammar with their evidence and the numbers of the reading, change either; pick a backend from the browser catalog (an in-memory choice says the data is lost when the tab closes); pick a view from the computed menu (the ones the data cannot support say why); try the live view; export in any format and grammar with what it loses shown before anything is copied or downloaded; copy the code that reproduces the configuration.

Everything in it is polytag's own (`readText`, `polytag()`, the backend catalog, `availableViews`, `exportChoices`, `writeText`, `app.toCode()`); `src/playground.ts` is only composition and DOM, and `tests/playground.test.ts` runs the whole app in jsdom. Sample data is in `src/samples.ts` (fixtures); user data stays in the browser.

Importing into a backend that already holds data shows the plan (create, update, leave, differ) first and writes only on request. "Share this setup" gives a link whose fragment carries the choices (sample, format, grammar, backend, view, export shape), never pasted data or a credential.

A zip or a folder can be uploaded: its data files are listed (a zip is read defensively: only data files are inflated, unsafe paths skipped, entry count and sizes capped) and one is read as the data. "What the backend did" lists the reads, writes and requests made for a stored backend (the storage key or the request's host, never content, a path, a query or a header). Not yet (tracked on #5): reading a whole folder (one file per item) as one collection.
