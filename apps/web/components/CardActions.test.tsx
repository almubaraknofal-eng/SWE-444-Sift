import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CardActions } from "./CardActions";
import { CompareTray } from "./CompareTray";
import { getTranslator } from "@/lib/i18n";
import { EMPTY_SELECTION, type SelectionState } from "@/lib/selection-state";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/selection-state", () => ({
  EMPTY_SELECTION: { compared: [], signedIn: false, savedIds: new Set() },
}));
vi.mock("@/app/[locale]/compare/actions", () => ({ updateComparison: async () => {} }));
vi.mock("@/app/[locale]/shortlist/actions", () => ({ updateShortlist: async () => {} }));

const t = getTranslator("en");
const four = ["a", "b", "c", "d"].map((id) => ({ id, name: `Card ${id}`, bankName: "Bank" }));

function render(selection: SelectionState, cardId = "z") {
  return renderToStaticMarkup(
    <CardActions
      locale="en"
      t={t}
      cardId={cardId}
      cardName="Card z"
      returnTo="/en/cards/z"
      selection={selection}
    />,
  );
}

describe("<CardActions>", () => {
  it("offers to add a card that is not selected", () => {
    const html = render(EMPTY_SELECTION);
    expect(html).toContain('name="intent" value="add"');
    expect(html).toContain(">Add to comparison<");
  });

  it("offers to remove a card that is selected", () => {
    const html = render({ ...EMPTY_SELECTION, compared: four.slice(0, 1) }, "a");
    expect(html).toContain('name="intent" value="remove"');
    expect(html).toContain(">Remove from comparison<");
  });

  it("says the comparison is full, but keeps the button usable so the limit is explained", () => {
    const html = render({ ...EMPTY_SELECTION, compared: four });
    expect(html).toContain(">Comparison full<");
    expect(html).toContain('aria-disabled="true"');
    expect(html).not.toMatch(/<button[^>]* disabled=""/);
  });

  it("asks a signed-out visitor to sign in and come back to the same card", () => {
    const html = render(EMPTY_SELECTION);
    expect(html).toContain('href="/en/login?returnTo=%2Fen%2Fcards%2Fz"');
    expect(html).toContain(">Sign in to save<");
  });

  it("lets a signed-in user save, then remove, a card", () => {
    expect(render({ ...EMPTY_SELECTION, signedIn: true })).toContain(">Save to shortlist<");
    const saved = render({ ...EMPTY_SELECTION, signedIn: true, savedIds: new Set(["z"]) });
    expect(saved).toContain(">Remove from shortlist<");
    expect(saved).toContain('name="intent" value="remove"');
  });
});

describe("<CompareTray>", () => {
  it("is hidden when nothing is selected", () => {
    expect(
      renderToStaticMarkup(<CompareTray locale="en" t={t} compared={[]} returnTo="/en" />),
    ).toBe("");
  });

  it("lists the selection with a named remove button for each card and the limit when full", () => {
    const html = renderToStaticMarkup(
      <CompareTray locale="en" t={t} compared={four} returnTo="/en" />,
    );
    expect(html).toContain("4 of 4 cards selected");
    expect(html).toContain('aria-label="Remove Card c from comparison"');
    expect(html).toContain("You can compare up to 4 cards.");
    expect(html).toContain('href="/en/compare"');
  });
});
