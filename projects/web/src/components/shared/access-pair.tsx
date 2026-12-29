import { clsx } from "clsx";
import { CheckIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { RolePermissionsDialog } from "@/components/shared/role-permissions-table.tsx";

/**
 * Who goes where, and as what: an account on the left, a project on the right,
 * and an arrow between them with the role set into it. What an agent's access
 * (T-1225) and an invite (T-674) are both drawn as.
 */
export function AccessPair({
  who,
  to,
  mark,
  as,
}: {
  who: ReactNode;
  to: ReactNode;
  /** The answer, in the arrow's place once there is one. */
  mark?: "done" | "no";
  /** What it goes over as, set into the arrow. */
  as?: ReactNode;
}) {
  return (
    <div
      className="todou-grant-access-pair grid grid-cols-2"
      data-way={mark ?? (as === undefined ? "open" : "role")}
    >
      <div className={clsx(SIDE, "col-start-1")}>{who}</div>
      <Way mark={mark} as={as} />
      <div className={clsx(SIDE, "col-start-2")}>{to}</div>
    </div>
  );
}

const SIDE =
  "todou-grant-access-side row-start-1 flex min-w-0 flex-col items-center";

/** Where a face would be: nobody chosen yet, or none to be shown. */
export function AccessSlot({
  of,
  children,
}: {
  of: "account" | "project";
  children?: ReactNode;
}) {
  return (
    <span
      className={clsx(
        "todou-grant-access-slot grid place-items-center",
        of === "account" && "todou-grant-access-slot--of-agent",
      )}
      aria-hidden
    >
      {children}
    </span>
  );
}

/** The lines under a face. */
export function AccessNames({ children }: { children: ReactNode }) {
  return (
    <span className="todou-grant-access-names flex flex-col items-center self-stretch">
      {children}
    </span>
  );
}

/** As long as its room: what does not fit is cut at the end without a point. */
function Arrow({ point }: { point: boolean }) {
  return (
    <svg
      viewBox="0 0 240 20"
      preserveAspectRatio={point ? "xMaxYMid slice" : "xMinYMid slice"}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      className="todou-grant-access-arrow flex-1"
      aria-hidden="true"
    >
      <path d={point ? "M0 10H239M233 4l6 6-6 6" : "M0 10H240"} />
    </svg>
  );
}

/**
 * The way from the account to the project: an arrow, with the role it goes
 * over as set into it (T-1225), and the answer's mark in its place once there
 * is one. In the first row with the two faces, over the room between them.
 */
function Way({ mark, as }: { mark?: "done" | "no"; as?: ReactNode }) {
  return (
    <div
      className="todou-grant-access-way col-span-full row-start-1 flex flex-col items-center justify-self-center"
      data-mark={mark}
    >
      <div className="todou-grant-access-road flex items-center justify-center self-stretch">
        {mark === "done" ? (
          <CheckIcon aria-hidden />
        ) : mark === "no" ? (
          <XIcon aria-hidden />
        ) : as === undefined ? (
          <Arrow point />
        ) : (
          <>
            <Arrow point={false} />
            {as}
            <Arrow point />
          </>
        )}
      </div>
      {mark === undefined && as !== undefined ? (
        <RolePermissionsDialog />
      ) : null}
    </div>
  );
}
