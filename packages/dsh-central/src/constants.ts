/**
 * The numbers §5.2 fixes for every node, in one place.
 *
 * They are constants, not configuration: the node plugin builds its heartbeat
 * timer and its "offline" hint from what the center answers, so a center that
 * could change them per deployment would make two nodes disagree about what
 * "offline" means.
 */

/** Seconds between heartbeats, echoed in every register response (§5.2). */
export const HEARTBEAT_INTERVAL_SEC = 30

/** Seconds without a heartbeat before a node reads as offline (§5.2, §5.4). */
export const OFFLINE_AFTER_SEC = 90

/** Milliseconds form of {@link OFFLINE_AFTER_SEC}. */
export const OFFLINE_AFTER_MS = OFFLINE_AFTER_SEC * 1000

/** How long the tunnel HTTP probe waits for a response before judging the tunnel down (§5.3). */
export const TUNNEL_PROBE_TIMEOUT_MS = 1500

/** Body cap for the control endpoints (§5.2). */
export const MAX_BODY_BYTES = 8 * 1024

/** Bodies over this size are forwarded untouched and logged (§5.7). */
export const REWRITE_LIMIT_BYTES = 32 * 1024 * 1024

/** Name of the path-limited marker cookie (§5.8). */
export const MARKER_COOKIE_NAME = 'th_slot'

/** Query parameter carrying a one-time switch grant (§5.8). */
export const SWITCH_QUERY = 'switch'
