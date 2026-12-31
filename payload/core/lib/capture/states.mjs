import { BrowserError } from "../report/cdp.mjs";

const TAB = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 };

async function find(page, flag, selector) {
  const { root } = await page.send("DOM.getDocument", { depth: 0 });
  try {
    const { nodeId } = await page.send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector,
    });
    if (nodeId > 0) return nodeId;
  } catch (error) {
    if (error.kind !== "refused") throw error;
  }
  throw new BrowserError("state", `no element matches ${flag} ${selector}`);
}

async function onElement(flag, selector, action) {
  try {
    return await action();
  } catch (error) {
    if (error.kind !== "refused") throw error;
    throw new BrowserError(
      "state",
      `${flag} ${selector}: the element is hidden or cannot take it`,
    );
  }
}

async function focus(page, selector) {
  const nodeId = await find(page, "--focus", selector);
  for (const type of ["rawKeyDown", "keyUp"]) {
    await page.send("Input.dispatchKeyEvent", { type, ...TAB });
  }
  await onElement("--focus", selector, () =>
    page.send("DOM.focus", { nodeId }),
  );
}

async function hover(page, selector) {
  const nodeId = await find(page, "--hover", selector);
  const [x, y] = await onElement("--hover", selector, async () => {
    await page.send("DOM.scrollIntoViewIfNeeded", { nodeId });
    const { quads } = await page.send("DOM.getContentQuads", { nodeId });
    const [quad] = quads;
    if (quad === undefined) {
      throw new BrowserError("refused", "no box");
    }
    return [0, 1].map(
      (axis) =>
        (quad[axis] + quad[axis + 2] + quad[axis + 4] + quad[axis + 6]) / 4,
    );
  });
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
}

const STATES = { focus, hover };

export async function applyStates(client, page, wanted, settleMs) {
  const asked = Object.entries(STATES).filter(
    ([name]) => wanted[name] !== undefined,
  );
  if (asked.length === 0) return;
  for (const [name, apply] of asked) await apply(page, wanted[name]);
  await client.delay(settleMs);
}
