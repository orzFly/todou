import { FieldError } from "@orz/ui/components/field";
import { TodouError } from "@todou/shared";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ActionFailure } from "@/components/shared/action-failure.tsx";
import {
  detailText,
  type FailureMessage,
  toastFailure,
} from "@/lib/failure-toast.ts";

/** A save on its way: the form it left, and what had the focus as it did. */
type Sent = { opening: number; from: Element | null };

type Failure = { message: FailureMessage; detail: string };

type Refusals<F extends string> = {
  /** The form they are about; one opened since has none of them. */
  opening: number;
  fields: Partial<Record<F, string>>;
  failures: Failure[];
  /** The field to go to; a new object for each refusal. */
  land: { field: F } | null;
  /** Said as it appears, because the focus does not come to it. */
  aloud: F | null;
};

/**
 * What a refusal is about: the fields the server's schema names, else the one
 * `about` gives its code, else the form as a whole.
 */
function refusalOf<F extends string>(
  error: unknown,
  fields: readonly F[],
  about: Partial<Record<string, F>>,
): { fields: Partial<Record<F, string>>; rest: string | null } {
  if (!(error instanceof TodouError)) {
    return { fields: {}, rest: detailText(error) };
  }
  const issues =
    error.code === "validation_failed" && Array.isArray(error.details)
      ? (error.details as { path?: unknown[]; message?: string }[])
      : [];
  const said: Partial<Record<F, string>> = {};
  const rest: string[] = [];
  for (const { path, message = error.message } of issues) {
    const field = fields.find((name) => name === path?.[0]);
    if (field === undefined) rest.push(message);
    else said[field] ??= message;
  }
  if (Object.keys(said).length > 0) {
    return { fields: said, rest: rest.length > 0 ? rest.join(" ") : null };
  }
  const field = issues.length === 0 ? about[error.code] : undefined;
  if (field === undefined) return { fields: {}, rest: error.message };
  said[field] = error.message;
  return { fields: said, rest: null };
}

/**
 * Where a refused save is said (T-1180): under the field it is about, else
 * over the buttons, for as long as the form it left is on the screen; in a
 * toast once that form is closed, or gone with its page. `useAnsweredSave`
 * reads the same for a save that landed.
 *
 * `sending` as the save leaves, `refuse` with what it returned once it is
 * refused. Both work from a mutation's options as well as from a promise.
 *
 * @param fields the fields that can be refused, in the page's order
 * @param about the field a refusal is about when its details name none, by the
 *   server's error code
 * @param form what the form is open on; null while it is closed. A form that is
 *   always there leaves it out.
 */
export function useRefusedSave<F extends string>({
  fields,
  about = {},
  form,
}: {
  fields: readonly F[];
  about?: Partial<Record<string, F>>;
  form?: string | number | null;
}) {
  // Counted, not compared: the same row closed and opened again starts over.
  const opened = useRef({ form, opening: 0 });
  if (opened.current.form !== form) {
    opened.current = { form, opening: opened.current.opening + 1 };
  }
  const { opening } = opened.current;
  const id = useId();
  const [refusals, setRefusals] = useState<Refusals<F>>();
  const shown = refusals?.opening === opening ? refusals : undefined;
  const boxes = useRef<Partial<Record<F, HTMLElement | null>>>({});

  const known = useRef({ fields, about });
  known.current = { fields, about };
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  const sending = useCallback((): Sent => {
    setRefusals(undefined);
    return { opening: opened.current.opening, from: document.activeElement };
  }, []);

  const refuse = useCallback(
    (
      sent: Sent | undefined,
      message: FailureMessage,
      error: unknown,
      /** Of a form that sends two requests, `{}` for the one with no field. */
      about = known.current.about,
    ) => {
      if (
        gone.current ||
        opened.current.form === null ||
        sent?.opening !== opened.current.opening
      ) {
        toastFailure(message, error);
        return;
      }
      const { fields } = known.current;
      const refusal = refusalOf(error, fields, about);
      const first = fields.find((name) => refusal.fields[name] !== undefined);
      // The focus goes to the field, unless it is in it already or the reader
      // has gone on to something else since: then the words are said instead.
      const to = first === undefined ? null : (boxes.current[first] ?? null);
      const at = document.activeElement;
      const free = at === null || at === document.body || at === sent.from;
      const lands = first !== undefined && to !== null && free && at !== to;
      setRefusals((was) => {
        const now = was?.opening === sent.opening ? was : undefined;
        return {
          opening: sent.opening,
          fields: { ...now?.fields, ...refusal.fields },
          failures: [
            ...(now?.failures ?? []),
            ...(refusal.rest === null
              ? []
              : [{ message, detail: refusal.rest }]),
          ],
          land: lands ? { field: first } : (now?.land ?? null),
          aloud: lands ? null : (first ?? now?.aloud ?? null),
        };
      });
    },
    [],
  );

  // Once the error is there: a screen reader reads it with the field's name as
  // the focus arrives.
  const land = shown?.land;
  useEffect(() => {
    if (land) boxes.current[land.field]?.focus();
  }, [land]);

  /** For the `ref` of the field's control. */
  const box = (name: F) => (control: HTMLElement | null) => {
    boxes.current[name] = control;
  };
  /** For the `error` of a `Field`: the server's own words, and only they. */
  const error = (name: F): ReactNode => {
    const words = shown?.fields[name];
    if (words === undefined) return undefined;
    return shown?.aloud === name ? <span role="alert">{words}</span> : words;
  };
  /**
   * For a control that stands in no `Field`: its ref, its mark and what
   * describes it, `rule` being the line under it that says what it takes.
   */
  const control = (name: F, rule?: string) => {
    const wrong = shown?.fields[name] !== undefined;
    const ids = [wrong && `${id}-${name}`, rule].filter(Boolean).join(" ");
    return {
      ref: box(name),
      "aria-invalid": wrong || undefined,
      "aria-describedby": ids || undefined,
    };
  };
  /** And the line that goes under it, null while nothing is wrong. */
  const errorLine = (name: F, className?: string) =>
    shown?.fields[name] === undefined ? null : (
      <FieldError id={`${id}-${name}`} className={className}>
        {error(name)}
      </FieldError>
    );
  /** An edit answers what was said of the field. */
  const edited = (name: F) =>
    setRefusals((was) => {
      if (was?.fields[name] === undefined) return was;
      const { [name]: _answered, ...rest } = was.fields;
      return { ...was, fields: rest as typeof was.fields };
    });
  /** The focus to the first field that is refused, if there is one. */
  const focusRefused = (): boolean => {
    const first = fields.find((name) => shown?.fields[name] !== undefined);
    if (first === undefined) return false;
    boxes.current[first]?.focus();
    return true;
  };

  return {
    sending,
    refuse,
    box,
    error,
    control,
    errorLine,
    edited,
    focusRefused,
    /** What is about no field, for over the buttons; null when nothing is. */
    failures:
      shown === undefined || shown.failures.length === 0
        ? null
        : shown.failures.map(({ message, detail }) => (
            <ActionFailure
              key={message}
              message={`${message}.`}
              detail={detail}
            />
          )),
  };
}

export type RefusedSave<F extends string> = ReturnType<
  typeof useRefusedSave<F>
>;
