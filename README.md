# Cursor Studio Web

Client-side web app that converts PNG, JPG, WebP, SVG, animated GIF, and Windows `.cur`/`.ani` cursor packs into multi-size Linux XCursor and Hyprcursor themes. Runs entirely in browser memory — zero uploads, zero backend, $0/mo hosting.

## Features

- **2 Images mode:** Drop a Normal pointer (`left_ptr`) and Hover/Link pointer (`hand2`), place both hotspots, and export a ready-to-install Linux theme.
- **Full Pack mode:** Assign up to 21 X11/Freedesktop cursor roles (13 essential + 8 extra). Missing slots inherit cleanly from your fallback theme.
- **Windows / Import mode:** Drop `.zip` archives, `Install.inf` (UTF-8, UTF-16LE/BE, CP1252), `.cur`, `.ani`, loose images, or portable `cursor-pack.json` packs. Archives with 1–2 cursors auto-switch to 2 Images mode.
- **Image adjustments:** Edge-flood or color-key background removal with feathering, unified-bbox alpha trim, padding, rotation/flip with synced hotspot tracking, drop shadow, and light/dark readability halo.
- **Live hover pad:** Tests your processed Normal, Hover, Text, and Move cursors directly via CSS `cursor: url(...)`.
- **Exports:**
  - `.tar.gz` — Linux theme with binary XCursor files, POSIX USTAR symlinks, `index.theme`, `cursor.theme`, and optional Hyprcursor `manifest.hl` + `hyprcursors/*.hlc` (vector SVG preserved when unedited).
  - `Linux .zip + install.sh` — Fallback zip with a shell script that creates all symlinks.
  - `Portable pack .zip` — `cursor-pack.json` + `assets/` + `README.md`, schema-compatible with Quickshell `ii-p3drovfx` (`Import pack` in PR #258 and the GitHub-backed Cursor Store in PR #259).
  - Single `.cur` — Windows PNG-in-CUR binary with hotspot.
  - Copyable install command and CSS cursor snippet.

## Local Development

```bash
pnpm install
pnpm dev
```

Run tests and production build:

```bash
pnpm test
pnpm build
```

## Free Hosting

### Cloudflare Pages (recommended)
1. Push this directory to a GitHub repository.
2. Open Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
3. Set build command to `pnpm build` and output directory to `dist`.
4. Deploy. Static headers are preconfigured in `public/_headers`.

### GitHub Pages
A workflow is already included at `.github/workflows/deploy.yml`, and `vite.config.ts` uses `base: './'` so subpath hosting works out of the box. Enable **Settings → Pages → Build and deployment → GitHub Actions** in your repository.

## Project Structure

- `src/data/cursorAliases.json` — Canonical X11/Hyprcursor roles, legacy MD5 hashes, `Install.inf` slot map, and filename heuristics.
- `src/engine/curAniParser.ts` — Pure-TS `.cur`/`.ico`/`.ani` decoder + `.cur` encoders.
- `src/engine/infParser.ts` — `Install.inf` parser (UTF-8/UTF-16/CP1252, `AddReg` Schemes, sparse `[Scheme.Cur]`, `[Strings]`).
- `src/engine/imageProcessor.ts` — Browser decoding (Canvas + `gifuct-js`), background removal, FX, and sample vector cursors.
- `src/engine/xcursorWriter.ts` — Pure-TS XCursor binary encoder (premultiplied BGRA).
- `src/engine/hyprcursorWriter.ts` — Hyprcursor `manifest.hl`, `meta.hl`, and `.hlc` ZIP builder.
- `src/engine/tarGzWriter.ts` — POSIX USTAR tar builder preserving real symlinks + `CompressionStream('gzip')`.
- `src/engine/packExporter.ts` — Linux archive, portable `cursor-pack.json` zip, and CSS exporters/importers.
