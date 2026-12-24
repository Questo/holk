import { describe, expect, it } from "vitest";
import { afterRead } from "./dom.js";

describe("afterRead", () => {
  it("tries its own button, the next Mark read, Next, then any control", () => {
    expect(afterRead("own")).toEqual([
      "own",
      '[data-act="read"]',
      "[data-pick]",
      "button, a[href], select",
    ]);
  });
});
