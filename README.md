# SDV Video Studio (website)

A static website that turns a PDF catalogue into 24-second vertical artwork films. Everything runs in the visitor's browser: there is no server, no account and nothing to pay for hosting.

- **PDF:** read in the browser and never uploaded.
- **Gemini:** for each artwork you tick and approve, the browser sends the image and prompt straight to Google with the API key you paste (two paid requests per artwork). The key is held in memory only.
- **Film:** 12 s creation clip, 2 s original artwork, 6 s interior clip, 4 s "SDV Group" title. H.264 and AAC, 30 FPS, 1080 × 1920 or 2160 × 3840.
- **Storage:** catalogues and videos stay in that browser on that computer. Download finished videos.

Use the latest Chrome or Edge on a computer, and keep the tab open while videos are made. If a run is interrupted, run the same artwork again with the same prompt and resolution: finished clips and orders already placed with Google are picked up, not bought again.

## Publish
There is no build step. Serve this folder from any static host; on GitHub use Settings > Pages > Deploy from a branch > `main`, `/ (root)`.

Run it locally with `python -m http.server`, then open http://localhost:8000.

## Third-party code
`vendor/media.js` bundles [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.8 and its AAC encoder (MPL-2.0). `vendor/pdfjs` is [PDF.js](https://github.com/mozilla/pdf.js) 6.5.438 (Apache-2.0). `fonts/BrandSerif.ttf` is Playfair Display (SIL OFL 1.1).
