import React from "react";
import {
  useCurrentFrame,
  useVideoConfig,
  interpolate,
  Easing,
  AbsoluteFill,
  Sequence,
  Series,
  spring,
} from "remotion";
import { loadFont } from "@remotion/google-fonts/Inter";

const { fontFamily } = loadFont("normal", {
  weights: ["400", "600", "800"],
  subsets: ["latin"],
});

// ─── Props ──────────────────────────────────────────────────────────────
type PipelineSummaryProps = {
  title: string;
  items: Array<{ label: string; value: string }>;
  accentColor: string;
};

// ─── Defaults ────────────────────────────────────────────────────────────
const BG = "#0a0f1a";
const WHITE = "#f8fafc";
const SLATE = "#94a3b8";

// ─── FadeIn Helper ───────────────────────────────────────────────────────
const FadeIn: React.FC<{
  children: React.ReactNode;
  from?: number;
  duration?: number;
  style?: React.CSSProperties;
}> = ({ children, from = 0, duration = 25, style }) => {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame - from, [0, duration], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.bezier(0.16, 1, 0.3, 1),
  });
  const translateY = interpolate(frame - from, [0, duration], [30, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.bezier(0.16, 1, 0.3, 1),
  });

  return (
    <div style={{ opacity, transform: `translateY(${translateY}px)`, ...style }}>
      {children}
    </div>
  );
};

// ─── Scene: Title Card ──────────────────────────────────────────────────
const SceneTitle: React.FC<{ title: string; accentColor: string }> = ({
  title,
  accentColor,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Decorative orb
  const orbScale = interpolate(frame, [0, fps * 2], [0, 1], {
    extrapolateRight: "clamp",
    extrapolateLeft: "clamp",
    easing: Easing.bezier(0.16, 1, 0.3, 1),
  });

  return (
    <AbsoluteFill
      style={{
        backgroundColor: BG,
        fontFamily,
        color: WHITE,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: "center",
        overflow: "hidden",
      }}
    >
      {/* Accent orb */}
      <div
        style={{
          position: "absolute",
          width: 400,
          height: 400,
          borderRadius: "50%",
          background: `radial-gradient(circle, ${accentColor}25, transparent 70%)`,
          top: "10%",
          left: "10%",
          transform: `scale(${orbScale})`,
        }}
      />

      {/* Accent bar */}
      <FadeIn from={0} duration={20}>
        <div
          style={{
            width: 80,
            height: 6,
            borderRadius: 3,
            background: accentColor,
            marginBottom: 24,
          }}
        />
      </FadeIn>

      {/* Title */}
      <FadeIn from={8} duration={25}>
        <h1
          style={{
            fontSize: 64,
            fontWeight: 800,
            lineHeight: 1.15,
            margin: 0,
            textAlign: "center",
            padding: "0 60px",
          }}
        >
          {title}
        </h1>
      </FadeIn>

      {/* Subtitle line */}
      <FadeIn from={20} duration={20}>
        <p
          style={{
            fontSize: 20,
            color: SLATE,
            marginTop: 20,
            fontWeight: 400,
            textAlign: "center",
          }}
        >
          Pipeline Summary
        </p>
      </FadeIn>
    </AbsoluteFill>
  );
};

// ─── Scene: Items ───────────────────────────────────────────────────────
const SceneItems: React.FC<{
  items: Array<{ label: string; value: string }>;
  accentColor: string;
}> = ({ items, accentColor }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Show up to 6 items max to avoid overcrowding
  const displayItems = items.slice(0, 6);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: BG,
        fontFamily,
        color: WHITE,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: "center",
        overflow: "hidden",
        padding: "40px 60px",
      }}
    >
      {/* Section heading */}
      <FadeIn from={0} duration={20}>
        <h2
          style={{
            fontSize: 36,
            fontWeight: 800,
            marginBottom: 40,
            textAlign: "center",
          }}
        >
          Key Metrics
        </h2>
      </FadeIn>

      {/* Items grid */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: displayItems.length <= 4 ? "1fr 1fr" : "1fr 1fr 1fr",
          gap: 20,
          width: "100%",
          maxWidth: 900,
        }}
      >
        {displayItems.map((item, i) => {
          const scale = spring({
            frame: frame - 10 - i * 6,
            fps,
            config: { damping: 14, stiffness: 200 },
          });
          const opacity = interpolate(frame - 10 - i * 6, [0, 15], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          });

          return (
            <div
              key={item.label}
              style={{
                opacity,
                transform: `scale(${scale})`,
                backgroundColor: `${accentColor}10`,
                border: `2px solid ${accentColor}30`,
                borderRadius: 16,
                padding: "20px 24px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <span style={{ fontSize: 14, color: SLATE, fontWeight: 400 }}>
                {item.label}
              </span>
              <span style={{ fontSize: 32, fontWeight: 800, color: accentColor }}>
                {item.value}
              </span>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

// ─── Scene: Closing CTA ─────────────────────────────────────────────────
const SceneCTA: React.FC<{ accentColor: string }> = ({ accentColor }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Subtle pulse on the CTA badge
  const pulse = interpolate(frame, [0, fps * 2], [0.97, 1.03], {
    extrapolateRight: "clamp",
    extrapolateLeft: "clamp",
  });

  return (
    <AbsoluteFill
      style={{
        backgroundColor: BG,
        fontFamily,
        color: WHITE,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: "center",
        overflow: "hidden",
      }}
    >
      {/* Background orb */}
      <div
        style={{
          position: "absolute",
          width: 500,
          height: 500,
          borderRadius: "50%",
          background: `radial-gradient(circle, ${accentColor}15, transparent 70%)`,
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
        }}
      />

      <FadeIn from={0} duration={25}>
        <h2
          style={{
            fontSize: 48,
            fontWeight: 800,
            textAlign: "center",
            marginBottom: 16,
            lineHeight: 1.2,
          }}
        >
          Generated by
          <br />
          <span
            style={{
              background: `linear-gradient(135deg, ${accentColor}, #3b82f6)`,
              WebkitBackgroundClip: "text",
              WebkitTextFillColor: "transparent",
            }}
          >
            Kuan AI
          </span>
        </h2>
      </FadeIn>

      <FadeIn from={12} duration={20}>
        <p style={{ fontSize: 20, color: SLATE, marginBottom: 36, textAlign: "center" }}>
          Automated pipeline intelligence
        </p>
      </FadeIn>

      <FadeIn from={20} duration={20}>
        <div
          style={{
            padding: "14px 40px",
            borderRadius: 14,
            background: `linear-gradient(135deg, ${accentColor}, #3b82f6)`,
            fontSize: 22,
            fontWeight: 700,
            transform: `scale(${pulse})`,
          }}
        >
          View Dashboard →
        </div>
      </FadeIn>
    </AbsoluteFill>
  );
};

// ─── Main Composition ──────────────────────────────────────────────────
export const PipelineSummary: React.FC<PipelineSummaryProps> = ({
  title,
  items,
  accentColor,
}) => {
  const { fps } = useVideoConfig();

  // Safe defaults for missing data
  const safeTitle = title || "Pipeline Report";
  const safeItems = items && items.length > 0 ? items : [{ label: "Status", value: "✓ OK" }];
  const safeColor = accentColor || "#3b82f6";

  return (
    <Series>
      <Series.Sequence durationInFrames={fps * 4}>
        <Sequence premountFor={fps}>
          <SceneTitle title={safeTitle} accentColor={safeColor} />
        </Sequence>
      </Series.Sequence>
      <Series.Sequence durationInFrames={fps * 5}>
        <Sequence premountFor={fps}>
          <SceneItems items={safeItems} accentColor={safeColor} />
        </Sequence>
      </Series.Sequence>
      <Series.Sequence durationInFrames={fps * 3}>
        <Sequence premountFor={fps}>
          <SceneCTA accentColor={safeColor} />
        </Sequence>
      </Series.Sequence>
    </Series>
  );
};
