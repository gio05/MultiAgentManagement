import React from "react";
import { Composition } from "remotion";
import { KuanPromo } from "./Composition";
import { PipelineSummary } from "./templates/PipelineSummary";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="KuanPromo"
        component={KuanPromo}
        durationInFrames={450}
        fps={30}
        width={1280}
        height={720}
      />
      <Composition
        id="PipelineSummary"
        component={PipelineSummary}
        durationInFrames={360}
        fps={30}
        width={1280}
        height={720}
        defaultProps={{
          title: "Weekly Pipeline Report",
          items: [
            { label: "Tasks Completed", value: "142" },
            { label: "Success Rate", value: "97.2%" },
            { label: "Avg. Duration", value: "3.2s" },
            { label: "Active Agents", value: "8" },
          ],
          accentColor: "#3b82f6",
        }}
      />
    </>
  );
};