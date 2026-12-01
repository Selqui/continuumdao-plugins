/** Login, then registration. A registered key lasts about 7 days. */
export const REGISTRATION_WAIT_SECONDS = 60

export function registrationStep(status) {
  if (status && status.registered) return null
  if (status && status.ownerLoginFresh) {
    return {
      decision: 'register',
      tool: 'ctm_derive_build_set_session_key_multisign',
      purposeText: 'Derive: register login key',
      waitSeconds: REGISTRATION_WAIT_SECONDS,
      reason: 'The owner login is saved. Open the registration. Wait 1 minute, then call this decision tool again. That call continues once the login key is registered. The key lasts about 7 days.',
    }
  }
  return {
    decision: 'login',
    tool: 'ctm_derive_build_owner_login_multisign',
    purposeText: 'Derive: sign owner login',
    waitSeconds: REGISTRATION_WAIT_SECONDS,
    reason: 'The KeyGen address is not registered with Derive. Open the owner login. Wait 1 minute for auto-agree and auto-broadcast, then call this decision tool again. If the login is saved, the next result registers the address.',
  }
}

export function registrationPending(status, keyGen) {
  const step = registrationStep(status)
  if (!step) return null
  return {
    decision: step.decision,
    reason: step.reason,
    wallet: keyGen.wallet,
    ...(keyGen.keyGenId ? { keyGenId: keyGen.keyGenId } : {}),
    tool: step.tool,
    waitSeconds: step.waitSeconds,
    toolArguments: {
      executorAddress: keyGen.wallet,
      purposeText: step.purposeText,
      chainId: 1,
    },
    ...(status && status.ownerLoginExpiresAtMs != null ? { ownerLoginExpiresAtMs: status.ownerLoginExpiresAtMs } : {}),
  }
}
