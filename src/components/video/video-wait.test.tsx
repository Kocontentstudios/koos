import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VideoWait } from "./video-wait";

afterEach(() => vi.useRealTimers());

describe("VideoWait", () => {
  it("keeps the clock out of the status region so it is not read every second", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    render(
      <VideoWait
        kind="product"
        aspect="9:16"
        stage="submitted"
        startedAt={28_000}
      />,
    );
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(/^Filming your product…$/);
    expect(screen.getByText(/1:12 so far/)).not.toBe(status);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByText(/1:15 so far/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      /^Filming your product…$/,
    );
  });

  it("marks where the job is on the step strip", () => {
    render(
      <VideoWait
        kind="product"
        aspect="1:1"
        stage="composing"
        startedAt={0}
        now={0}
      />,
    );
    expect(screen.getByText("Brand").closest("li")).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(screen.getAllByText("(done)")).toHaveLength(2);
  });

  it("gives a slideshow no filming step", () => {
    render(
      <VideoWait
        kind="slideshow"
        aspect="4:5"
        stage="composing"
        startedAt={0}
        now={0}
      />,
    );
    expect(screen.queryByText("Film")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Putting your slides in motion…",
    );
  });

  it("holds the frame's shape with a skeleton, never a spinner", () => {
    const { container } = render(
      <VideoWait
        kind="product"
        aspect="16:9"
        stage={null}
        startedAt={0}
        now={0}
      />,
    );
    const box = container.querySelector("[data-slot=skeleton]")
      ?.parentElement as HTMLElement;
    expect(box.style.aspectRatio).toBe("1920 / 1080");
    expect(container.querySelector(".animate-spin")).toBeNull();
  });
});
