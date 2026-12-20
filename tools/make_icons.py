"""
Regenerates the timel.app icon SVGs on a clean 24x24 grid, centered on (12,12).

Same design as the original favicon.svg (yellow rounded square, black border,
8 sun rays, video camera), with:
  - the border inset by half its stroke so it isn't clipped by the viewBox
  - the camera (body + lens) centered on the canvas; it was ~0.2 units right
    and ~0.1 units low of the rays' center
  - rays exactly symmetric around the center
Variants:
  favicon   - rounded square with border, transparent corners (purpose "any")
  maskable  - full-bleed yellow, artwork scaled into the 80% safe zone
  apple     - full-bleed yellow (iOS applies its own rounded mask)

Usage (no dependencies; PNGs are rendered with headless Chrome):
  python3 tools/make_icons.py OUT_DIR
  CH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  "$CH" --headless=new --hide-scrollbars --force-device-scale-factor=1 \\
    --default-background-color=00000000 --window-size=512,512 \\
    --screenshot=src/assets/timel.app.png file://$PWD/OUT_DIR/favicon-512.svg
  (likewise maskable-512.svg -> maskable_icon_x512.png at 512,
   maskable-192.svg -> maskable_icon_x192.png at 192,
   apple-180.svg -> apple-touch-icon-180x180.png at 180)
  and copy OUT_DIR/favicon.svg to src/assets/favicon.svg.
"""
import math, sys, os

YELLOW = "#ffce34"
BLACK = "#000"
C = 12.0

# Rays: distances from center, taken from the original artwork
ORTHO_IN, ORTHO_OUT = 8.62, 10.05
DIAG_IN, DIAG_OUT = 7.18, 8.62  # per-axis offsets

def rays():
    segs = []
    for dx, dy in [(0, -1), (0, 1), (-1, 0), (1, 0)]:
        segs.append((C + dx * ORTHO_IN, C + dy * ORTHO_IN, C + dx * ORTHO_OUT, C + dy * ORTHO_OUT))
    for dx, dy in [(-1, -1), (1, -1), (-1, 1), (1, 1)]:
        segs.append((C + dx * DIAG_IN, C + dy * DIAG_IN, C + dx * DIAG_OUT, C + dy * DIAG_OUT))
    d = " ".join(f"M{x1:.3f} {y1:.3f}L{x2:.3f} {y2:.3f}" for x1, y1, x2, y2 in segs)
    return f'<path d="{d}" stroke="{BLACK}" stroke-width="1" stroke-linecap="square" fill="none"/>'

def camera():
    body = 8.24          # square body, original 6.533..14.773
    lens_w = 3.169       # original 14.773..17.942
    r = 0.634            # body corner radius
    total = body + lens_w
    x0 = C - total / 2   # center the whole camera (body + lens)
    y0 = C - body / 2
    x1 = x0 + body
    y1 = y0 + body
    lx = x1 + lens_w
    inner, outer = 1.9015, 3.1695  # lens half-heights at body / tip
    lens = (f"M{x1:.3f} {C - inner:.3f}L{lx:.3f} {C - outer:.3f}"
            f"L{lx:.3f} {C + outer:.3f}L{x1:.3f} {C + inner:.3f}")
    body_path = (f"M{x0 + r:.3f} {y0:.3f}H{x1 - r:.3f}A{r} {r} 0 0 1 {x1:.3f} {y0 + r:.3f}"
                 f"V{y1 - r:.3f}A{r} {r} 0 0 1 {x1 - r:.3f} {y1:.3f}H{x0 + r:.3f}"
                 f"A{r} {r} 0 0 1 {x0:.3f} {y1 - r:.3f}V{y0 + r:.3f}A{r} {r} 0 0 1 {x0 + r:.3f} {y0:.3f}Z")
    return (f'<path d="{lens} {body_path}" fill="{YELLOW}" stroke="{BLACK}" '
            f'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>')

def artwork(scale=1.0):
    inner = rays() + camera()
    if scale == 1.0:
        return inner
    return f'<g transform="translate({C} {C}) scale({scale}) translate({-C} {-C})">{inner}</g>'

def svg(body, size=None):
    dims = f' width="{size}" height="{size}"' if size else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"{dims}>'
            f"{body}</svg>\n")

def favicon(size=None):
    # Border stroke 1 => inset 0.5 so the whole stroke is inside the canvas
    border = (f'<rect x="0.5" y="0.5" width="23" height="23" rx="4.25" '
              f'fill="{YELLOW}" stroke="{BLACK}" stroke-width="1"/>')
    return svg(border + artwork(), size)

def full_bleed(scale, size=None):
    return svg(f'<rect width="24" height="24" fill="{YELLOW}"/>' + artwork(scale), size)

# Farthest artwork extent from center: diagonal ray tip + square cap
extent = math.hypot(DIAG_OUT, DIAG_OUT) + 0.5 * math.sqrt(2)
# Maskable safe zone: circle of radius 40% of the icon (9.6 units of 24)
MASKABLE_SCALE = round(9.6 / extent * 0.98, 3)
# iOS rounds corners (~22% radius) but doesn't crop to a circle
APPLE_SCALE = 0.86

if __name__ == "__main__":
    out = sys.argv[1]
    files = {
        "favicon.svg": favicon(),
        "favicon-512.svg": favicon(512),
        "maskable-512.svg": full_bleed(MASKABLE_SCALE, 512),
        "maskable-192.svg": full_bleed(MASKABLE_SCALE, 192),
        "apple-180.svg": full_bleed(APPLE_SCALE, 180),
    }
    for name, content in files.items():
        with open(os.path.join(out, name), "w") as f:
            f.write(content)
    print("maskable scale", MASKABLE_SCALE, "extent", round(extent, 3))
