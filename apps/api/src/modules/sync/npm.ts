import { z } from "zod";
import { read, SourceError, type FetchOptions } from "./fetch.js";

const Range = z.object({
  package: z.string(),
  downloads: z.array(z.object({ day: z.iso.date(), downloads: z.number().int().nonnegative() })),
});
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** npm's public download counts: one total per package per day. npm says nothing about who downloaded. */
export class Npm {
  constructor(private readonly o: FetchOptions & { baseUrl: string }) {}

  async downloads(name: string, from: Date, to: Date): Promise<{ name: string; days: { day: string; count: number }[] }> {
    // A scoped name keeps its @ and its slash in this API.
    const path = name.split("/").map(encodeURIComponent).join("/").replace("%40", "@");
    try {
      const r = await read("npm", `${this.o.baseUrl}/downloads/range/${iso(from)}:${iso(to)}/${path}`, Range, this.o);
      return { name: r.package, days: r.downloads.map((d) => ({ day: d.day, count: d.downloads })) };
    } catch (err) {
      if (err instanceof SourceError && err.kind === "gone") throw new SourceError("npm has no package with this name", "gone");
      throw err;
    }
  }
}
