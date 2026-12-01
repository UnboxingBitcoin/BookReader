# Folio — read and listen to your books

An Apple Books–style reading app that runs in the browser and installs on iPhone, iPad and Android.

**Open it:** https://unboxingbitcoin.github.io/bookreader/

## What it does
- **Library** with collections (Want to Read, Reading, Finished, Books, PDFs, plus your own), grid or list, sorting, multi-select.
- **Home** with Continue Reading, daily reading goal, streak and week view.
- **Reader** for EPUB, PDF, Kindle (MOBI, AZW, AZW3), FB2, comics (CBZ), Word (DOCX), Markdown, HTML and TXT.
  Themes (Original, Quiet, Paper, Bold, Calm, Focus), fonts, size, spacing, margins, justify, columns,
  slide / no-animation / scroll page turns, brightness, contents, bookmarks, coloured highlights,
  underline, notes, in-book search, dictionary look-up.
- **Read aloud** with the Kokoro voice running on your device: sentence highlighting, automatic page turns,
  speed 0.75–2.5×, 13 voices, sleep timer, earphone and lock-screen controls.

Books, highlights and progress stay on the device (browser storage). Nothing is uploaded.

## Install on your phone
- **iPhone / iPad:** open the link in Safari → Share → *Add to Home Screen*. Open it from the home-screen icon
  (this also stops Safari clearing the library after a week of not using the site).
- **Android:** open in Chrome → ⋮ → *Install app*.

The first time you tap the headphones, the voice downloads once (about 90 MB, or 310 MB for the faster GPU voice).

## Develop
```
npm install --ignore-scripts
npm run dev      # local
npm run build    # outputs dist/
```
Rendering uses [foliate-js](https://github.com/johnfactotum/foliate-js) (MIT), PDF via pdf.js,
voice via [kokoro-js](https://github.com/hexgrad/kokoro) (Apache-2.0).
