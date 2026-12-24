# MahdiCAD — notices and attribution

MahdiCAD is free, open-source software, licensed under the
**GNU Affero General Public License v3.0 (AGPL-3.0-only)**. See [LICENSE](LICENSE).

## Upstream work

MahdiCAD is based on the **CAD** application from **HeyPuter/everything**
("Puter CAD"), an open-source 2D drafting and design application in the
browser:

- Source: https://github.com/HeyPuter/everything/tree/main/src/cad
- Live app (upstream): https://cad.puter.com/
- Upstream commit used as the starting point: `29453aee8ca22aa6128d7eb7a5e91353de000631`
  (17 December 2026; the `src/cad` directory last changed in commit
  `bb2ae2c9156110295476da9eef5b70f31ef34f9a`, 18 November 2026)
- Upstream license: AGPL-3.0-only (see the upstream `src/cad/LICENSE`)

Copyright (c) Puter Technologies Inc. and the HeyPuter/everything contributors.

In accordance with the AGPL-3.0, MahdiCAD is distributed under the same license,
and its complete modified source code is available at the project repository.

## Changes made for MahdiCAD

- Rebranded the application as **MahdiCAD** (name, metadata, icons, documents,
  file product information).
- Removed the Puter cloud service integration (Puter.js SDK, account sign-in,
  Puter Drive files, cloud settings sync, Puter desktop launch handling,
  analytics script). MahdiCAD is fully standalone: drawings open and save on
  the device, and recovery copies stay in the browser (IndexedDB).
- File handling simplified to device files: download, file picker, and the
  File System Access API where the browser supports it.
- Updated tests, documentation and deployment configuration (Cloudflare Pages).

Further modifications are recorded in the repository's git history.

## Branding and trademarks

- The names **Puter**, **Puter CAD** and **HeyPuter** and their logos belong to
  Puter Technologies Inc. They are not used as the branding of MahdiCAD.
- **AutoCAD** is a trademark of Autodesk, Inc. MahdiCAD is not affiliated with,
  endorsed by, or sponsored by Autodesk. DWG and DXF file compatibility is
  provided for interoperability only.
- The **MahdiCAD** name, icon and identity belong to the MahdiCAD project.

## Third-party libraries

- [earcut](https://github.com/mapbox/earcut) — ISC License
- [rbush](https://github.com/mourner/rbush) — MIT License
- [Lucide](https://lucide.dev) icons — ISC License
- Build and test tooling: [Vite](https://vite.dev), [Vitest](https://vitest.dev)
  (MIT License), [jsdom](https://github.com/jsdom/jsdom) (MIT License)
