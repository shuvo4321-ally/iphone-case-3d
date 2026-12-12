# 3D Sublimation Case Preview

A browser preview for 3D sublimation phone cases:

- Pick a phone (iPhone 11 to 18 Pro Max, Nothing Phone (4a) Pro) and its colour.
- Upload your print design (SVG, PNG or JPG). It wraps onto a glossy white case with a black inner layer.
- Drag to rotate, scroll to zoom, and save a PNG picture.

## Design size

Make your design at the same size as the print template for that model. For example:

| Model | Design size |
|---|---|
| iPhone 17 Pro Max | 106 × 188 mm |
| iPhone 15 | 98 × 176 mm |

The panel shows the right size for each model, and **Download blank template (SVG)** gives you the outline to design on. The area outside the case-back outline wraps over the side walls, exactly as it does on the printed case.

## Files

| File | What it is |
|---|---|
| `index.html` | The page and its controls |
| `app.js` | The 3D scene (three.js, loaded from a CDN) |
| `models.json` | Per-model data: phone size, corner shape, camera island and lenses, case and print-area size, colours |

Run it locally with any static server, for example `python -m http.server`, then open `http://localhost:8000`.

## Accuracy

- **Sizes:** the seller's print templates.
- **Camera layouts:** Apple's dimensional drawings.
- **Nothing (4a) Pro:** measured from the official product photo (about ±0.5 mm).
- **Models marked "(est.)":** have no seller template yet.
- **Phone colours:** approximate.
