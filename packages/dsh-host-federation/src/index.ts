export { hostScopedSettings } from './settings.ts'
export type { ScopedSettings, SettingStorage } from './settings.ts'
export { resolveHostIdentity, isValidHostId } from './identity.ts'
export type { HostIdentity, IdentitySources } from './identity.ts'
export { hostRegistry, normalizeAddress, HOST_REGISTRY_KEY } from './registry.ts'
export type { HostRegistration, RegistrationError, RegistrationResult, HostSshInfo } from './registry.ts'
// The remote-readings wire shape is pure: the connection page and the registry
// both use these parsers. Behavior entries (./central-node) drag node:http and
// network calls, so they cannot ship from the root entry (the browser bundle
// imports the package root).
export { parseRemoteReport } from './remote-report.ts'
export type { RemoteDeployment, RemoteLiveness, RemoteReport } from './remote-report.ts'
export { HOST_STORE_ENTRY_ID } from './host-store-id.ts'
// The central node's same-origin routes, settings slot key, missing-item and
// connection-page data shapes are pure vocabulary: the browser side (host list,
// connect page) and the host side share this one module. The behavior entry
// (./central-node) drags node:http and network calls, so it cannot ship from
// the root entry.
export {
  CENTRAL_CONNECT_PATH,
  CENTRAL_HEARTBEAT_INTERVAL_MS,
  CENTRAL_HEARTBEAT_PATH,
  CENTRAL_LEGACY_CLEANUP_PATH,
  CENTRAL_LEGACY_KEYS,
  CENTRAL_MACHINE_ID_KEY,
  CENTRAL_NODES_API_PATH,
  CENTRAL_NODES_PATH,
  CENTRAL_NODE_ID_PATTERN,
  CENTRAL_REGISTER_PATH,
  CENTRAL_SWITCH_API_PATH,
  CENTRAL_SWITCH_PATH,
  CENTRAL_SSH_KEY,
  CENTRAL_TITLE_KEY,
  CENTRAL_TITLE_MAX_CODE_POINTS,
  CENTRAL_TITLE_PATH,
  CENTRAL_TUNNEL_PATH,
  hasRequiredSshFacts,
  isValidCentralTitle,
  parseCentralNodeRow,
  parseCentralSsh,
} from './central-keys.ts'
export type {
  CentralConnectData,
  TunnelStatus,
  CentralLegacyKey,
  CentralNodeRow,
  CentralNodesResponse,
  CentralSshFacts,
  ConnectMissing,
  ConnectMissingKey,
} from './central-keys.ts'
export {
  LAUNCHD_PLIST_PATH,
  SYSTEMD_UNIT_PATH,
  launchdPlist,
  systemdUnit,
  tunnelCommand,
} from './central-command.ts'
export type { TunnelCommandFacts } from './central-command.ts'
// The pairing vocabulary (keys, paths, origin parsing) is pure and shared by
// the browser pairing panel and the host entry; the host-to-host announce/push
// self vocabulary went away with the old mesh federation.
export {
  FEDERATION_PREFIX,
  FULL_UI_PAIR_PATH,
  HOST_ACCESS_ORIGIN_KEY,
  isLoopbackOrigin,
  normalizeAccessOrigin,
  originOfRequest,
} from './federation-keys.ts'
export type { AccessOriginProblem } from './federation-keys.ts'
export { sessionsFromWorkspaces, UNGROUPED } from './workspace-map.ts'
export type { WorkspaceLike, SessionLike, WorkspaceSession } from './workspace-map.ts'

// Sync data vocabulary: routes, request/response schemas, manifest/overview
// shapes, id/path validators and default limits (pure; shared with the browser).
export {
  SYNC_OVERVIEW_PATH,
  SYNC_START_PATH,
  SYNC_CANCEL_PATH,
  SYNC_RETRY_PATH,
  SYNC_DELETE_PATH,
  SYNC_WORKSPACES_PATH,
  SYNC_FILES_PATH,
  SYNC_MIRROR_PATH,
  SYNC_MIRROR_REMOVE_PATH,
  SYNC_SESSIONS_PATH,
  SYNC_SESSION_PATH,
  SYNC_ROUTE_PATHS,
  SYNC_SCOPES,
  CENTRAL_WARM_API_PATH,
  CENTRAL_WARM_STATUS_API_PATH,
  CENTRAL_WARM_CANCEL_API_PATH,
  DEFAULT_SYNC_LIMITS,
  emptySyncManifest,
  idleScopeStatus,
  isValidSyncId,
  mirrorExclusionReason,
  normalizeSyncRelPath,
  parseSyncStartRequest,
  parseNonNegInt,
} from './sync-types.ts'
export type {
  SyncScope,
  SyncState,
  SyncContentMode,
  SyncJobState,
  SyncDeleteWhat,
  SyncSessionState,
  SyncWorkspaceFileState,
  SyncContentRequest,
  SyncScopeStatus,
  SyncJob,
  SyncManifest,
  SyncManifestSessionEntry,
  SyncManifestWorkspaceFile,
  SyncSessionSummary,
  SyncWorkspaceMeta,
  SyncWorkspaceFileEntry,
  SyncWorkspaceFiles,
  SyncMirrorFileEntry,
  SyncMirrorManifest,
  SyncNodeOverview,
  SyncOverview,
  SyncQuota,
  SyncStartRequest,
  SyncStartResponse,
  SyncLimits,
} from './sync-types.ts'
