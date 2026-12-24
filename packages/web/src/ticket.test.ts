import { describe, expect, it } from "vitest";
import { previewHtml, ticketIn } from "./ticket.js";

describe("ticketIn", () => {
  it.each([
    ["HAV-\\d+", "feature/HAV-212-tide", "HAV-212"],
    ["\\d*", "fix/42", "42"],
    ["HAV-\\d+", "main", null],
    ["", "main", null],
    ["(", "main", null],
  ])("reads %j in %j", (pattern, branch, ticket) => {
    expect(ticketIn(pattern, branch)).toBe(ticket);
  });
});

describe("previewHtml", () => {
  it("covers up to 3 distinct branches", () => {
    const { text } = previewHtml("A-\\d", ["A-1", "A-1", "<b>", "A-3", "A-4"]);
    expect(text).toBe(
      "A-1 <b>A-1</b><br>&#60;b&#62; <b>No ticket</b><br>A-3 <b>A-3</b>",
    );
  });

  it("says when there is no branch", () => {
    expect(previewHtml("A", []).text).toBe("No branches to test it on yet.");
  });

  it("says when the pattern does not compile", () => {
    expect(previewHtml("(", ["main"]).text).toBe("This pattern is not valid.");
  });
});
