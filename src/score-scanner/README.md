# Score scanner (OCR)

The score scanner extracts the match score from an EA FC screenshot so results can be auto-confirmed when the uploaded image matches the submitted score.

## Screenshot format (any resolution supported)

**All images are scaled to 1920×1080** before OCR. Phone photos, 720p, 4K, or portrait shots all work: the system resizes to a fixed frame (centre crop), then tries several score regions. Aspect ratio and resolution do not need to match 1080p.

## How the scanner works

1. **Scan and find (first):** The full image is cleaned (greyscale, high contrast, sharpen) and sent to OCR with no character whitelist. A regex looks for a score pattern like `1 - 4` or `1/4` or `1 4` in the raw text. This works well for TV photos and variable layouts without fixed coordinates.
2. **Fixed regions (fallback):** If no score is found, the scanner tries several known regions with cropped, thresholded OCR.

3. **Scan-and-find (first):** A **top-left** crop (520×140) and a **full-width** top strip (1920×260) run before the older centered strip, so broadcast-style scores in the **top-left** are not missed (the previous top strip started at x=380 and skipped the left third of the frame).

## Multiple full-time layouts (fixed regions)

Different EA FC / broadcast layouts place the score in different areas. The **fallback** tries **candidate regions** in order (1080p coordinates after scaling); the first region that yields a valid score is used:

| Layout        | Position      | Region (left, top, width×height) | Notes                    |
|---------------|---------------|----------------------------------|--------------------------|
| Top-left      | Broadcast HUD | 12, 16, 360×96                   | Most common in-stream / TV |
| Top-center    | Top bar       | 800, 115, 320×90                 | Full-time style; avoids center "90:00" |
| Bottom-middle | Goal / replay | 480, 640, 960×280                | Celebration overlay (above full-time strip) |
| Bottom-center | Bottom bar    | 700, 880, 520×200                | FULL-TIME bar; lower threshold |
| Top-right     | Corner HUD    | 900, 50, 120×60                  | Alternate in-game widget |

Your screenshot only needs to show the score in **one** of these areas; the score digits (e.g. `1 - 4` or `1/4`) can use a **hyphen or slash** as separator—both are accepted.

## What to capture

1. **EA FC:** Match screen (half-time, full-time, or Match Facts) with the final score visible in a score bar—either **top-center**, **bottom-center**, or **top-right** of the frame.
2. **Framing:** After scaling to 1920×1080 (centre crop), ensure the score bar falls within one of the regions above. Landscape shots work best; portrait can work if the score remains in the centre band.

## Example / reference image

From the backend folder you can generate a reference image showing **all three** score regions:

```bash
npx ts-node scripts/generate-ocr-score-reference.ts
```

This writes `ocr-score-reference.png` (1920×1080) with three overlaid boxes (OCR tries them in this order):

| Color  | Region        | Use case                    |
|--------|----------------|-----------------------------|
| Green  | Top-center     | Full-time bar with "90:00"  |
| Blue   | Bottom-center  | Full-time bar "FULL-TIME"   |
| Orange | Top-right      | In-game HUD score           |

Place your EA FC score inside one of these boxes at 1920×1080 (after scaling) for the scanner to read it.

## Tips for reliable OCR

- **Contrast:** The pipeline converts each region to grayscale and then black/white. Light digits on a dark background (or the reverse) work best.
- **Separators:** Both `-` and `/` between the two numbers are accepted (e.g. `3 - 1`, `3-1`, `3/1`).
- **Clean digits:** Avoid heavy motion blur or overlapping UI so the score area contains only the two numbers and a separator.
