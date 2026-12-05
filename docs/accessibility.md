# Accessibility (SFT-81)

Sift aims for WCAG 2.2 AA in both Arabic and English. This page says what that means for the visitor pages and how to check it.

## What is in place

- **Language and direction.** `<html lang dir>` follows the locale (`app/[locale]/layout.tsx`), so a screen reader switches voice and reading order between `/ar` and `/en`.
- **Labels in the page's language.** Every control's visible text and `aria-label` comes from `messages/ar.json` or `messages/en.json`. Buttons repeated once per card carry the card name, such as "Add to comparison: AlAhli Cashback Credit Card", so they can be told apart out of context.
- **Keyboard.** Everything is a real link, button or form field, so it can be reached with Tab and used with Enter or Space. Focus is always visible: either the brand outline (`focus-visible:outline-graphite`) or the browser's own ring.
  - When the comparison is full, the "Comparison full" button stays focusable (`aria-disabled`, not `disabled`). Pressing it explains the limit instead of doing nothing.
  - The comparison table's scroll area is focusable, so keyboard users can scroll it sideways.
- **Comparison table.** It has a `<caption>`. Card names are `<th scope="col">` and attribute names are `<th scope="row">`, so a screen reader announces both for every cell. A row where the cards differ is shaded and also labelled "Differs" in words, so colour never carries the meaning alone.
- **Contrast.** Text meets AA (4.5:1) on every background, including the shaded "Differs" rows. That is why tier details there use the full text colour, not the muted grey.

## How it was checked (28 Nov 2026)

These ran against a local production build with the development seed, at 1280 px:

- **Automated check:** axe-core 4.10 with the WCAG 2.0, 2.1 and 2.2 A/AA rules, on `/ar` and `/en` for the catalogue, a card page, the comparison (four cards) and the signed-in shortlist. It found **0 violations**.
- **Keyboard walk:** tabbing through each of those pages reached every focusable element, and every one showed a focus indicator.
- **Phone width:** the comparison was checked at 375 px in both languages. The page has no sideways scroll, the attribute column stays fixed while the card columns scroll, and in Arabic that column sits on the right.

Repeat these checks before a release, and on any new page.
