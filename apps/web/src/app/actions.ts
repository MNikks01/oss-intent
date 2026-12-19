"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { apiDelete, apiPost, Id } from "@/lib/api";

export type FormState = { error: string | null; done: number; message?: string };

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};

const Kind = z.enum(["github", "npm"]);
export async function addSource(prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPost("/v1/sources", { kind: Kind.parse(form.get("kind")), name: field(form, "name") });
  if (!res.ok) return { ...prev, error: res.error };
  revalidatePath("/sources");
  return { error: null, done: prev.done + 1, message: "Added. The first sync has started." };
}

export async function syncSource(form: FormData): Promise<void> {
  await apiPost(`/v1/sources/${Id.parse(form.get("id"))}/sync`, {});
  revalidatePath("/sources");
}

export async function deleteSource(form: FormData): Promise<void> {
  await apiDelete(`/v1/sources/${Id.parse(form.get("id"))}`);
  revalidatePath("/sources");
  redirect("/sources");
}

export async function removePerson(prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPost("/v1/removals", { login: field(form, "login") });
  return res.ok ? { error: null, done: prev.done + 1, message: "Removed." } : { ...prev, error: res.error };
}
