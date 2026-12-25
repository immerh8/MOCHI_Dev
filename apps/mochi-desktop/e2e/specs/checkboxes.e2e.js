// Item check boxes (owner request 2026-12-25), on the real app: none until the setting is on, then
// ticking selects entries one by one, and the header's box selects all and none.
import { $, $$, expect } from "@wdio/globals";
import { closeTool, openTool } from "./_ui.js";

const selected = () =>
  browser.execute(() => document.querySelectorAll('[data-testid="entry"][aria-pressed="true"]').length);
const waitSelected = (n) =>
  browser.waitUntil(async () => (await selected()) === n, { timeoutMsg: `not ${n} entries selected` });

async function setCheckboxes(on) {
  await openTool("start-settings");
  await $('[data-testid="settings-tab-general"]').click();
  const toggle = $('[data-testid="checkboxes-switch"]');
  await toggle.waitForDisplayed();
  if ((await toggle.isSelected()) !== on) await toggle.click();
  await closeTool();
}

describe("item check boxes", () => {
  after(() => setCheckboxes(false));

  it("are off until turned on, then tick entries one by one or all at once", async () => {
    await $('[data-testid="open-archive"]').click();
    await $('[data-testid="entry"]').waitForExist({ timeout: 60_000 });
    await expect($(".row-check")).not.toBeExisting();

    await setCheckboxes(true);
    const boxes = await $$(".row-check");
    const total = await boxes.length;
    expect(total).toBeGreaterThan(1);
    await boxes[0].click();
    await waitSelected(1);
    await boxes[1].click();
    await waitSelected(2);
    await boxes[0].click();
    await waitSelected(1);

    await $('[data-testid="select-all"]').click();
    await waitSelected(total);
    await $('[data-testid="select-all"]').click();
    await waitSelected(0);
  });
});
