# Custom font files

Drop three `.woff2` files here. Filenames must match exactly — `src/fonts.css`
references them by name:

| File              | Used for                             |
| ----------------- | ------------------------------------ |
| `Nofex.woff2`     | Headings (h1–h6)                     |
| `Purgatory.woff2` | The "Shortly" wordmark in the header |
| `IDGrotesk.woff2` | The descriptive line under a heading |

Then uncomment the three `@font-face` rules in `src/fonts.css` — they are
disabled until the files exist, because active rules pointing at missing files
make every page request three fonts that 404. Until then the app uses Raleway
and Open Sans.

Have `.ttf` / `.otf` instead? Convert and subset to Latin first:

```bash
pip install fonttools brotli
pyftsubset Nofex.ttf --flavor=woff2 --output-file=Nofex.woff2 \
  --unicodes=U+0000-00FF,U+2000-206F
```

Subsetting typically cuts a display face by 60–80%, since most of the file is
glyphs for scripts this app never renders.
