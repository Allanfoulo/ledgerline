// Enable only after the matching Convex functions and schema are deployed.
export const tradePrintsEnabled = import.meta.env.VITE_TRADE_PRINTS_ENABLED === 'true'
export const executionPlansEnabled = import.meta.env.VITE_EXECUTION_PLANS_ENABLED === 'true'
export const printReviewsEnabled = import.meta.env.VITE_PRINT_REVIEWS_ENABLED === 'true'
export const blindReplayDrillsEnabled = import.meta.env.VITE_BLIND_REPLAY_DRILLS_ENABLED === 'true'
export const aiReviewSummariesEnabled = import.meta.env.VITE_AI_REVIEW_SUMMARIES_ENABLED === 'true'
