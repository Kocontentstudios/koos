import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { videoRow } from "./fixtures";
import { VideoResult } from "./video-player";

describe("VideoResult", () => {
  it("keeps the clip's shape, capped so its controls stay on screen", () => {
    render(<VideoResult video={videoRow()} />);
    const frame = document.querySelector("video")?.parentElement as HTMLElement;
    expect(frame.style.aspectRatio).toBe("1080 / 1920");
    expect(frame.style.maxHeight).toBe("min(70vh, 640px)");
  });

  it("says when the clip will not play and points at the download", () => {
    render(<VideoResult video={videoRow()} />);
    fireEvent.error(document.querySelector("video") as HTMLVideoElement);
    expect(
      screen.getByText("This video would not play here."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /download mp4/i }),
    ).toBeInTheDocument();
  });

  it("says whether there is sound", () => {
    const { rerender } = render(<VideoResult video={videoRow()} />);
    expect(screen.getByText(/With sound/)).toBeInTheDocument();
    rerender(<VideoResult video={videoRow({ hasAudio: false })} />);
    expect(screen.getByText(/No sound/)).toBeInTheDocument();
  });

  it("offers a re-roll only for a clip that may have changed the product", async () => {
    const again = vi.fn();
    const { rerender } = render(
      <VideoResult video={videoRow()} onMakeAnother={again} />,
    );
    expect(screen.queryByRole("button", { name: "Make another" })).toBeNull();
    rerender(
      <VideoResult
        video={videoRow({ fidelity: "suspect" })}
        onMakeAnother={again}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Make another" }));
    expect(again).toHaveBeenCalled();
  });

  it("names a slideshow as one", () => {
    render(
      <VideoResult
        video={videoRow({
          kind: "slideshow",
          aspect: "4:5",
          width: 1080,
          height: 1350,
          headline: null,
          hasAudio: false,
        })}
      />,
    );
    expect(screen.getByText("Your slideshow")).toBeInTheDocument();
    expect(screen.getByText("Slideshow")).toBeInTheDocument();
  });
});
