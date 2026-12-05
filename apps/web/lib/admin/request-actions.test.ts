import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  saveReviewProgress: vi.fn(),
  rejectPendingRequest: vi.fn(),
  findPendingRequest: vi.fn(),
  approvePendingRequest: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/guards", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/guards")>("@/lib/auth/guards");
  return { AccessDenied: actual.AccessDenied, requireAdmin: mocks.requireAdmin };
});
vi.mock("@/lib/admin/requests", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/admin/requests")>("@/lib/admin/requests");
  return {
    reviewFromForm: actual.reviewFromForm,
    saveReviewProgress: mocks.saveReviewProgress,
    rejectPendingRequest: mocks.rejectPendingRequest,
    findPendingRequest: mocks.findPendingRequest,
    approvePendingRequest: mocks.approvePendingRequest,
  };
});
vi.mock("@sift/db", () => ({
  prisma: {},
  findPendingRequest: vi.fn(),
  findWithdrawalRequest: vi.fn(),
  approveWithdrawal: vi.fn(),
  rejectWithdrawal: vi.fn(),
  listPendingRequests: vi.fn(),
  markPendingRequestApproved: vi.fn(),
  rejectPendingRequest: vi.fn(),
  saveReviewProgress: vi.fn(),
}));
vi.mock("@/lib/admin/cards", () => ({ saveCard: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

const actions = await import("@/app/[locale]/admin/(area)/requests/actions");
const { AccessDenied } = await import("@/lib/auth/guards");

const form = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};

describe("pending request actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue({ id: "admin_1", email: null, role: "admin" });
  });

  it("re-check the administrator role on the server before anything else", async () => {
    mocks.requireAdmin.mockRejectedValue(new AccessDenied(403));
    await expect(
      actions.saveReviewAction("en", "req_1", form({ "decision:name": "accept" })),
    ).rejects.toThrow("REDIRECT /en/admin/login");
    await expect(
      actions.rejectRequestAction("en", "req_1", form({ reason: "spam" })),
    ).rejects.toThrow("REDIRECT /en/admin/login");
    expect(
      await actions.approveRequestAction("en", "req_1", { errors: {}, formError: null }, form({})),
    ).toEqual({ errors: {}, formError: "forbidden" });
    expect(mocks.saveReviewProgress).not.toHaveBeenCalled();
    expect(mocks.rejectPendingRequest).not.toHaveBeenCalled();
    expect(mocks.approvePendingRequest).not.toHaveBeenCalled();
  });

  it("saves per-field decisions, including edited values", async () => {
    mocks.saveReviewProgress.mockResolvedValue(true);
    await expect(
      actions.saveReviewAction(
        "ar",
        "req_1",
        form({
          "decision:name": "accept",
          "decision:fees.annualFee": "edit",
          "value:fees.annualFee": " 300 ",
          "decision:network": "reject",
          intent: "save",
        }),
      ),
    ).rejects.toThrow("REDIRECT /ar/admin/requests/req_1?saved=1");
    expect(mocks.saveReviewProgress).toHaveBeenCalledWith("req_1", {
      name: { decision: "accept" },
      "fees.annualFee": { decision: "edit", value: "300" },
      network: { decision: "reject" },
    });
  });

  it("refuses a review naming an unknown field", async () => {
    await expect(
      actions.saveReviewAction("en", "req_1", form({ "decision:role": "accept" })),
    ).rejects.toThrow("REDIRECT /en/admin/requests/req_1?error=invalid");
    expect(mocks.saveReviewProgress).not.toHaveBeenCalled();
  });

  it("needs a reason to reject, and records who rejected", async () => {
    await expect(
      actions.rejectRequestAction("en", "req_1", form({ reason: "   " })),
    ).rejects.toThrow("error=reason");
    mocks.rejectPendingRequest.mockResolvedValue(true);
    await expect(
      actions.rejectRequestAction("en", "req_1", form({ reason: "Debit card, not credit" })),
    ).rejects.toThrow("REDIRECT /en/admin/requests?rejected=1");
    expect(mocks.rejectPendingRequest).toHaveBeenCalledWith("req_1", {
      userId: "admin_1",
      reason: "Debit card, not credit",
    });
  });
});
