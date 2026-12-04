/*
 * Fair value of one Rysk listed strike against an RFQ premium.
 * Rysk inventory has no implied vol. Pass a Heston fit, an SVI fit, or a vol.
 */

import { black76, blackScholesMerton, dividendForForward } from './black.js'
import { hestonPrice } from './heston.js'
import { sviVolatility } from './svi.js'

function contractType(input) {
  if (input.isPut === true || input.type === 'put' || input.type === 'P') return 'put'
  return 'call'
}

/**
 * side sell is the node taker default (isTakerBuy false): take when the quote pays at least the model.
 * side buy takes when the quote costs at most the model.
 */
export function ryskFairValue(input) {
  const strike = Number(input.strike)
  const spot = Number(input.spot ?? input.index)
  const time = Number(input.time)
  const rate = input.rate == null ? 0 : Number(input.rate)
  const forward = input.forward == null ? spot : Number(input.forward)
  const type = contractType(input)
  const trade = input.side === 'buy' ? 'buy' : 'sell'
  if (!(strike > 0) || !(spot > 0) || !(time > 0) || !(forward > 0)) {
    return { decision: 'skip', reason: 'missing contract', model: null, quote: null, side: trade }
  }
  const dividend = input.dividend == null ? dividendForForward(spot, forward, time, rate) : Number(input.dividend)
  let model = null
  if (input.heston) {
    model = hestonPrice({
      type,
      spot,
      strike,
      time,
      rate,
      dividend,
      ...input.heston,
    }, input.points ?? 400).price
  } else if (input.svi) {
    const vol = sviVolatility({
      strike,
      forward: input.svi.forward ?? forward,
      time: input.svi.time ?? time,
      ...input.svi,
    })
    model = black76({ type, strike, forward, vol, time, rate }).price
  } else if (Number(input.vol) > 0) {
    model = blackScholesMerton({ type, spot, strike, vol: Number(input.vol), time, rate, dividend }).price
  } else {
    return { decision: 'skip', reason: 'no vol', model: null, quote: null, side: trade }
  }
  const quote = input.quotePrice == null ? null : Number(input.quotePrice)
  if (quote == null || !Number.isFinite(quote)) {
    return { decision: 'skip', reason: 'no quote', model, quote: null, side: trade }
  }
  const favorable = trade === 'buy' ? quote <= model : quote >= model
  return { decision: favorable ? 'take' : 'pass', reason: null, model, quote, side: trade }
}
