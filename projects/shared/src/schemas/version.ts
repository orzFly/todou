import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";

/**
 * Public discovery endpoint payload: the running server's version string.
 * The web footer compares it, by strict equality, with its own build-time
 * version to surface half-finished deploys.
 */
export const VersionInfo = lazySchema(() =>
  z.object({
    version: z.string(),
    /**
     * The deployment's public address, as a bare origin (T-280). Omitted when
     * the deployment has not configured one, and a client that needs a link a
     * person will open then falls back to its own API base — which may be an
     * internal forwarding address no browser outside the datacenter can reach.
     */
    public_origin: z.string().optional(),
    /**
     * The site HTML, XML and SVG attachments are framed from, as a bare origin
     * (T-873). Omitted when the deployment has not configured one; those files
     * then stay sandboxed on an opaque origin.
     */
    usercontent_origin: z.string().optional(),
  }),
);
export type VersionInfo = z.infer<typeof VersionInfo>;
