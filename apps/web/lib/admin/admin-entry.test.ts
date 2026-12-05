import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "next-auth";

const mocks = vi.hoisted(() => ({
  auth: vi.fn<() => Promise<Session | null>>(),
  signIn: vi.fn(),
  findUnique: vi.fn(),
  verifyPassword: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({ auth: mocks.auth, signIn: mocks.signIn }));
vi.mock("@/lib/auth/password", () => ({ verifyPassword: mocks.verifyPassword }));
vi.mock("@sift/db", () => ({ prisma: { user: { findUnique: mocks.findUnique } } }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, notFound: mocks.notFound }));

const { requireAdminPage } = await import("./access");
const { adminLoginAction } = await import("@/app/[locale]/admin/login/actions");

function session(role: "user" | "admin"): Session {
  return {
    expires: new Date().toISOString(),
    user: { id: "own-id", email: "own@example.test", role },
  };
}

function loginForm() {
  const form = new FormData();
  form.set("email", " Staff@Example.test ");
  form.set("password", "River stone lantern meadow!");
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("requireAdminPage", () => {
  it("sends a visitor who is not signed in to the admin sign-in", async () => {
    mocks.auth.mockResolvedValue(null);
    await expect(requireAdminPage("ar")).rejects.toThrow("REDIRECT /ar/admin/login");
  });

  it("answers an ordinary signed-in user with 404, not the admin page", async () => {
    mocks.auth.mockResolvedValue(session("user"));
    await expect(requireAdminPage("en")).rejects.toThrow("NOT_FOUND");
  });

  it("lets an administrator through", async () => {
    mocks.auth.mockResolvedValue(session("admin"));
    await expect(requireAdminPage("en")).resolves.toMatchObject({ id: "own-id", role: "admin" });
  });
});

describe("adminLoginAction", () => {
  it("refuses an ordinary account with the same error as a wrong password", async () => {
    mocks.findUnique.mockResolvedValue({ role: "user", passwordHash: "hash" });
    mocks.verifyPassword.mockResolvedValue(true);
    expect(await adminLoginAction("en", { error: null }, loginForm())).toEqual({
      error: "invalidCredentials",
    });
    expect(mocks.signIn).not.toHaveBeenCalled();
  });

  it("refuses a wrong password, and still checks the password for an unknown email", async () => {
    mocks.findUnique.mockResolvedValue(null);
    mocks.verifyPassword.mockResolvedValue(false);
    expect(await adminLoginAction("en", { error: null }, loginForm())).toEqual({
      error: "invalidCredentials",
    });
    expect(mocks.verifyPassword).toHaveBeenCalledWith("River stone lantern meadow!", null);
    expect(mocks.signIn).not.toHaveBeenCalled();
  });

  it("signs an administrator in and sends them to the admin area", async () => {
    mocks.findUnique.mockResolvedValue({ role: "admin", passwordHash: "hash" });
    mocks.verifyPassword.mockResolvedValue(true);
    const redirect = new Error("NEXT_REDIRECT");
    mocks.signIn.mockRejectedValueOnce(redirect);
    await expect(adminLoginAction("ar", { error: null }, loginForm())).rejects.toBe(redirect);
    expect(mocks.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: "staff@example.test" } }),
    );
    expect(mocks.signIn).toHaveBeenCalledWith(
      "credentials",
      expect.objectContaining({ redirectTo: "/ar/admin" }),
    );
  });
});

/** Every file under a folder, recursively. */
function filesIn(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesIn(path) : [path];
  });
}

const appDir = fileURLToPath(new URL("../../app", import.meta.url));

describe("every admin route checks the role on the server", () => {
  it("wraps every /api/admin handler in withRole('admin'), which answers 403", () => {
    const routes = filesIn(join(appDir, "api", "admin")).filter((f) => f.endsWith("route.ts"));
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      const source = readFileSync(route, "utf8");
      const handlers = source.match(/export const (GET|POST|PUT|PATCH|DELETE)\b/g) ?? [];
      const guarded = source.match(/withRole\("admin",/g) ?? [];
      expect(handlers.length, route).toBeGreaterThan(0);
      expect(guarded.length, route).toBe(handlers.length);
    }
  });

  it("calls requireAdminPage in every admin page and the admin layout", () => {
    const pages = filesIn(join(appDir, "[locale]", "admin", "(area)")).filter((f) =>
      /[/\\](page|layout)\.tsx$/.test(f),
    );
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages)
      expect(readFileSync(page, "utf8"), page).toMatch(/await requireAdminPage\(locale\)/);
  });
});
