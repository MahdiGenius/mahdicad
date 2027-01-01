<p align="center">
  <img src="assets/icon-128.png" alt="MahdiCAD icon" width="112" height="112" />
</p>

<h1 align="center">MahdiCAD</h1>

<p align="center"><strong>Free 2D drafting and design in the browser — for students, on phones, tablets and computers.</strong></p>

MahdiCAD is an open-source 2D CAD application that runs entirely in the web
browser. Draw precise plans and parts, dimension and hatch them, organize
drawings with layers and blocks, and open, edit and save **DWG** and **DXF**
files. It works offline after the first visit, installs as an app (PWA), needs
no account, and is free for everyone.

The interface follows the modern AutoCAD layout: a dark theme, a ribbon with
tabs, a command line with autocomplete and coordinate entry, object snaps,
polar tracking, a status bar, drawing tabs and a navigation bar. The desktop
layout is the reference; phones and tablets get a touch layout with the same
tools and workflow.

MahdiCAD is built for first-year computer techniques engineering students at
Al-Safwa University and for anyone who wants to learn and practise drafting
without a licence or an installation.

## Features

- **Precise input** — command line with autocomplete, clickable options,
  history and repeat; coordinates as `x,y`, `@dx,y`, `@distance<angle`, direct
  distance entry, and feet-and-inches input.
- **Object snaps** — endpoint, midpoint, center, geometric center, node,
  quadrant, intersection, insertion, perpendicular, tangent and nearest, with
  markers and labels; polar tracking, ortho, object snap tracking, grid snap
  and dynamic input.
- **Drawing** — lines, polylines (arcs, widths), rectangles, polygons, circles,
  arcs, ellipses, splines, points, construction lines, rays, donuts and
  revision clouds.
- **Editing** — move, copy, rotate, scale, mirror, offset, trim, extend,
  fillet, chamfer, rectangular and polar arrays, stretch, break, join, explode,
  lengthen, align, match properties and draw order; grips and rollover
  highlighting; window and crossing selection.
- **Annotation** — text and multiline text (Arabic included: shaped joined
  forms, lam-alef ligature, RTL paragraphs, combining marks, Arabic-Indic
  digits), linear, aligned, angular, radius, diameter and ordinate dimensions,
  leaders, text and dimension styles.
- **Hatching** — pick-point boundaries with islands, solid fills and pattern
  hatching with scale and angle.
- **Layers and blocks** — layer manager (color, linetype, lineweight, freeze,
  lock, plot), layer tools, blocks with thumbnails, insert with scale and
  rotation, properties palette.
- **Files** — open DWG (R13–R2018) and DXF; save as DWG or DXF; export PDF,
  PNG and SVG; plot to PDF or PNG on standard paper sizes, fit or to scale.
- **My drawings** — a library kept in the browser (IndexedDB, no account):
  save the open drawing, open it again on any visit, rename it, share it to
  another app through the phone share sheet, export it as a `.cad` file or
  delete it. Save writes back into the library entry the drawing came from.
- **Offline and installable** — an offline app shell (service worker) plus
  IndexedDB recovery copies of open drawings; install it from the browser on
  Android, iPhone/iPad and desktop. Once installed, MahdiCAD appears in the
  Android share sheet for DWG, DXF and CAD files, so a drawing sent in
  WhatsApp, Telegram or Drive opens straight into the app, and a long press on
  the app icon offers shortcuts for a new drawing, opening a file and My
  drawings.
- **Devices** — desktop layout, touch support (tap to pick, drag to pan, pinch
  to zoom), light and dark themes. Phones and tablets get a touch shell by
  default: AutoCAD's ribbon tabs as tool sheets with search and recent tools,
  drafting aids over the drawing, a quick layer chip, command quick keys and
  the back gesture to close menus and sheets. Held sideways, AutoCAD tools
  opens as a full-height drawer from the left with the ribbon tabs on a
  vertical rail, so the whole height goes to the tool grid. Tablets keep the
  same touch layout with the tool bar and other sheets centred and sized for
  the larger screen, and can switch to the classic AutoCAD ribbon, status bar
  and ViewCube any time with **AutoCAD interface** in Settings ▸ Interface or
  the app menu.
  Selecting objects shows an action bar (Move, Copy, Rotate, Scale, Delete,
  Properties, Deselect) and a tap on empty space deselects.
  Command suggestions are finger-sized rows, and commands, coordinates and
  lengths are typed in the command input with the phone's own keyboard.
  When a command asks for a point or an object (or a selection window is being
  drawn), a fingertip drives a precision crosshair that floats above the
  finger, with a 2× magnifier showing the drawing, snaps, rubber band and
  object highlight under it; slide to aim and lift to place. On Android phones
  a short vibration confirms each snap point caught, each pick and each
  selection window that caught objects (switch it off under Settings ▸
  Interaction), and grips are drawn larger and caught with a fingertip on touch
  screens. Two fingers pan and pinch at any time, and when no command is
  waiting one finger still pans the view. Zooming is unlimited in both
  directions and shows the zoom percentage against the fit view for a moment;
  zoomed far out, once the drawing shrinks below a fingertip, a locator frames
  where it is and a **Fit drawing** button on the marker returns to the drawing
  extents. "Install app" in the app menu adds it to the home screen or desktop
  (Android and desktop install prompt, or Share ▸ Add to Home Screen on
  iPhone/iPad), and a quiet, closable install reminder appears now and then
  until the app is installed. On the touch shell a tap or quick double tap
  selects an object; Properties opens from the selection bar (or the menu on a
  computer).

## Quick start

Requires Node.js 22.12 or later.

```sh
npm install
npm run dev        # start the development server
npm test           # run the test suite (Vitest)
npm run build      # production build into dist/
npm run preview    # serve the production build locally
```

Open `/?sample` to start with a sample drawing.

## Deploying (Cloudflare Pages)

The production build is a static site (`dist/`), so it can be hosted anywhere.
The project is set up for Cloudflare Pages connected to GitHub
([MahdiGenius/mahdicad](https://github.com/MahdiGenius/mahdicad)):

| Setting | Value |
| --- | --- |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Node version | 22 or later |

`public/_headers` sets long-lived caching for hashed build assets and
no-cache for `index.html` and `sw.js`, so updates reach users promptly.

## Project structure

```
index.html              page shell, manifest and theme bootstrap
public/                 static files served as-is: manifest, service worker,
                        icons, favicon, _headers
src/
  main.js               boot
  brand.js              application name, version, repository link
  app.js                open drawings, panels, files, settings, theme, keys
  core/                 framework-free model (unit tested): drawing, schema,
                        spatial index, tessellation, geometry kernel, text,
                        dimensions, hatches, units
  render/               WebGL2 renderer: GPU buffers, lineweights, linestyles
  editor/               interaction: prompts, snapping, selection, grips,
                        commands
  io/                   DWG, DXF, PDF, SVG, PNG, device files, IndexedDB
  ui/                   ribbon, command line, palettes, dialogs, menus
  styles/               design tokens and component styles
tests/                  Vitest suites, including command integration tests
assets/branding/        MahdiCAD icon sources (SVG)
scripts/build-icons.mjs builds the PNG/ICO icons (`npm run icons`)
```

## License and attribution

MahdiCAD is licensed under the **GNU Affero General Public License v3.0**
(AGPL-3.0-only). See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).

Arabic text is set in the **Amiri** font and Latin text in **Arimo** (both
SIL Open Font License 1.1; see `public/fonts/OFL.txt` and
`public/fonts/ArimoOFL.txt`). Text shaping uses **HarfBuzz** via the bundled
[harfbuzzjs](https://github.com/harfbuzz/harfbuzzjs) WebAssembly build
(`public/vendor/hb/`, MIT License), and bidirectional text uses
[bidi-js](https://github.com/lojjic/bidi-js) (MIT License). See
[NOTICE.md](NOTICE.md) for their license notices.

It is based on the open-source **CAD** application from
[HeyPuter/everything](https://github.com/HeyPuter/everything/tree/main/src/cad)
(AGPL-3.0-only), used as a starting point at commit
`29453aee8ca22aa6128d7eb7a5e91353de000631`; the Puter cloud integration and
branding were removed for MahdiCAD. The full corresponding source of MahdiCAD
is this repository.

AutoCAD is a trademark of Autodesk, Inc. MahdiCAD is not affiliated with or
endorsed by Autodesk.
