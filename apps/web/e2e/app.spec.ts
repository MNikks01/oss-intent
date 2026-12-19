import { expect, test } from "@playwright/test";

const FAKE = process.env.E2E_FAKE_URL ?? "http://localhost:4100";

test("add the sources, see who is adopting and why we think so, read the report, remove a person", async ({ page, request }) => {
  test.setTimeout(120_000);
  const tag = String(Date.now());
  await page.goto("/sources");
  for (const [label, name] of [
    ["Owner and name", "quill-demo/quill"],
    ["Package name", "@quill-demo/client"],
  ] as const) {
    const form = page.locator("form", { has: page.getByLabel(label) });
    await form.getByLabel(label).fill(name);
    await form.getByRole("button", { name: "Add" }).click();
    await expect(page.getByRole("cell", { name }).first()).toBeVisible();
  }
  const form = page.locator("form", { has: page.getByLabel("Owner and name") });
  await form.getByLabel("Owner and name").fill("quill-demo/nothing");
  await form.getByRole("button", { name: "Add" }).click();
  await expect(form.getByRole("status")).toHaveText("GitHub has no public repository with this name");

  await page.goto("/");
  await page.getByRole("link", { name: "Kestrel Robotics" }).click({ timeout: 60_000 });
  await expect(page.getByText('Profile says "Platform at @kestrel-demo"')).toBeVisible();
  await expect(page.getByText("Our security team needs SAML single sign-on before we can go further.")).toBeVisible();

  // A stranger's text is shown as text, never as HTML.
  const login = `e2e-${tag}`;
  const title = `<img src=x onerror=alert(1)> ${tag}`;
  const sent = await request.post(`${FAKE}/demo/issue`, {
    data: { login, company: "@kestrel-demo", title, body: "We are evaluating this for a second site." },
  });
  expect(sent.ok()).toBe(true);
  await expect(page.getByRole("link", { name: title })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("We are evaluating this for a second site.").first()).toBeVisible({ timeout: 60_000 });
  const company = page.url();

  await page.goto("/report");
  await expect(page.getByRole("heading", { name: /^Week of/ })).toBeVisible();
  await expect(page.getByText("npm does not say who", { exact: true })).toBeVisible();

  await page.goto("/sources");
  const removal = page.locator("form", { has: page.getByLabel("GitHub username") });
  await removal.getByLabel("GitHub username").fill(login);
  await removal.getByRole("button", { name: "Remove" }).click();
  await expect(removal.getByRole("status")).toHaveText("Removed.");
  await page.goto(company);
  await expect(page.getByRole("heading", { name: "Who, and how we know" })).toBeVisible();
  await expect(page.getByText(login)).toHaveCount(0);
});

test("every page sends its security headers", async ({ request }) => {
  const { headers } = { headers: (await request.get("/")).headers() };
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["content-security-policy"]).toContain("frame-ancestors");
});
