import { beforeEach, describe, expect, it, vi } from "vitest";
import { updateComparison } from "@/app/[locale]/compare/actions";
import { updateShortlist } from "@/app/[locale]/shortlist/actions";
import { AccessDenied } from "@/lib/auth/guards";

const mocks = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  set: vi.fn(),
  countPublishedCards: vi.fn(),
  addToShortlist: vi.fn(),
  removeFromShortlist: vi.fn(),
  requireUser: vi.fn(),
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
vi.mock("@sift/db", () => ({
  countPublishedCards: mocks.countPublishedCards,
  addToShortlist: mocks.addToShortlist,
  removeFromShortlist: mocks.removeFromShortlist,
}));
vi.mock("@/lib/auth/guards", () => {
  class AccessDenied extends Error {
    constructor(public readonly status: 401 | 403) {
      super("UNAUTHENTICATED");
    }
  }
  return { AccessDenied, requireUser: mocks.requireUser };
});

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

describe("updateComparison", () => {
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
  });

  it("refuses a fifth card without dropping one, and explains the limit", async () => {
    mocks.jar.set("sift_compare", "a,b,c,d");
    const url = await redirectOf(
      updateComparison(form({ locale: "ar", intent: "add", cardId: "e", returnTo: "/ar" })),
    );
    expect(url).toBe("/ar/compare?notice=full");
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("does not add a card that is not published", async () => {
    mocks.countPublishedCards.mockResolvedValue(0);
    await redirectOf(
      updateComparison(form({ locale: "en", intent: "add", cardId: "draft", returnTo: "/en" })),
    );
    expect(mocks.set).toHaveBeenCalledWith("sift_compare", "", expect.anything());
  });

  it("removes a card immediately", async () => {
    mocks.jar.set("sift_compare", "a,b,c");
    await redirectOf(
      updateComparison(form({ locale: "en", intent: "remove", cardId: "b", returnTo: "/en" })),
    );
    expect(mocks.set).toHaveBeenCalledWith("sift_compare", "a,c", expect.anything());
  });

  it("never returns to another site", async () => {
    const url = await redirectOf(
      updateComparison(form({ locale: "en", intent: "clear", returnTo: "https://evil.example/" })),
    );
    expect(url).toBe("/en");
  });
});

describe("updateShortlist", () => {
  it("sends a signed-out visitor to sign in and back to the card", async () => {
    mocks.requireUser.mockRejectedValue(new AccessDenied(401));
    const url = await redirectOf(
      updateShortlist(form({ locale: "en", intent: "add", cardId: "a", returnTo: "/en/cards/a" })),
    );
    expect(url).toBe("/en/login?returnTo=%2Fen%2Fcards%2Fa");
    expect(mocks.addToShortlist).not.toHaveBeenCalled();
  });

  it("uses the user id from the server session, never one sent in the form", async () => {
    mocks.requireUser.mockResolvedValue({ id: "user_session", email: null, role: "user" });
    await redirectOf(
      updateShortlist(
        form({ locale: "en", intent: "add", cardId: "a", userId: "someone_else", returnTo: "/en" }),
      ),
    );
    expect(mocks.addToShortlist).toHaveBeenCalledWith("user_session", "a");
  });

  it("removes a saved card and returns to the page", async () => {
    mocks.requireUser.mockResolvedValue({ id: "u", email: null, role: "user" });
    const url = await redirectOf(
      updateShortlist(
        form({ locale: "ar", intent: "remove", cardId: "a", returnTo: "/ar/shortlist" }),
      ),
    );
    expect(mocks.removeFromShortlist).toHaveBeenCalledWith("u", "a");
    expect(url).toBe("/ar/shortlist");
  });
});
