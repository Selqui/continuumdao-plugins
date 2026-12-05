const PLACEHOLDER_KEY = { pubkeyhex: '11'.repeat(32), keylist: [] }
const ORDER_NONCE_LEAD_MS = 4 * 60 * 1000

/** Derive accepts an order only when its nonce is within five minutes of delivery. */
function orderNonce(nowMs = Date.now()) {
  const nanos = BigInt(nowMs + ORDER_NONCE_LEAD_MS) * 1_000_000n + BigInt(Math.floor(Math.random() * 1_000_000))
  return nanos.toString()
}

function signatureOf(built) {
  const body = built && built.bodyForSign
  const raw = body && body.extraJSON
  const extra = typeof raw === 'string' ? JSON.parse(raw) : raw
  const leg = extra && Array.isArray(extra.eip712) ? extra.eip712[0] : null
  if (!leg || !leg.delivery) throw new Error('The Derive order builder did not return an EIP-712 leg.')
  return {
    typedData: {
      domain: leg.domain,
      types: leg.types,
      primaryType: leg.primaryType,
      message: leg.message,
    },
    delivery: leg.delivery,
  }
}

/**
 * Existing place and replace builders each return one EIP-712 leg.
 * create_compose_eip712_multi_sign_request is what puts those legs on one sign request.
 */
export async function composeSignatures(derive, wallet, orders) {
  if (typeof derive.buildDerivePlaceOrderMultisign !== 'function' || typeof derive.buildDeriveReplaceOrderMultisign !== 'function') {
    throw new Error('This node cannot build a Derive order signature. Update the DeFi library.')
  }
  const signatures = []
  for (const order of orders) {
    const replacing = Boolean(order.orderIdToCancel || order.nonceToCancel)
    const build = replacing ? derive.buildDeriveReplaceOrderMultisign : derive.buildDerivePlaceOrderMultisign
    const built = await build({
      keyGen: PLACEHOLDER_KEY,
      chainId: 1,
      purposeText: 'Derive options quotes',
      executorAddress: wallet,
      subaccountId: Number(order.subaccountId),
      instrumentName: order.instrumentName,
      direction: order.direction,
      amount: order.amount,
      limitPrice: order.limitPrice,
      nonce: orderNonce(),
      maxFee: '1000',
      orderType: 'limit',
      timeInForce: order.timeInForce,
      ...(order.orderIdToCancel ? { orderIdToCancel: order.orderIdToCancel } : {}),
      ...(order.nonceToCancel ? { nonceToCancel: order.nonceToCancel } : {}),
      ...(order.ticketKind ? {
        ticketKind: order.ticketKind,
        algoDurationSec: order.algoDurationSec,
        algoNumSlices: order.algoNumSlices,
      } : {}),
    })
    signatures.push(signatureOf(built))
  }
  return signatures
}
