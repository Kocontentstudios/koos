import type { ReactElement } from "react";
import type { VideoAspect } from "@/lib/ai/video/types";
import { VIDEO_DIMENSIONS } from "@/lib/video/contract";
import type { EndCardLayout, HeadlineLayout, LogoBugLayout } from "./layout";

/**
 * The three overlay layers as satori trees. Every one is a full-frame,
 * transparent canvas at the video's size with its content placed
 * absolutely, so compose overlays each at 0,0 and makes no layout choice.
 */

export interface MarkArt {
  uri: string;
  /** The plate behind the mark, or null when it reads on its ground. */
  plate: string | null;
}

function Frame({
  aspect,
  children,
}: {
  aspect: VideoAspect;
  children: ReactElement | ReactElement[];
}) {
  const { width, height } = VIDEO_DIMENSIONS[aspect];
  return (
    <div
      style={{
        display: "flex",
        position: "relative",
        width,
        height,
        backgroundColor: "rgba(0, 0, 0, 0)",
      }}
    >
      {children}
    </div>
  );
}

function Mark({
  uri,
  width,
  height,
}: {
  uri: string;
  width: number;
  height: number;
}) {
  return (
    // biome-ignore lint/a11y/useAltText: satori renders to a raster, not the DOM
    <img
      src={uri}
      width={width}
      height={height}
      style={{ width, height, objectFit: "contain" }}
    />
  );
}

export function headlineLayer({
  aspect,
  layout,
  headline,
  panel,
  text,
  accent,
}: {
  aspect: VideoAspect;
  layout: HeadlineLayout;
  headline: string;
  /** rgba() of the panel at its AA alpha. */
  panel: string;
  text: string;
  accent: string;
}): ReactElement {
  const { panel: box } = layout;
  return (
    <Frame aspect={aspect}>
      <div
        style={{
          position: "absolute",
          display: "flex",
          flexDirection: "column",
          left: box.left,
          bottom: layout.bottom,
          width: box.width,
          padding: `${layout.padY}px ${layout.padX}px`,
          backgroundColor: panel,
          borderRadius: layout.radius,
        }}
      >
        <div
          style={{
            display: "flex",
            width: layout.barHeight * 12,
            height: layout.barHeight,
            marginBottom: layout.barGap,
            borderRadius: layout.barHeight,
            backgroundColor: accent,
          }}
        />
        <div
          style={{
            display: "flex",
            fontFamily: "Display",
            fontWeight: 700,
            fontSize: layout.fontSize,
            lineHeight: `${layout.lineHeight}px`,
            letterSpacing: -0.5,
            color: text,
          }}
        >
          {headline}
        </div>
      </div>
    </Frame>
  );
}

export function logoBugLayer({
  aspect,
  layout,
  mark,
}: {
  aspect: VideoAspect;
  layout: LogoBugLayout;
  mark: MarkArt;
}): ReactElement {
  const { plate, mark: box } = layout;
  return (
    <Frame aspect={aspect}>
      <div
        style={{
          position: "absolute",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          left: plate.left,
          top: plate.top,
          width: plate.width,
          height: plate.height,
          borderRadius: layout.radius,
          backgroundColor: mark.plate ?? "rgba(0, 0, 0, 0)",
        }}
      >
        <Mark uri={mark.uri} width={box.width} height={box.height} />
      </div>
    </Frame>
  );
}

export function endCardLayer({
  aspect,
  layout,
  panel,
  text,
  cta,
  ctaFill,
  ctaText,
  mark,
  brandName,
  contact,
}: {
  aspect: VideoAspect;
  layout: EndCardLayout;
  panel: string;
  text: string;
  cta: string;
  ctaFill: string;
  ctaText: string;
  mark: MarkArt | null;
  brandName: string;
  /** The line under the pill: the owner's end-card contact, already held
   *  to one line of it by the route and the job (plan/end-card-fit.ts). */
  contact: string | null;
}): ReactElement {
  const { content } = layout;
  const logo = layout.logo;
  const markPad = Math.round(layout.gap * 0.4);
  return (
    <Frame aspect={aspect}>
      <div
        style={{
          position: "absolute",
          display: "flex",
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
          backgroundColor: panel,
        }}
      />
      <div
        style={{
          position: "absolute",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          left: content.left,
          top: content.top,
          width: content.width,
          height: content.height,
        }}
      >
        {mark && logo ? (
          <div
            style={{
              display: "flex",
              padding: mark.plate ? markPad : 0,
              borderRadius: markPad,
              backgroundColor: mark.plate ?? "rgba(0, 0, 0, 0)",
              marginBottom: layout.gap,
            }}
          >
            <Mark uri={mark.uri} width={logo.width} height={logo.height} />
          </div>
        ) : (
          <div
            style={{
              display: "flex",
              textAlign: "center",
              fontFamily: "Display",
              fontWeight: 700,
              fontSize: layout.brandNameSize,
              lineHeight: 1.05,
              color: text,
              marginBottom: layout.gap,
            }}
          >
            {brandName}
          </div>
        )}
        <div
          style={{
            display: "flex",
            fontFamily: "Body",
            fontWeight: 600,
            fontSize: layout.ctaSize,
            color: ctaText,
            backgroundColor: ctaFill,
            padding: `${layout.ctaPadY}px ${layout.ctaPadX}px`,
            borderRadius: 999,
          }}
        >
          {cta}
        </div>
        {contact ? (
          <div
            style={{
              display: "flex",
              fontFamily: "Body",
              fontWeight: 400,
              fontSize: layout.urlSize,
              color: text,
              marginTop: Math.round(layout.gap * 0.6),
            }}
          >
            {contact}
          </div>
        ) : (
          <div style={{ display: "flex" }} />
        )}
      </div>
    </Frame>
  );
}
