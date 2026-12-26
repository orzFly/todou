import type { MemberRole } from "@todou/shared";
import { vi } from "vitest";
import { api } from "../src/api/queries.ts";

/**
 * What the reader is in the project a page belongs to, as `getProject` says
 * it. Pages draw what may be written from it, so a page whose project never
 * answers is a page without its controls (T-1092).
 */
export function mockProjectRole(role: MemberRole = "writer", slug = "demo") {
  return vi.spyOn(api, "getProject").mockResolvedValue({
    id: 1,
    slug,
    name: slug,
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: role,
  });
}
