/**
 * The group server's own messages, which reach a member's window as the server's refusal: each names a next step
 * (REQ-UX-06, B-70, Run 4 W10). Tested with the core's messages (`packages/core/src/service/messages.test.ts`).
 */
export const NOT_FOUND_MESSAGE = 'Not found: it may have been removed, or you may no longer have access to it. Synchronize again, or ask the group’s administrator.';
export const NO_SUCH_ADDRESS_MESSAGE = 'This server has no such address. Check the server address in ResearchBase, or update ResearchBase or the server.';
export const SERVER_ERROR_MESSAGE = 'The server could not complete the request. Try again later; if it persists, tell the group’s administrator.';
export const TOO_LARGE_MESSAGE = 'The request is too large for this server. Send fewer changes or a smaller file at once, or ask the group’s administrator to raise the limit.';
export const NO_ROOM_MESSAGE = 'The server has no room for this file. Ask the group’s administrator to remove files or raise the limit.';
