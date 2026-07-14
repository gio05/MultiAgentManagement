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
import { loadFont as loadFontBold } from "@remotion/google-fonts/Inter";

const { fontFamily } = loadFont("normal", {
  weights: ["400", "600", "800"],
  subsets: ["latin"],
});

// ─── Colors ──────────────────────────────────────────────────────────────
const BG = "#0a0f1a";
const BLUE = "#3b82f6";
const GREEN = "#10b981";
const PURPLE = "#8b5cf6";
const WHITE = "#f8fafc";
const SLATE = "#94a3b8";

// ─── Shared Styles ───────────────────────────────────────────────────────
const container: React.CSSProperties = {
  backgroundColor: BG,
  fontFamily,
  color: WHITE,
  width: "100%",
  height: "100%",
  display: "flex",
  flexDirection: "column",
  justifyContent: "center",
  alignItems: "center",
  overflow: "hidden",
};

// ─── FadeIn Component ────────────────────────────────────────────────────
const FadeIn: React.FC<{
  children: React.ReactNode;
  from?: number;
  duration?: number;
  style?: React.CSSProperties;
  delay?: number;
}> = ({ children, from = 0, duration = 30, style, delay = 0 }) => {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame - from - delay, [0, duration], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.bezier(0.16, 1, 0.3, 1),
  });
  const translateY = interpolate(
    frame - from - delay,
    [0, duration],
    [30, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: Easing.bezier(0.16, 1, 0.3, 1),
    }
  );

  return (
    <div style={{ opacity, transform: `translateY(${translateY}px)`, ...style }}>
      {children}
    </div>
  );
};

// ─── Feature Badge ────────────────────────────────────────────────────────
const FeatureBadge: React.FC<{
  icon: string;
  label: string;
  color: string;
  startFrame: number;
}> = ({ icon, label, color, startFrame }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const scale = spring({
    frame: frame - startFrame,
    fps,
    config: { damping: 12, stiffness: 200 },
  });

  const opacity = interpolate(frame - startFrame, [0, 15], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        opacity,
        transform: `scale(${scale})`,
        backgroundColor: `${color}15`,
        border: `2px solid ${color}40`,
        borderRadius: 12,
        padding: "12px 20px",
      }}
    >
      <span style={{ fontSize: 28 }}>{icon}</span>
      <span style={{ fontSize: 22, fontWeight: 600, color }}>{label}</span>
    </div>
  );
};

// ─── Scene Components ─────────────────────────────────────────────────────

export const SceneHero: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  return (
    <AbsoluteFill style={container}>
      {/* Gradient orbs */}
      <div
        style={{
          position: "absolute",
          width: 400,
          height: 400,
          borderRadius: "50%",
          background: `radial-gradient(circle, ${BLUE}30, transparent 70%)`,
          top: "10%",
          left: "10%",
          opacity: interpolate(frame, [0, fps * 2], [0, 0.6], {
            extrapolateRight: "clamp",
          }),
        }}
      />
      <div
        style={{
          position: "absolute",
          width: 300,
          height: 300,
          borderRadius: "50%",
          background: `radial-gradient(circle, ${PURPLE}30, transparent 70%)`,
          bottom: "15%",
          right: "10%",
          opacity: interpolate(frame, [0, fps * 2], [0, 0.5], {
            extrapolateRight: "clamp",
          }),
        }}
      />

      {/* Logo/Icon */}
      <FadeIn from={0} duration={20}>
        <div
          style={{
            width: 80,
            height: 80,
            borderRadius: 20,
            background: `linear-gradient(135deg, ${BLUE}, ${PURPLE})`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 40,
            marginBottom: 24,
          }}
        >
          ⚡
        </div>
      </FadeIn>

      {/* Title */}
      <FadeIn from={10} duration={25}>
        <h1
          style={{
            fontSize: 72,
            fontWeight: 800,
            lineHeight: 1.1,
            margin: 0,
            textAlign: "center",
            background: `linear-gradient(135deg, ${WHITE}, ${BLUE})`,
            WebkitBackgroundClip: "text",
            WebkitTextFillColor: "transparent",
          }}
        >
          Kuan AI
          <br />
          Management
        </h1>
      </FadeIn>

      {/* Subtitle */}
      <FadeIn from={25} duration={25}>
        <p
          style={{
            fontSize: 24,
            color: SLATE,
            marginTop: 16,
            fontWeight: 400,
            textAlign: "center",
          }}
        >
          Automate your content pipeline with AI agents
        </p>
      </FadeIn>
    </AbsoluteFill>
  );
};

export const SceneFeatures: React.FC = () => {
  const frame = useCurrentFrame();

  const features = [
    { icon: "🤖", label: "AI Agent Teams", color: BLUE },
    { icon: "📅", label: "Cron Pipelines", color: GREEN },
    { icon: "🔄", label: "Auto-Retry & Recovery", color: PURPLE },
    { icon: "📊", label: "Live Dashboard", color: BLUE },
    { icon: "🔗", label: "MCP Integrations", color: GREEN },
    { icon: "🛡️", label: "Anti-Hallucination", color: PURPLE },
  ];

  return (
    <AbsoluteFill style={container}>
      <FadeIn from={0} duration={20}>
        <h2
          style={{
            fontSize: 48,
            fontWeight: 800,
            marginBottom: 40,
            textAlign: "center",
          }}
        >
          Everything you need
        </h2>
      </FadeIn>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 16,
          padding: "0 60px",
        }}
      >
        {features.map((f, i) => (
          <FeatureBadge
            key={f.label}
            {...f}
            startFrame={15 + i * 8}
          />
        ))}
      </div>
    </AbsoluteFill>
  );
};

export const ScenePipeline: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const steps = [
    { label: "Input", icon: "📝", color: BLUE },
    { label: "Plan", icon: "🧠", color: PURPLE },
    { label: "Execute", icon: "⚡", color: GREEN },
    { label: "Publish", icon: "🚀", color: "#f59e0b" },
  ];

  return (
    <AbsoluteFill style={container}>
      <FadeIn from={0} duration={20}>
        <h2
          style={{
            fontSize: 42,
            fontWeight: 800,
            marginBottom: 50,
            textAlign: "center",
          }}
        >
         from idea to published
        </h2>
      </FadeIn>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 20,
          padding: "0 40px",
        }}
      >
        {steps.map((step, i) => {
          const progress = interpolate(
            frame - 20 - i * 15,
            [0, 25],
            [0, 1],
            {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: Easing.bezier(0.16, 1, 0.3, 1),
            }
          );

          return (
            <React.Fragment key={step.label}>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 12,
                  opacity: progress,
                  transform: `scale(${progress}) translateY(${interpolate(
                    progress,
                    [0, 1],
                    [20, 0]
                  )}px)`,
                }}
              >
                <div
                  style={{
                    width: 80,
                    height: 80,
                    borderRadius: 16,
                    background: `${step.color}20`,
                    border: `2px solid ${step.color}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 36,
                  }}
                >
                  {step.icon}
                </div>
                <span
                  style={{
                    fontSize: 18,
                    fontWeight: 600,
                    color: step.color,
                  }}
                >
                  {step.label}
                </span>
              </div>
              {i < steps.length - 1 && (
                <div
                  style={{
                    fontSize: 28,
                    color: SLATE,
                    opacity: progress,
                  }}
                >
                  →
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

export const SceneCTA: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const pulse = interpolate(frame, [0, fps * 2], [0.95, 1.05], {
    extrapolateRight: "clamp",
    extrapolateLeft: "clamp",
  });

  return (
    <AbsoluteFill style={container}>
      {/* Background orb */}
      <div
        style={{
          position: "absolute",
          width: 500,
          height: 500,
          borderRadius: "50%",
          background: `radial-gradient(circle, ${BLUE}20, transparent 70%)`,
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          opacity: 0.8,
        }}
      />

      <FadeIn from={0} duration={25}>
        <h2
          style={{
            fontSize: 56,
            fontWeight: 800,
            textAlign: "center",
            marginBottom: 16,
            lineHeight: 1.2,
          }}
        >
          Start automating
          <br />
          <span
            style={{
              background: `linear-gradient(135deg, ${BLUE}, ${GREEN})`,
              WebkitBackgroundClip: "text",
              WebkitTextFillColor: "transparent",
            }}
          >
            today
          </span>
        </h2>
      </FadeIn>

      <FadeIn from={15} duration={25}>
        <p
          style={{
            fontSize: 24,
            color: SLATE,
            marginBottom: 40,
            textAlign: "center",
          }}
        >
          Define your pipeline. Let AI do the rest.
        </p>
      </FadeIn>

      <FadeIn from={25} duration={20}>
        <div
          style={{
            padding: "16px 48px",
            borderRadius: 16,
            background: `linear-gradient(135deg, ${BLUE}, ${PURPLE})`,
            fontSize: 28,
            fontWeight: 700,
            transform: `scale(${pulse})`,
            cursor: "pointer",
          }}
        >
          Get Started →
        </div>
      </FadeIn>
    </AbsoluteFill>
  );
};

// ─── Main Composition ────────────────────────────────────────────────────

export const KuanPromo: React.FC = () => {
  const { fps } = useVideoConfig();

  return (
    <Series>
      <Series.Sequence durationInFrames={fps * 4}>
        <SceneHero />
      </Series.Sequence>
      <Series.Sequence durationInFrames={fps * 4}>
        <SceneFeatures />
      </Series.Sequence>
      <Series.Sequence durationInFrames={fps * 4}>
        <ScenePipeline />
      </Series.Sequence>
      <Series.Sequence durationInFrames={fps * 3}>
        <SceneCTA />
      </Series.Sequence>
    </Series>
  );
};