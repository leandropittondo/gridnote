# Gridnote

Spreadsheets as light as notes: a list on the left, a sheet on the right, saved as you type. Working name.

This was a one-shot prompt project to test Opus 5.6. The prompt:

> build me the "Apple Notes" of spreadsheets. Full formula support, plus the basic features that cover 99% of what I do.

- One sheet per item in the list, with search, pins and 30 days of Recently Deleted
- Excel-style formulas, including spilling arrays, `LET`, `LAMBDA` and `XLOOKUP`
- Sheets refer to each other by title: `='Monthly budget'!B7`
- Import and export of `.xlsx` and `.csv`

Each sheet is a JSON file in `~/Library/Application Support/run.gridnote.desktop/sheets`. Nothing leaves the Mac.

## Develop

```
pnpm install
pnpm dev            # in a browser at localhost:1430, saving to localStorage
pnpm test
pnpm tauri build    # the Mac app, in src-tauri/target/release/bundle/macos
```

- `src/engine`: parser, evaluator, functions and number formats. No DOM.
- `src/store.ts`: sheets, undo and saving. `src/ops.ts`: sort, fill, insert, move.
- `src/grid.ts`: the grid and cell editor. `src/main.ts`: everything around it.
- `src/io.ts`: CSV and Excel files. `src-tauri`: the Mac shell.

Distributions, engineering and bond functions come from formulajs (MIT); the rest are in `functions.ts`.

## License

[MIT](LICENSE)
