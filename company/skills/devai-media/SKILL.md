---
name: devai-media
description: >
  Company image and media standard — sourcing and licensing images, generating
  or editing visuals, formats, sizes, optimization, accessibility and brand
  consistency. Use when a task involves images, icons, illustrations, banners,
  social visuals, screenshots for marketing, or media optimization.
---

# Image & media standard

## 1. Sourcing and rights (check first)
- Allowed: assets created by us, open licenses that permit the use (CC0, Unsplash/Pexels license, MIT/Apache icon sets like Lucide/Heroicons), assets the board provided.
- Record the source URL and license for every third-party asset in the issue (or `ASSETS.md` in the repo).
- Not allowed: images found via search without a clear license, logos/trademarks used to imply endorsement, recognizable people without consent, watermarked images.
- **Paid stock or paid generation APIs** (any image model API, stock subscriptions) → board approval first (cost + purpose).

## 2. Creating visuals without paid tools
- Prefer SVG for icons, illustrations, diagrams and simple banners — editable, crisp, tiny. Use the brand tokens (colors/fonts) from the project.
- Screenshots: Playwright (`devai-playbook` §4b) at exact sizes; crop to the relevant area; no secrets or personal data visible.
- Charts: generate from data (e.g. SVG/Chart via code) so they are reproducible.
- Tools in our runtime (`devai-playbook` §8a): `photos` (Pexels/Unsplash stock, key required), ImageMagick, Pillow, `ffmpeg`, Playwright/Chromium. `sharp` is not installed — add it to the project only when the task justifies it. If a tool is missing or fails, say so; never claim a screenshot, conversion or check you did not perform.
- There is no image generator: if the task needs generated images, ask the board which paid model to use (CORE §5). The board's quality bar is high — never fall back to free low-quality generators or random web images.

## 3. Formats and sizes
- Web: WebP/AVIF with JPEG/PNG fallback when needed; PNG for UI/screenshots with text; SVG for vector.
- Provide responsive sizes (`srcset`) for large images. Size guides (≈200 KB hero, ≈100 KB content image) are starting points: judge by the real effect on page load (LCP) and visual quality — a sharp product photo may justify more, a decorative background should weigh less.
- Social: Open Graph 1200×630; Instagram 1080×1350 / 1080×1080; Telegram ~1280 px wide; favicons 32/180/192/512 + SVG.
- Before publishing photos, remove privacy-sensitive metadata (GPS location, device serials, author/personal names, editing history); keep what is needed (color profile/ICC, orientation, intentional copyright/credit fields).

## 4. Quality and accessibility
- Consistent style across a set (palette, stroke width, corner radius, lighting). Text on images ≥ 4.5:1 contrast and readable on mobile.
- Every published image has meaningful alt text (or `alt=""` if decorative).
- Look at the final rendered result before handing off — for notable UI changes and marketing visuals with a screenshot in context; small icons or drafts don't need one.

## 5. Deliverable
Files in the right place in the project (committed/pushed per the project's workflow, playbook §5); list of assets with source/license (`CREDITS.md`); alt texts; options and the result shown to the board as a gallery artifact (`devai publish`), a screenshot in context where it matters (see §4).
