// Shared between the entry card and the console confirmation form.
export const dispatchGames = [
  "LOL", "VAL", "CSGO", "NARAKA", "APEX", "OW", "DELTA", "DOTA", "COD", "CHAT",
];

export type DispatchDraft = { game: string; requirement: string };

export function validDispatchDraft(value: unknown): value is DispatchDraft {
  if (!value || typeof value !== "object") return false;
  const draft = value as Partial<DispatchDraft>;
  return typeof draft.game === "string" && dispatchGames.includes(draft.game)
    && typeof draft.requirement === "string" && draft.requirement.trim().length > 0
    && draft.requirement.length <= 500;
}
