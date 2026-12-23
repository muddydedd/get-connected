export { createPrismaClient, pingDatabase } from './client.js'
export * from './owner-mfa.js'
export type { DatabaseOptions, DatabasePing } from './client.js'
export { Prisma, PrismaClient } from './generated/prisma/client.js'
export type {
  SystemMetadata,
  User,
  Profile,
  Settings,
  Session,
  RecoveryCode,
  OwnerCredential,
  OwnerRecoveryCode,
  AdminSession,
  AccountDeletionRequest,
  University,
  UniversityRequest,
  Subject,
  Department,
  Interest,
  Hobby,
  FriendRequest,
  Friendship,
  Block,
  Conversation,
  Message,
  ReadCursor,
  Notification,
  RoomInvite,
  RoomInviteSeat,
  Report,
  Evidence,
  ModerationEvent,
  Penalty,
  Appeal,
  Feedback,
  GameResult,
  GameParticipant,
  MatchHistory,
  AnalyticsBucket,
  AdminAuditLog,
  MemberActivityDay,
  MemberActivityHour,
  MetricMessage,
  MatchWaitSample,
  MetricDailyRollup,
} from './generated/prisma/client.js'

export {
  DbError,
  classifyDatabaseError,
  rethrowDatabaseError,
  isUniqueViolation,
} from './errors.js'
export type { DbErrorKind } from './errors.js'
export { BASELINE_METADATA, runSeed, seedCatalog } from './seed.js'
export type { CatalogCounts } from './seed.js'

// Typed repository boundaries. apps/api imports these; nothing else touches Prisma.
export * as accountRepository from './repositories/accounts.js'
export * as socialRepository from './repositories/social.js'
export * as friendsRepository from './repositories/friends.js'
export type { SendFriendRequestResult } from './repositories/friends.js'
export * as presenceRepository from './repositories/presence.js'
export type { PresenceEdge } from './repositories/presence.js'
export * as matchmakingRepository from './repositories/matchmaking.js'
export type { EligibilityResult, MatchProfileRow } from './repositories/matchmaking.js'
export { canInteract, filterInteractable } from './repositories/interaction.js'
export type { InteractionOptions, InteractionParty } from './repositories/interaction.js'
export * as messagingRepository from './repositories/messaging.js'
export type { DmAccess } from './repositories/messaging.js'
export * as notificationsRepository from './repositories/notifications.js'
export type { NotificationRow } from './repositories/notifications.js'
export * as invitesRepository from './repositories/invites.js'
export type { InviteRow } from './repositories/invites.js'
export * as safetyRepository from './repositories/safety.js'
export { isGuestRef } from './repositories/safety.js'
export * as moderationRepository from './repositories/moderation.js'
export type {
  ActivePenaltyRow,
  AppealRefRow,
  ConfirmViolationInput,
  ModerationSnapshotRow,
  PenaltyRefRow,
  ViolationOutcome,
} from './repositories/moderation.js'
export * as gameRepository from './repositories/games.js'
export * as adminRepository from './repositories/admin.js'
export * as metricsRepository from './repositories/metrics.js'
export type {
  DailyRollupInput,
  MatchWaitSampleInput,
  MemberActivityInput,
  MetricMessageInput,
  PruneResult,
} from './repositories/metrics.js'
export * as ownerAdminRepository from './repositories/owner-admin.js'
export type {
  AdminAuditRecord,
  AdminFeedbackRecord,
  AdminModerationEntryRecord,
  AdminPenaltyAppealRecord,
  AdminPenaltyDetailRecord,
  AdminPenaltyRecord,
  AdminReportDetailRecord,
  AdminReportRecord,
  AdminSessionRecord,
  AdminUserDetailRecord,
  AdminUserRecord,
  OwnerAccountIdentity,
  OwnerUserActionInput,
  OwnerUserActionName,
  OwnerUserActionResult,
} from './repositories/owner-admin.js'
export * as cleanupRepository from './repositories/cleanup.js'
export { RETENTION_POLICY } from './repositories/cleanup.js'
export type {
  DeleteMemberAccountInput,
  DeleteMemberAccountResult,
  RetentionCleanupResult,
  RetentionPolicy,
  RunRetentionCleanupOptions,
} from './repositories/cleanup.js'
export * as catalogRepository from './repositories/catalog.js'
export * as registrationRepository from './repositories/registration.js'
export {
  allUniversityEmailDomains,
  emailMatchesUniversity,
  findUniversityByEmailDomain,
  universityEmailDomains,
} from './email-domains.js'
export * as authRepository from './repositories/auth.js'
export * as profileSettingsRepository from './repositories/profile-settings.js'
export { ARGON2ID_OPTIONS, generateRecoveryCodes, hashSecret, verifySecret } from './security.js'
export type { RandomIndex } from './security.js'
export type { Db } from './repositories/accounts.js'
