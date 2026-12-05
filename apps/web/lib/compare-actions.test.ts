import { beforeEach, describe, expect, it, vi } from "vitest";
import { updateComparison } from "@/app/[locale]/compare/actions";

const mocks = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  set: vi.fn(),
  countPublishedCards: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      mocks.jar.has(name) ? { name, value: mocks.jar.get(name) ?? "" } : undefined,
    set: mocks.set,
  }),
}));
vi.mock("@sift/db", () => ({ countPublishedCards: mocks.countPublishedCards }));

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

async function redirectOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return (error as { url: string }).url;
  }
  throw new Error("expected a redirect");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.jar.clear();
  mocks.countPublishedCards.mockResolvedValue(1);
});

describe("updateComparison (SFT-35)", () => {
  it("adds a published card, stores it in an httpOnly cookie and returns to the page", async () => {
    mocks.jar.set("sift_compare", "a");
    const url = await redirectOf(
      updateComparison(
        form({ locale: "en", intent: "add", cardId: "b", returnTo: "/en?sort=fee&page=2" }),
      ),
    );
    expect(url).toBe("/en?sort=fee&page=2");
    expect(mocks.set).toHaveBeenCalledWith(
      "sift_compare",
      "a,b",
      expect.objectContaining({ httpOnly: true, sameSite: "lax", path: "/" }),
    );
    expect(mocks.countPublishedCards).toHaveBeenCalledWith({ id: "b" });
  });

  it("refuses a fifth card without dropping one, and explains the limit", async () => {
    mocks.jar.set("sift_compare", "a,b,c,d");
    const url = await redirectOf(
      updateComparison(form({ locale: "ar", intent: "add", cardId: "e", returnTo: "/ar" })),
    );
    expect(url).toBe("/ar/compare?notice=full");
    // The cookie is not rewritten, so all four cards stay selected.
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("does not add a card that is not published", async () => {
    mocks.countPublishedCards.mockResolvedValue(0);
    await redirectOf(
      updateComparison(form({ locale: "en", intent: "add", cardId: "draft", returnTo: "/en" })),
    );
    expect(mocks.set).toHaveBeenCalledWith("sift_compare", "", expect.anything());
  });

  it("removes a card immediately and returns to the comparison", async () => {
    mocks.jar.set("sift_compare", "a,b,c");
    const url = await redirectOf(
      updateComparison(
        form({ locale: "en", intent: "remove", cardId: "b", returnTo: "/en/compare" }),
      ),
    );
    expect(mocks.set).toHaveBeenCalledWith("sift_compare", "a,c", expect.anything());
    expect(url).toBe("/en/compare");
  });

  it("clears the whole selection", async () => {
    mocks.jar.set("sift_compare", "a,b");
    await redirectOf(updateComparison(form({ locale: "en", intent: "clear", returnTo: "/en" })));
    expect(mocks.set).toHaveBeenCalledWith("sift_compare", "", expect.anything());
  });

  it("never returns to another site", async () => {
    for (const returnTo of ["https://evil.example/", "//evil.example", "/\\evil.example"]) {
      const url = await redirectOf(
        updateComparison(form({ locale: "en", intent: "clear", returnTo })),
      );
      expect(url, returnTo).toBe("/en");
    }
  });

  it("ignores an unknown locale or a malformed card id", async () => {
    expect(await redirectOf(updateComparison(form({ locale: "fr", intent: "clear" })))).toBe("/");
    await redirectOf(
      updateComparison(form({ locale: "en", intent: "add", cardId: "<script>", returnTo: "/en" })),
    );
    expect(mocks.set).not.toHaveBeenCalled();
    expect(mocks.countPublishedCards).not.toHaveBeenCalled();
  });
});
