"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, type ReactNode } from "react";
import { box, button, input } from "@/lib/styles";
import { addSource, removePerson, type FormState } from "./actions";

const initial: FormState = { error: null, done: 0 };
const Field = ({ name, children }: { name: string; children: ReactNode }) => (
  <label className="flex flex-col gap-1 text-sm">
    {name}
    {children}
  </label>
);
function Submit({ pending, state, children }: { pending: boolean; state: FormState; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button disabled={pending} className={button}>
        {pending ? "Saving…" : children}
      </button>
      <p role="status" className={`text-sm ${state.error ? "text-red-700 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}`}>
        {state.error ?? state.message}
      </p>
    </div>
  );
}

/** Reloads the server-rendered page on an interval, so new activity shows up by itself. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

export function SourceForm({
  kind,
  name,
  label,
  placeholder,
  help,
}: {
  kind: "github" | "npm";
  name: string;
  label: string;
  placeholder: string;
  help: string;
}) {
  const [state, action, pending] = useActionState(addSource, initial);
  return (
    <form action={action} className={box}>
      <h2 className="text-lg font-semibold">{name}</h2>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{help}</p>
      <input type="hidden" name="kind" value={kind} />
      <Field name={label}>
        <input name="name" required maxLength={214} placeholder={placeholder} autoCapitalize="off" spellCheck={false} className={input} />
      </Field>
      <Submit pending={pending} state={state}>
        Add
      </Submit>
    </form>
  );
}

export function RemovalForm() {
  const [state, action, pending] = useActionState(removePerson, initial);
  return (
    <form action={action} className={box}>
      <h2 className="text-lg font-semibold">Remove a person</h2>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Deletes what is stored about someone who asks, and never stores them again. Only hashes of their username and id are kept, to
        recognise them.
      </p>
      <Field name="GitHub username">
        <input name="login" required maxLength={39} autoCapitalize="off" autoComplete="off" spellCheck={false} className={input} />
      </Field>
      <Submit pending={pending} state={state}>
        Remove
      </Submit>
    </form>
  );
}
