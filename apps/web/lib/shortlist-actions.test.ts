import { beforeEach, describe, expect, it, vi } from "vitest";
import { updateShortlist } from "@/app/[locale]/shortlist/actions";
import { AccessDenied } from "@/lib/auth/guards";

const mocks = vi.hoisted(() => ({
  addToShortlist: vi.fn(),
  removeFromShortlist: vi.fn(),
  requireUser: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  },
}));
vi.mock("@sift/db", () => ({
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
