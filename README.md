# ClipForge Web

A browser-based video clipper built with React, Vite and FFmpeg.wasm. Designed for mobile Chrome.

## Features in this first version
- Import a local video file
- Preview video in the browser
- Set clip start and end points
- Export the selected range as MP4 using FFmpeg.wasm
- Video processing stays in the browser; the source video is not uploaded to an application server

## Deploy to GitHub Pages
1. Open **Settings → Pages** in this repository.
2. Under **Build and deployment**, choose **GitHub Actions** as the source.
3. Push to the `main` branch or run the workflow manually from **Actions**.
4. The site will be published at `https://dnyw.github.io/clipforge-web/`.

## Run locally
```bash
npm install
npm run dev
```

## Notes
- The first export downloads FFmpeg WebAssembly assets from unpkg; an internet connection is required for the first load.
- Exporting large videos can use substantial device memory. Start with short clips.
- This version is a local clip editor. Gemini AI analysis, automatic subtitles, portrait reframing and supported YouTube URL workflows are planned next.
- Only process videos you own or are authorized to edit. The app does not bypass YouTube access controls or download restrictions.