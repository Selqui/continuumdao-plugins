/** Login, then registration. A registered key lasts about 7 days. */
export const REGISTRATION_WAIT_SECONDS = 60

export function registrationStep(status) {
  if (status && status.registered) return null
  if (status && status.ownerLoginFresh) {
    return {
      decision: 'register',
      tool: 'ctm_derive_build_set_session_key_multisign',
      purposeText: 'Derive: register order book key',
      waitSeconds: REGISTRATION_WAIT_SECONDS,
      reason: 'The owner login is saved. Open the registration. It allows option and perp orders. Wait 1 minute, then call this decision tool again. That call continues once the key is registered. The key lasts about 7 days.',
    }
  }
  return {
    decision: 'login',
    tool: 'ctm_derive_build_owner_login_multisign',
    purposeText: 'Derive: sign owner login',
    waitSeconds: REGISTRATION_WAIT_SECONDS,
    reason: 'This KeyGen needs a Derive key that can trade options and perps. A read-only key does not count. Open the owner login. Wait 1 minute for auto-agree and auto-broadcast, then call this decision tool again. If the login is saved, the next result registers the key.',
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
