import { FieldError } from "@orz/ui/components/field";
import type { Ref } from "react";
import { detailText, type FailureMessage } from "@/lib/failure-toast.ts";

/**
 * A failed action said where it was started, under its form (T-859). The
 * detail takes a line of its own, as a toast's description and a
 * `LoadFailure`'s detail keep it out of the sentence.
 */
export function ActionFailure({
  ref,
  message,
  detail,
  className,
}: {
  ref?: Ref<HTMLDivElement>;
  message: `${FailureMessage}.`;
  /** Left out where nothing said why. */
  detail?: unknown;
  className?: string;
}) {
  return (
    // Said as it appears: nothing else moves, the focus least of all.
    <div ref={ref} role="alert" className={className}>
      <FieldError>{message}</FieldError>
      {detail != null && (
        <p className="todou-note todou-note--size-ui">{detailText(detail)}</p>
      )}
    </div>
  );
}
