import { beginnerText, type BeginnerText } from "../../lib/beginnerText";
import { useStudioStore } from "../../stores/useStudioStore";

export function useBeginnerText(): BeginnerText {
  return beginnerText(useStudioStore((s) => s.language));
}
