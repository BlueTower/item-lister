import { describe, expect, it } from "vitest";
import { cleanGeneratedDescription } from "@/lib/description";
import { analysisRequestText } from "@/lib/services/analyze";
import { ANALYSIS_PROMPT } from "@/lib/prompts";

describe("descriptions are written as the seller", () => {
  it("drops third-person attributions to the seller", () => {
    expect(
      cleanGeneratedDescription(
        "AKG K99 headphones. Per the seller, works great and was used a handful of times. Shows light use.",
      ),
    ).toBe(
      "AKG K99 headphones. Works great and was used a handful of times. Shows light use.",
    );
    expect(
      cleanGeneratedDescription(
        "Seller states: Works great used a handful of times.",
      ),
    ).toBe("Works great used a handful of times.");
    expect(
      cleanGeneratedDescription(
        "Seller states \"Brand new never opened boxes.\" Both boxes are sealed.",
      ),
    ).toBe("Brand new never opened boxes. Both boxes are sealed.");
    expect(
      cleanGeneratedDescription(
        "According to the seller, the battery holds a charge.",
      ),
    ).toBe("The battery holds a charge.");
    expect(
      cleanGeneratedDescription("The seller notes that it was tested."),
    ).toBe("It was tested.");
  });
  it("leaves ordinary text alone", () => {
    const text = "Sold by a smoke-free home. Includes the original box.";
    expect(cleanGeneratedDescription(text)).toBe(text);
  });
  it("tells the model to write in the seller's voice", () => {
    expect(ANALYSIS_PROMPT).toContain("in the seller's own voice");
    expect(analysisRequestText("works great")).toContain('no "per the seller"');
  });
});
