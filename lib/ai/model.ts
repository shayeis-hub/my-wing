export const AI_MODEL = "claude-sonnet-5-5";
export const AI_MAX_TOKENS = 2048;

// Thinking cannot be disabled on this model; low effort keeps it from consuming the token budget.
export const LOW_EFFORT = { output_config: { effort: "low" } } as const;
