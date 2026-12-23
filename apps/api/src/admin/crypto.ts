/**
 * Owner MFA primitives (Phase 20). The implementations live in
 * `@getconnected/db` (`owner-mfa.ts`) so the API admin service and the
 * out-of-band `tools/owner-cli.mjs` share one TOTP/envelope implementation.
 */
export {
  base32Decode,
  base32Encode,
  decryptTotpSecret,
  encryptTotpSecret,
  generateOwnerRecoveryCodes,
  generateTotpSecret,
  hotp,
  isTotpCodeShape,
  matchTotpStep,
  otpauthUri,
  totpCode,
  totpStepFor,
} from '@getconnected/db'
