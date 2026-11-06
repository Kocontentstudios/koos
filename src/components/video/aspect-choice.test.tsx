import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { VideoAspect } from "@/lib/ai/video/types";
import { AspectChoice } from "./aspect-choice";

function Harness() {
  const [aspect, setAspect] = useState<VideoAspect>("9:16");
  return <AspectChoice value={aspect} onChange={setAspect} />;
}

describe("AspectChoice", () => {
  it("is one group named by the question, moved with the arrow keys", async () => {
    render(<Harness />);
    expect(
      screen.getByRole("group", { name: "Where will you post it?" }),
    ).toBeInTheDocument();
    const reels = screen.getByRole("radio", { name: /Reels\/TikTok/ });
    await userEvent.click(reels);
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: /Feed/ })).toBeChecked();
    await userEvent.keyboard("{ArrowRight}");
    expect(
      screen.getByRole("radio", { name: /YouTube\/landscape/ }),
    ).toBeChecked();
  });

  it("names the ratio too, for owners who know it", () => {
    render(<Harness />);
    expect(screen.getByRole("radio", { name: /16:9/ })).toBeInTheDocument();
  });
});
