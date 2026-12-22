---
name: devai-web
description: >
  Company web standard — UX and UI design quality, accessibility (WCAG 2.2 AA),
  responsive layout, front-end performance (Core Web Vitals) and technical SEO. Use
  when designing, building, redesigning or reviewing websites, web apps, landing
  pages, dashboards or any HTML/CSS UI.
---

# Web standard

## 1. UX first
- Start from the user's main job on the page: what must they do in the first 10 seconds? Make that the most prominent action.
- For non-trivial screens produce a quick wireframe (`wireframe` skill) before coding; for redesigns, critique the current UI first (`design-critique` skill).
- Every screen has designed states: loading, empty, error, success, and long/overflowing content. Forms show inline validation next to the field and keep user input on error.
- Destructive actions need confirmation and are visually distinct. Every action gets visible feedback that it started within ~100 ms (pressed/loading state); completion can take longer and is shown when done.

## 2. Visual design system
- Define design tokens once (CSS variables): colors, spacing scale (4/8 px), radius, shadows, font sizes (modular scale), z-index. No ad-hoc values in components.
- One type family (system stack or one web font), 2–3 weights. Body text starts at 16 px; captions, metadata and dense UIs may go smaller (rarely below 12–13 px) as long as they stay readable and pass contrast. Line-height ~1.5, line length 60–80 characters for running text.
- Consistent alignment grid; generous whitespace; one primary button style per screen.
- Dark mode only if requested; if done, via tokens, not duplicated CSS.

## 3. Accessibility (WCAG 2.2 AA) — required, not optional
- Semantic HTML: real `<button>`, `<a>`, `<label for>`, headings in order, landmarks (`header`, `nav`, `main`, `footer`).
- Text contrast ≥ 4.5:1 (≥ 3:1 for large text and UI controls). Never convey meaning by color alone.
- Everything works with keyboard only; visible focus outline; logical tab order; no keyboard traps. Touch targets ≥ 24×24 px (aim 44).
- Images have meaningful `alt` (or `alt=""` if decorative). Form errors are announced (`aria-describedby`, `aria-live`). `lang` on `<html>`.
- Respect `prefers-reduced-motion`.

## 4. Responsive
- Mobile-first CSS. 390, 768 and 1366 px are reference points, not the only sizes: also drag/resize through intermediate widths (e.g. 320, 540, 1024, 1920) and test with long content (long names, many items, translated strings). No horizontal scroll, no overlapping elements, tables scroll inside their container.
- Use `rem`, flex/grid, `clamp()` for fluid type; images `max-width: 100%` with width/height attributes to avoid layout shift.

## 5. Performance (Core Web Vitals targets: LCP < 2.5 s, INP < 200 ms, CLS < 0.1)
- Server-render or pre-render primary content; ship as little JS as the job needs; no framework for a static page.
- Compress and size images (WebP/AVIF, `srcset`, lazy-load below the fold); preload the hero image/font; `font-display: swap`.
- Cache static assets with hashed filenames + long `Cache-Control`; gzip/brotli on.
- Measure with Lighthouse (installed: `lighthouse URL --quiet --chrome-flags="--headless --no-sandbox" --only-categories=performance,accessibility,seo,best-practices`) and report the scores.

## 6. Technical SEO (public, indexable pages only — skip for internal tools)
- Unique `<title>` (≤ 60 chars) and meta description (≤ 155) per page; one `<h1>`; descriptive URLs; canonical link.
- Open Graph/Twitter tags for shareable pages; `robots.txt`, `sitemap.xml`; structured data (JSON-LD) where it fits (Organization, Product, Article, FAQ).
- Correct status codes (404/410/301); no content hidden behind JS-only rendering for important pages.
- Internal admin/dashboards: `noindex`.

## 7. Done checklist for UI work
- [ ] Screenshots attached and reviewed by you — desktop + mobile for new pages/redesigns; the affected area for small changes
- [ ] All states designed (loading/empty/error/long content)
- [ ] Keyboard-only walkthrough done; contrast checked
- [ ] No console errors; no layout shift on load
- [ ] Lighthouse scores reported (if public-facing)
