// Separate ports and fresh in-memory data preserve other running previews.
process.env.SIFT_PREVIEW_PORT = "3192";
process.env.SIFT_PREVIEW_DB_PORT = "55572";
process.env.SIFT_CHANGE_REVIEW_FIXTURES = "1";
await import("./auth-preview.mjs");
