/**
 * A file comes in one part, which goes to R2 as it arrives: R2 computes its digest, not this server, whose processor
 * time is 10 ms a request on the free plan. Below the 100 MB Cloudflare takes in one request.
 */
export const HOSTED_FILE_MAX = 64 * 1024 * 1024;
export const HOSTED_FILE_LIMIT = 95 * 1000 * 1000;

/**
 * A change takes three queries of D1, one that meets another four, and the free plan allows 50 in one request, in which
 * the server may have to start too (`cost.hosted.ts`, review M45-05). A page of 500 records
 * took about 7 of its 10 ms (`cpu.hosted.ts`).
 */
export const AT_ONCE = { changes: 8, page: 200 };
