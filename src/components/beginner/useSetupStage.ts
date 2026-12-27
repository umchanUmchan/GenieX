import { setupStage, type SetupStage } from "../../lib/beginner";
import { modelsForTarget } from "../../lib/storeLogic";
import { useStudioStore } from "../../stores/useStudioStore";

export function useSetupStage(): SetupStage {
  return useStudioStore((s) =>
    // The simulator needs neither an engine nor a model.
    s.backendMode === "mock"
      ? "ready"
      : setupStage({
          runtime: s.runtime,
          target: s.target,
          catalogLoaded: s.catalogLoaded,
          offered: modelsForTarget(s.models, s.target),
        }),
  );
}
