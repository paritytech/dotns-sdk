// Public SDK surface: the typed, named dotNS operations, driven by a caller-supplied
// PolkadotSigner through a DotnsContext. No raw-contract access, ABIs, calldata
// helpers, or mutable global state are exported; those stay internal to the CLI.

export {
  createDotnsContext,
  MissingSignerError,
  UnmappedOriginError,
  DomainUnavailableError,
} from "./context";
export type { DotnsContext, OperationStatus, CreateDotnsContextOptions } from "./context";

export {
  SUPPORTED_PROTOCOL_VERSIONS,
  isSupportedProtocolVersion,
  readProtocolVersion,
  checkProtocolVersion,
  runsProtocolAtLeast,
  UnsupportedProtocolVersionError,
} from "./protocolVersion";

export {
  classifyDomainName,
  tryClassifyDomainName,
  ensureDomainNotRegistered,
  ensureNotGranted,
  NameGrantedError,
  generateCommitment,
  submitCommitment,
  commitRegistration,
  readCommittedPricingVersion,
  waitForMinimumCommitmentAge,
  readDomainOwner,
  readCommitmentStatus,
  getUserProofOfPersonhoodStatus,
  getPriceAndValidateEligibility,
  finalizeRegularRegistration,
  finalizeGovernanceRegistration,
  registerSubnode,
  verifyDomainOwnership,
  getPendingClaimLabels,
  ensureLabelStoreReady,
  registerName,
} from "../commands/register";
export {
  resolveNameWhitelist,
  getNameGrant,
  isNameGrantedTo,
  NAME_GRANT_STATUS,
} from "../commands/accountChecks";
export type {
  GenerateCommitmentOptions,
  GeneratedCommitment,
  CommitRegistrationHooks,
  WaitForCommitmentOptions,
  CommitmentStatus,
  RegistrationResult,
  SubnameResult,
  LabelStoreSyncResult,
  RegisterNameOptions,
} from "../commands/register";

export { getReservationQueue, expireReservation } from "../commands/reservationQueue";
export type { ReservationQueueState, ExpireReservationResult } from "../commands/reservationQueue";

export { quoteTransferFee, resolveTransferRecipient, transferName } from "../cli/transfer";
export type { TransferResult } from "../cli/transfer";

export {
  getEscrowPosition,
  listEscrowPositions,
  getPendingWithdrawal,
  listRefunds,
  releaseName,
  redeemName,
  withdrawName,
  claimWithdrawal,
  claimRefund,
  claimRefundsBatch,
} from "../commands/escrow";
export type {
  EscrowPositionView,
  ReleaseResult,
  RedeemResult,
  RefundEntryView,
  RefundsListResult,
} from "../commands/escrow";
export {
  isRefundableDeposit,
  totalEscrowAmount,
  cooldownRemainingSeconds,
  formatCooldown,
  formatPositionStatus,
  releasePhase,
  formatReleasePhase,
} from "../commands/escrowStatus";
export type { ReleasePhase } from "../commands/escrowStatus";
export { inspectName } from "../commands/inspectName";
export { formatUnixSeconds, nowSeconds } from "../utils/formatting";
export {
  assertRegistered,
  assertIsToken,
  assertNotSoulbound,
  assertIsOwner,
  assertReleasable,
  assertRedeemable,
  explainUnavailable,
} from "../commands/preflight";
export type { NameAction } from "../commands/preflight";
export type { NameInspection, ReleasePosition } from "../commands/inspectName";

export { getContentHash, setContentHash } from "../commands/contentHash";
export type { ContentViewResult, ContentSetResult } from "../commands/contentHash";

export { getResolver, setContentResolver } from "../commands/resolver";
export type { ResolverViewResult, ResolverSetResult } from "../commands/resolver";

export { getTextRecord, setTextRecord } from "../commands/textRecord";
export type { TextViewResult, TextSetResult } from "../commands/textRecord";

export {
  claimUserStore,
  getStoreInfo,
  listStoreValues,
  listStoreNames,
  listStoreCids,
  getStoreValue,
  setStoreValue,
  deleteStoreValue,
  claimLabels,
} from "../commands/storeManagement";

export {
  performDomainLookup,
  listMyRegisteredNames,
  performOwnerOfLookup,
} from "../commands/lookup";
export type { RegisteredNamesResult } from "../commands/lookup";

export {
  setNameDelegate,
  revokeNameDelegate,
  getNameDelegate,
  setRecordDelegate,
  getRecordDelegate,
  buildRecordDelegateCall,
} from "../commands/delegate";
export type {
  DelegateResult,
  RecordDelegateResult,
  RecordDelegateCall,
} from "../commands/delegate";

export { setPrimaryName, getPrimaryName } from "../commands/reverseRecord";
export type { PrimaryNameResult } from "../commands/reverseRecord";

export { checkAccountMapped } from "../commands/accountChecks";

export {
  DOTNS_ENVIRONMENTS,
  StackExpiredError,
  checkStackCurrent,
  loadDotnsStack,
} from "../utils/environments";
export type {
  BundledEnvironment,
  StackCurrency,
  DotnsEnvironmentId,
  DotnsEnvironmentConfig,
  DotnsContractAddresses,
} from "../utils/environments";
export { ReviveClientWrapper, getChainTokenInfo } from "../client/polkadotClient";
export type { PolkadotApiClient, NativeTokenInfo } from "../client/polkadotClient";
export { ProofOfPersonhoodStatus } from "../types/types";
export type { TransactionStatus, DomainLookupResult } from "../types/types";
