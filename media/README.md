# Media

Drop files here with these names. Until a file exists, the page shows a
labeled placeholder box in its place, so you can see what's still missing.

| File | Where it appears | Suggested spec |
|---|---|---|
| `overview.svg` | How it works | SVG from the Illustrator figure (`pdftocairo -svg`) |
| `bleed-<pair>.clip` | Returning bleed to the right cell, one per tab | from `web_clips.ipynb` |
| `split-<celltype>.clip` | Splitting merged cells, above each still | from `web_clips.ipynb` |
| `denovo-zstack-<celltype>.clip` | Recovering missed cells, de novo clips | from `web_clips.ipynb` |
| `method-training.clip` | How it works, training-data walkthrough (plays on click) | from `web_clips.ipynb` |
| `fields-<pair>-territories.clip` | The flow depends on the gene, left clip | from `web_clips.ipynb` |
| `fields-<pair>-relabel.clip` | The flow depends on the gene, right clip | from `web_clips.ipynb` |
| `bench-cm-ratio.svg` | Benchmarks, contamination tab (Fig 2c) | SVG from the plotting PDF |
| `bench-de-concordance.svg` | Benchmarks, DE concordance tab (Fig 2g) | SVG from the plotting PDF |
| `bench-marker-specificity.svg` | Benchmarks, marker specificity tab (Fig 2h) | SVG from the plotting PDF |
| `split-endothelial-plasma.webp` | Merged cells, first tab | WebP, ~2000 px wide |
| `split-plasma-macrophage.webp` | Merged cells, second tab | WebP, ~2000 px wide |
| `split-endothelial-fibroblast.webp` | Merged cells, third tab | WebP, ~2000 px wide |
| `denovo-ablation.webp` | Missed cells, nucleus removal (Fig 4a) | WebP, ~3000 px wide |
| `denovo-zstack.webp` | Missed cells, z-stack (Fig 4g) | WebP, ~1200 px wide |
| `denovo-vessel.webp` | Missed cells, vessel wall (Fig 4j) | WebP, ~1100 px wide |
| `social-card.png` | Link previews (Slack, X) | 1200×630 |

Clips are data, not video. `web_clips.ipynb` (next to the movie notebooks) exports each one from
the same caches the movies were rendered from, and `assets/js/clip-player.js` draws it on a canvas,
so there are no posters and the clips stay sharp at any size. After re-exporting, copy
`web_clips/*.clip` here and `web_clips/clip-player.js` to `assets/js/`. The `compare_*.html` pages
the notebook writes show each clip next to its old video.
Figures: vector charts convert with `pdftocairo -svg`; figures with microscopy
images are rendered at 300 dpi (`pdftocairo -png -r 300`), trimmed, and saved as
WebP, since SVGs with thousands of points or embedded images get very large.
Keep every file under 100 MB (GitHub's hard limit) and the whole site under
~1 GB. WebP instead of PNG is fine; update the `src` in `index.html` to match.
