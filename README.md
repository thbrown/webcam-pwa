# Web Timelapse

Browser based timelapse and stop motion video recorder application.

Live at: https://camera.endlesswips.com/

### Develop

`npm run serve` (to /dev)

### Build

`npm run build` (to /docs)
`npm run build-dev` (to /docs)

### Video encoding

Videos are encoded on-device with WebCodecs (`VideoEncoder`) in a web worker and
muxed with [mediabunny](https://github.com/Vanilagy/mediabunny) — MP4/H.264 where
supported, falling back to WebM (VP9/VP8). No wasm or CDN downloads are involved,
so encoding works offline. Frames are captured as JPEG (Safari can't encode WebP).
