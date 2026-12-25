/** Image limits shared by task screenshots and canvas images. No imports, so the browser can use them. */

/** Per file. Vercel caps a request body at 4.5 MB, so base64 JSON of 3 MB still fits. */
export const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;
/** All images together: `attachments.size` plus `canvas_assets.size`. */
export const MAX_TOTAL_ATTACHMENT_BYTES = 300 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_TASK = 20;
