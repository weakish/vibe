import { expect, test } from "@playwright/test";

test("takes a photo, flips it, uploads it, and downloads it once", async ({
  page,
}) => {
  let downloadsStarted = 0;
  page.on("download", () => {
    downloadsStarted += 1;
  });

  await page.goto("/");

  const capture = page.getByRole("button", { name: "Take photo" });
  await expect(capture).toBeVisible();
  await capture.click();

  const photo = page.getByRole("button", { name: "Share photo" });
  await expect(photo).toBeVisible({ timeout: 10_000 });

  const image = page.locator("#photo-image");
  await expect
    .poll(() => image.evaluate((element) => element.naturalWidth))
    .toBeGreaterThan(0);

  const uploadResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/photos",
  );

  await photo.click();
  const uploadResponse = await uploadResponsePromise;
  expect(uploadResponse.status()).toBe(201);

  const payload = await uploadResponse.json();
  expect(payload.downloadUrl).toMatch(
    /^http:\/\/127\.0\.0\.1:4173\/p\/[A-Za-z0-9_-]{32}$/,
  );

  await expect(page.locator("#card")).toHaveClass(/is-flipped/);
  await expect(page.locator("#qr-code")).toBeVisible();
  await expect(page.locator("#qr-code")).toHaveAttribute(
    "src",
    /^data:image\/svg\+xml;base64,/,
  );
  await expect(page.getByText("Scan to download")).toBeVisible();

  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  expect(downloadsStarted).toBe(0);

  const download = await page.request.get(payload.downloadUrl);
  expect(download.status()).toBe(200);
  expect(download.headers()["content-type"]).toContain("image/jpeg");
  expect(download.headers()["content-disposition"]).toContain("attachment");

  const bytes = await download.body();
  expect(bytes[0]).toBe(0xff);
  expect(bytes[1]).toBe(0xd8);
  expect(bytes[2]).toBe(0xff);

  const secondDownload = await page.request.get(payload.downloadUrl);
  expect(secondDownload.status()).toBe(410);
  expect(downloadsStarted).toBe(0);
});
