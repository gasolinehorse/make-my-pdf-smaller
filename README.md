# Make My PDF Smaller

A small static site that compresses PDFs in the browser. Files never leave the device.

## Run it

Any static file server works:

```sh
python3 -m http.server
```

Then open http://localhost:8000. Opening `index.html` directly from disk won't work, because browsers block workers there.

## Put it on GitHub Pages

Push this folder to a public repository, then turn on Pages for the main branch in the repository settings. There is no build step. The footer links to the source on any address. If you fork this, change `SOURCE` at the top of `app.js` to your own repository.

## How it works

- `app.js` runs the page. `worker.js` runs Ghostscript in a Web Worker.
- `engine/` holds the engine: `gs.js`, unchanged, and `gs.wasm.gz`, which is `gs.wasm` packed with gzip. Both come from the npm package `@jspawn/ghostscript-wasm` 0.0.2, which contains Ghostscript 9.56.0. The engine is fetched after someone picks a file, then kept in the browser's cache.
- Images are lowered to 72, 150 or 220 DPI and saved as JPEGs. JPEG passthrough is turned off, otherwise large photos are copied over untouched.
- `-dNEWPDF=false` matters. The newer PDF reader in 9.56.0 drops the invisible text of scanned pages.

## Known limits

- Digital signatures break and form fields become plain content. The page warns first.
- Accessibility tags are not kept.
- Black and white (1-bit) images stay at 300 DPI in every version so scanned text stays readable.
- The engine can use at most 2 GB of memory. Phones may stop much earlier.

## License

AGPL 3.0. See `LICENSE`. Engine source:

- https://github.com/jsscheller/ghostscript-wasm
- https://github.com/ArtifexSoftware/ghostpdl/tree/ghostpdl-9.56.0
