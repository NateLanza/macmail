# Version 1: trivial fixes

One line for each change the lead wrote and merged without another reviewer: date, commit, files and size, what it fixed, and why it is trivial.

- 2026-12-24, ec88726, `src/engine/sync/downloader.ts`, 2 lines: a place whose body the server could not give is remembered with its message and not by its number alone. Trivial: one key used in one set, only ever compared with itself.
