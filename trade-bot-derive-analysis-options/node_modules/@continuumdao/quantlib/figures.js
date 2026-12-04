/*
 * Restricted figure documents for options-charts.
 * The host draws them. This module does not import Vega or Plotly.
 */

import { impliedVolBlack76, yearFraction } from './black.js'
import { fitHeston, hestonPrice } from './heston.js'
import { fitMarket } from './marketMaker.js'
import { optionSmile } from './smile.js'

export const FIGURE_KIND = 'continuum/figure/v1'

const CHARTS = ['payoff', 'smile', 'smile3d', 'surface', 'surfaceFit', 'heston', 'term', 'risk', 'oiStrike', 'oiExpiry']

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function short(value, max = 80) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max) : text
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function clock(unix) {
  const n = finite(unix)
  if (n == null) return ''
  const date = new Date(n * 1000)
  const hh = String(date.getUTCHours()).padStart(2, '0')
  const mm = String(date.getUTCMinutes()).padStart(2, '0')
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()} ${hh}:${mm}`
}

function assetName(book, request) {
  return String(request?.underlying ?? book?.docs?.[0]?.underlying ?? '').trim().toUpperCase()
}

function venueToken(raw) {
  const venue = String(raw ?? '').trim().toLowerCase()
  return /^[a-z][a-z0-9]{0,23}$/.test(venue) ? venue : ''
}

function heading(parts) {
  let text = ''
  for (const part of parts) {
    const bit = String(part ?? '').replace(/\s+/g, ' ').trim()
    if (!bit) continue
    const next = text ? `${text} · ${bit}` : bit
    if (next.length > 80) break
    text = next
  }
  return text || 'Figure'
}

function books(documents) {
  const groups = new Map()
  for (const doc of documents ?? []) {
    const ts = finite(doc?.ts)
    if (ts == null) continue
    const list = groups.get(ts) ?? []
    list.push(doc)
    groups.set(ts, list)
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([ts, docs]) => ({ ts, docs }))
}

function tickersOf(docs) {
  return (docs ?? []).flatMap((doc) => doc.tickers ?? [])
}

function expiriesOf(rows) {
  return [...new Set(rows.map((row) => finite(row.expiry)).filter((expiry) => expiry != null))].sort((a, b) => a - b)
}

function inputsOf(action) {
  const inputs = action && action.inputs && typeof action.inputs === 'object' ? action.inputs : {}
  return inputs
}

function buttonOf(action) {
  return action && action.button ? String(action.button) : ''
}

function stepIndex(index, count, button, prevId, nextId) {
  return moveIndex(index, count, button, prevId, nextId, 1)
}

function wholeStep(value) {
  const n = Math.floor(finite(value) ?? 1)
  return n >= 1 ? n : 1
}

function moveIndex(index, count, button, prevId, nextId, step) {
  if (count <= 0) return 0
  const jump = wholeStep(step)
  if (button === prevId) return Math.max(0, index - jump)
  if (button === nextId) return Math.min(count - 1, index + jump)
  return index
}

function snapshotOnDay(times, stamp) {
  const start = parseDay(stamp)
  if (start == null || !times.length) return Math.max(0, times.length - 1)
  const end = start + 86400 - 1
  let found = -1
  for (let index = 0; index < times.length; index += 1) {
    if (times[index] >= start && times[index] <= end) found = index
  }
  if (found >= 0) return found
  let best = 0
  let bestDist = Infinity
  for (let index = 0; index < times.length; index += 1) {
    const dist = Math.abs(times[index] - start)
    if (dist < bestDist) {
      best = index
      bestDist = dist
    }
  }
  return best
}

function oiTimeControls(times, index, step) {
  const min = dayKey(times[0])
  const max = dayKey(times[times.length - 1])
  const prevAt = Math.max(0, index - step)
  const nextAt = Math.min(times.length - 1, index + step)
  const prevLabel = prevAt < index ? `Prev · ${clock(times[prevAt])}` : 'Prev'
  const nextLabel = nextAt > index ? `Next · ${clock(times[nextAt])}` : 'Next'
  return [
    { type: 'input', id: 'asof', label: 'Date', kind: 'text', value: dayKey(times[index]), min, max },
    { type: 'input', id: 'step', label: 'Step', kind: 'number', value: String(step) },
    { type: 'button', id: 'apply', label: 'Apply' },
    { type: 'button', id: 'prevSnapshot', label: short(prevLabel, 40), disabled: index <= 0 },
    { type: 'button', id: 'nextSnapshot', label: short(nextLabel, 40), disabled: index >= times.length - 1 },
  ]
}

function pickIndex(values, current, button, prevId, nextId) {
  let index = values.indexOf(current)
  if (index < 0) index = values.length - 1
  return stepIndex(index, values.length, button, prevId, nextId)
}

function frameButtons(index, count, prevId, nextId, prevLabel, nextLabel) {
  return [
    { type: 'button', id: prevId, label: prevLabel, disabled: index <= 0 },
    { type: 'button', id: nextId, label: nextLabel, disabled: index >= count - 1 },
  ]
}

function vega(title, mark, values, encoding, controls, caption) {
  const figure = {
    kind: FIGURE_KIND,
    title: short(title),
    renderer: 'vega-lite',
    spec: {
      mark,
      data: { values },
      encoding,
    },
    controls,
  }
  if (caption) figure.caption = short(caption, 240)
  return figure
}

function plotly(title, data, controls, caption) {
  const figure = {
    kind: FIGURE_KIND,
    title: short(title),
    renderer: 'plotly',
    spec: { data },
    controls,
  }
  if (caption) figure.caption = short(caption, 240)
  return figure
}

function axis(field, type, title) {
  return { field, type, title }
}

function nearestStrike(rows, target, type) {
  let best = null
  for (const row of rows) {
    if (type && row.type !== type) continue
    const strike = finite(row.strike)
    if (strike == null) continue
    const distance = Math.abs(strike - target)
    if (!best || distance < best.distance) best = { distance, strike, row }
  }
  return best
}

function forwardOf(rows) {
  for (const row of rows) {
    const forward = finite(row.forward) ?? finite(row.index)
    if (forward > 0) return forward
  }
  return null
}

function payoffAt(spot, legs) {
  let profit = 0
  for (const leg of legs) {
    const intrinsic = leg.type === 'call' ? Math.max(spot - leg.strike, 0) : Math.max(leg.strike - spot, 0)
    profit += leg.size * (intrinsic - leg.premium)
  }
  return profit
}

function legFrom(match, type, strike, size, expiry) {
  return {
    type,
    strike,
    size,
    expiry: finite(expiry) ?? finite(match?.expiry),
    premium: finite(match?.mark) ?? 0,
    delta: finite(match?.delta),
    gamma: finite(match?.gamma),
    vega: finite(match?.vega),
    theta: finite(match?.theta),
  }
}

function ymdToUnix(ymd) {
  const year = Number(String(ymd).slice(0, 4))
  const month = Number(String(ymd).slice(4, 6))
  const day = Number(String(ymd).slice(6, 8))
  if (!year || !month || !day) return null
  return Date.UTC(year, month - 1, day) / 1000
}

function customLegs(text, rows) {
  const legs = []
  for (const part of String(text || '').split(',')) {
    const bits = part.trim().split(/\s+/).filter(Boolean)
    if (bits.length < 2) continue
    const type = bits[0].toLowerCase() === 'put' ? 'put' : bits[0].toLowerCase() === 'call' ? 'call' : null
    if (!type) continue
    let index = 1
    let ymd = null
    if (/^\d{8}$/.test(bits[1])) {
      ymd = bits[1]
      index = 2
    }
    const strike = finite(bits[index])
    const size = finite(bits[index + 1]) ?? 1
    if (strike == null) continue
    const match = rows.find((row) => row.type === type && finite(row.strike) === strike && (ymd == null || expiryYmd(row.expiry) === ymd))
    legs.push(legFrom(match, type, strike, size, match?.expiry ?? (ymd ? ymdToUnix(ymd) : null)))
  }
  return legs
}

function presetLegs(name, rows) {
  const forward = forwardOf(rows)
  if (!(forward > 0)) return []
  const strikes = [...new Set(rows.map((row) => finite(row.strike)).filter((strike) => strike != null))].sort((a, b) => a - b)
  const atm = nearestStrike(rows, forward, 'call')?.strike ?? strikes[Math.floor(strikes.length / 2)]
  const below = [...strikes].reverse().find((strike) => strike < atm) ?? atm
  const above = strikes.find((strike) => strike > atm) ?? atm
  const low = strikes[0]
  const high = strikes[strikes.length - 1]
  const mid = strikes[Math.floor(strikes.length / 2)]
    const leg = (type, strike, size) => {
    const match = rows.find((row) => row.type === type && finite(row.strike) === strike)
    return legFrom(match, type, strike, size, match?.expiry)
  }
  switch (name) {
    case 'put':
      return [leg('put', nearestStrike(rows, forward, 'put')?.strike ?? atm, 1)]
    case 'vertical':
      return [leg('call', atm, 1), leg('call', above, -1)]
    case 'putSpread':
      return [leg('put', atm, 1), leg('put', below, -1)]
    case 'straddle':
      return [leg('call', atm, 1), leg('put', atm, 1)]
    case 'strangle':
      return [leg('put', below, 1), leg('call', above, 1)]
    case 'riskReversal':
      return [leg('call', above, 1), leg('put', below, -1)]
    case 'butterfly':
      return [leg('call', low, 1), leg('call', mid, -2), leg('call', high, 1)]
    case 'ironCondor':
      return [leg('put', low, 1), leg('put', below, -1), leg('call', above, -1), leg('call', high, 1)]
    default:
      return [leg('call', atm, 1)]
  }
}

function callSlope(legs) {
  return legs.reduce((sum, leg) => sum + (leg.type === 'call' ? leg.size : 0), 0)
}

function payoffMoney(value) {
  if (value == null || !Number.isFinite(value)) return ''
  const abs = Math.abs(value)
  const digits = abs >= 10 ? 2 : 4
  return value.toFixed(digits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
}

const STRUCTURE_NAMES = {
  call: 'Call',
  put: 'Put',
  vertical: 'Call spread',
  putSpread: 'Put spread',
  straddle: 'Straddle',
  strangle: 'Strangle',
  riskReversal: 'Risk reversal',
  butterfly: 'Butterfly',
  ironCondor: 'Iron condor',
  'bull-call': 'Call spread',
  'bear-put': 'Put spread',
  'iron-condor': 'Iron condor',
  quotes: 'Quotes',
  custom: 'Custom',
}

function structureName(name) {
  const key = String(name || '')
  return STRUCTURE_NAMES[key] || key
}

function shortDay(unix) {
  const date = new Date(unix * 1000)
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
}

function legTitle(legs) {
  const expiries = new Set(legs.map((leg) => leg.expiry).filter((expiry) => expiry != null))
  return legs.map((leg) => {
    const day = expiries.size > 1 && leg.expiry != null ? ` ${shortDay(leg.expiry)}` : ''
    return `${payoffMoney(leg.size)}× ${payoffMoney(leg.strike)} ${leg.type}${day}`
  }).join(', ')
}

function payoffTitle(meta, structure, legs, expiry) {
  const listed = legTitle(legs)
  const name = structureName(structure)
  const expiries = [...new Set(legs.map((leg) => leg.expiry).filter((stamp) => stamp != null))]
  const shared = expiries.length === 1 ? expiries[0] : expiries.length === 0 ? expiry : null
  const expiryText = shared == null ? '' : `exp ${clock(shared)}`
  const title = heading(['Payoff', meta.name, name, listed, expiryText, meta.when])
  const firstLeg = listed.split(',')[0]
  if (!listed || !firstLeg || title.includes(firstLeg)) return title
  const stem = heading(['Payoff', meta.name, name])
  const room = Math.max(0, 80 - stem.length - 3)
  const shortLegs = listed.length <= room ? listed : `${listed.slice(0, Math.max(0, room - 1)).trimEnd()}…`
  return heading(['Payoff', meta.name, name, shortLegs])
}

function legsText(legs) {
  return legs.map((leg) => {
    const ymd = leg.expiry != null ? expiryYmd(leg.expiry) : ''
    return [leg.type, ymd, payoffMoney(leg.strike), payoffMoney(leg.size)].filter(Boolean).join(' ')
  }).join(', ')
}

function legRows(legs, product) {
  return legs.slice(0, 12).map((leg) => {
    const row = {
      product: product ? `${product} option` : 'Option',
      side: leg.size < 0 ? 'Sell' : 'Buy',
      expiry: leg.expiry == null ? '' : clock(leg.expiry),
      strike: payoffMoney(leg.strike),
      type: leg.type === 'put' ? 'Put' : 'Call',
      ratio: payoffMoney(Math.abs(leg.size)),
      mark: payoffMoney(leg.premium),
    }
    if (leg.expiry != null) row.expiryYmd = expiryYmd(leg.expiry)
    return row
  })
}

function payoffChoices(rows) {
  const byYmd = new Map()
  for (const row of rows) {
    const expiry = finite(row.expiry)
    const strike = finite(row.strike)
    if (expiry == null || strike == null) continue
    const ymd = expiryYmd(expiry)
    let bucket = byYmd.get(ymd)
    if (!bucket) {
      bucket = { unix: String(Math.round(expiry)), label: clock(expiry), ymd, strikes: new Set() }
      byYmd.set(ymd, bucket)
    }
    bucket.strikes.add(payoffMoney(strike))
  }
  const expiries = [...byYmd.values()].sort((a, b) => Number(a.unix) - Number(b.unix)).slice(0, 16)
  const strikes = {}
  for (const expiry of expiries) {
    strikes[expiry.ymd] = [...expiry.strikes].sort((a, b) => Number(a) - Number(b)).slice(0, 64)
  }
  return {
    expiries: expiries.map(({ unix, label, ymd }) => ({ unix, label, ymd })),
    strikes,
  }
}

function expiryYmd(unix) {
  const date = new Date(unix * 1000)
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${date.getUTCFullYear()}${month}${day}`
}

function payoffKinks(legs) {
  const strikes = [...new Set(legs.map((leg) => leg.strike))].sort((a, b) => a - b)
  const xs = [0, ...strikes]
  return xs.map((spot) => ({ spot, profit: payoffAt(spot, legs) }))
}

function breakEvens(legs) {
  const points = payoffKinks(legs)
  const found = []
  const add = (left, right) => {
    if (left.profit === 0) found.push(left.spot)
    if (left.profit * right.profit < 0) {
      const weight = left.profit / (left.profit - right.profit)
      found.push(left.spot + weight * (right.spot - left.spot))
    }
  }
  for (let i = 1; i < points.length; i += 1) add(points[i - 1], points[i])
  const last = points[points.length - 1]
  const slope = callSlope(legs)
  if (last && slope !== 0 && last.profit !== 0 && Math.sign(slope) !== Math.sign(last.profit)) {
    const spot = last.spot - last.profit / slope
    if (spot > last.spot) found.push(spot)
  }
  return [...new Set(found.map((spot) => Number(spot.toFixed(6))))].sort((a, b) => a - b)
}

function payoffSummary(legs, forward) {
  const points = payoffKinks(legs)
  const profits = points.map((point) => point.profit)
  const slope = callSlope(legs)
  const maxProfit = slope > 0 ? null : Math.max(...profits)
  const worst = slope < 0 ? null : Math.min(...profits)
  const maxLoss = worst == null ? null : Math.max(0, -worst)
  const evens = breakEvens(legs)
  const greek = (name, key) => {
    let sum = 0
    let seen = false
    for (const leg of legs) {
      if (leg[key] == null) continue
      seen = true
      sum += leg.size * leg[key]
    }
    return seen ? `${name} ${payoffMoney(sum)}` : ''
  }
  return [
    maxLoss == null ? 'Max loss unlimited' : `Max loss ${payoffMoney(maxLoss)}`,
    evens.length ? `Break even ${evens.map(payoffMoney).join(', ')}` : '',
    maxProfit == null ? 'Max profit unlimited' : `Max profit ${payoffMoney(maxProfit)}`,
    forward > 0 ? `Spot ${payoffMoney(forward)}` : '',
    `Mark ${payoffMoney(legs.reduce((sum, leg) => sum + leg.size * leg.premium, 0))}`,
    greek('Delta', 'delta'),
    greek('Gamma', 'gamma'),
    greek('Vega', 'vega'),
    greek('Theta', 'theta'),
  ].filter(Boolean).join(' · ')
}

function payoffValues(legs, forward) {
  const strikes = legs.map((leg) => leg.strike)
  const anchor = [forward, ...strikes].filter((spot) => spot > 0)
  const low = Math.min(...anchor) * 0.72
  const high = Math.max(...anchor) * 1.45
  const spots = [...new Set([low, high, forward, ...strikes].filter((spot) => spot >= low && spot <= high))].sort((a, b) => a - b)
  const values = []
  let piece = 1
  const push = (x0, y0, x1, y1) => {
    if (y0 * y1 < 0) {
      const cross = x0 + ((0 - y0) * (x1 - x0)) / (y1 - y0)
      push(x0, y0, cross, 0)
      push(cross, 0, x1, y1)
      return
    }
    const kind = y0 < 0 || y1 < 0 ? 'loss' : 'profit'
    const last = values[values.length - 1]
    const join = last && String(last.series).startsWith(kind) && last.spot === x0 && last.profit === y0
    const series = join ? String(last.series) : `${kind}${piece++}`
    if (!join) values.push({ spot: x0, profit: y0, series })
    values.push({ spot: x1, profit: y1, series })
  }
  for (let i = 1; i < spots.length; i += 1) {
    push(spots[i - 1], payoffAt(spots[i - 1], legs), spots[i], payoffAt(spots[i], legs))
  }
  const profits = values.map((row) => row.profit)
  const floor = Math.min(...profits, 0)
  const cap = Math.max(...profits, 0)
  const span = cap - floor || 1
  values.push({ spot: low, profit: 0, series: 'zero' })
  values.push({ spot: high, profit: 0, series: 'zero' })
  values.push({ spot: forward, profit: floor - span * 0.04, series: 'spot' })
  values.push({ spot: forward, profit: cap + span * 0.04, series: 'spot' })
  return values
}

function payoffFigure(book, action, frames, meta, expiry) {
  const inputs = inputsOf(action)
  const allRows = tickersOf(book.docs)
  const rows = allRows.filter((row) => expiry == null || finite(row.expiry) === expiry)
  const structure = String(inputs.structure || 'call')
  const size = finite(inputs.size) ?? 1
  const listed = String(inputs.legs || '').trim()
  const legs = listed ? customLegs(listed, allRows) : presetLegs(structure, rows)
  if (!listed) for (const leg of legs) leg.size *= size
  const forward = forwardOf(rows) ?? forwardOf(allRows) ?? 0
  const values = legs.length && forward > 0 ? payoffValues(legs, forward) : []
  const figure = vega(
    payoffTitle(meta, structure, legs, expiry),
    'line',
    values,
    {
      x: axis('spot', 'quantitative', meta.name || 'Spot'),
      y: axis('profit', 'quantitative', 'Profit'),
      color: axis('series', 'nominal', 'Series'),
    },
    [
      { type: 'input', id: 'structure', label: 'Structure', kind: 'text', value: structure },
      { type: 'input', id: 'size', label: 'Size', kind: 'number', value: String(size) },
      { type: 'input', id: 'legs', label: 'Custom legs', kind: 'text', value: legsText(legs) },
      ...frames,
    ],
    legs.length && forward > 0 ? payoffSummary(legs, forward) : 'No priced legs on this snapshot',
  )
  if (legs.length) figure.legs = legRows(legs, meta.name)
  figure.choices = payoffChoices(allRows)
  const venue = venueToken(book?.docs?.[0]?.venue)
  const stamp = legs.map((leg) => leg.expiry).find((item) => item != null) ?? expiry
  if (venue && stamp != null && meta.name) {
    figure.live = { venue, currency: meta.name, expiryYmd: expiryYmd(stamp) }
  }
  return figure
}

function tradeSize(raw) {
  const explicit = finite(raw.size)
  if (explicit != null && explicit !== 0) return explicit
  const qty = finite(raw.quantity) ?? finite(raw.qty) ?? finite(raw.amount) ?? 1
  if (!(qty > 0)) return null
  const action = String(raw.action || raw.side || 'buy').toLowerCase()
  return action === 'sell' || action === 'short' ? -qty : qty
}

/** Payoff of the option orders a dry-run would send. No buttons, so the chart stays on those premiums. */
export function payoffFromTrades(request = {}) {
  const name = String(request.underlying || '').trim().toUpperCase()
  const spot = finite(request.spot) ?? finite(request.forward) ?? 0
  const structure = String(request.structure || 'custom')
  const legs = []
  for (const raw of request.legs ?? []) {
    const strike = finite(raw?.strike)
    const size = tradeSize(raw)
    if (strike == null || size == null) continue
    const type = String(raw.type || '').toLowerCase() === 'put' ? 'put' : 'call'
    legs.push({
      type,
      strike,
      size,
      expiry: finite(raw.expiry),
      premium: finite(raw.premium) ?? finite(raw.price) ?? finite(raw.mark) ?? finite(raw.limitPrice) ?? 0,
      delta: finite(raw.delta),
      gamma: finite(raw.gamma),
      vega: finite(raw.vega),
      theta: finite(raw.theta),
    })
  }
  const capped = legs.slice(0, 12)
  const when = finite(request.when)
  const meta = { name, when: when == null ? '' : clock(when) }
  const values = capped.length && spot > 0 ? payoffValues(capped, spot) : []
  const figure = vega(
    payoffTitle(meta, structure, capped, null),
    'line',
    values,
    {
      x: axis('spot', 'quantitative', name || 'Spot'),
      y: axis('profit', 'quantitative', 'Profit'),
      color: axis('series', 'nominal', 'Series'),
    },
    [],
    capped.length && spot > 0 ? payoffSummary(capped, spot) : 'No priced legs',
  )
  if (capped.length) figure.legs = legRows(capped, name)
  const venue = venueToken(request.venue || 'derive')
  if (venue) figure.venue = venue
  return figure
}

function smileRows(rows, expiry) {
  const slice = []
  for (const row of rows) {
    if (finite(row.expiry) !== expiry) continue
    if (finite(row.strike) == null) continue
    slice.push(row)
  }
  const forward = forwardOf(slice) ?? 0
  const byStrike = new Map()
  for (const row of slice) {
    const strike = finite(row.strike)
    const listed = byStrike.get(strike) ?? []
    listed.push(row)
    byStrike.set(strike, listed)
  }
  const values = []
  for (const [strike, listed] of [...byStrike.entries()].sort((a, b) => a[0] - b[0])) {
    const wanted = strike < forward ? 'put' : 'call'
    const row = listed.find((item) => item.type === wanted) ?? listed.find((item) => item.type === 'call' || item.type === 'put')
    if (!row) continue
    const iv = finite(row.iv)
    const bidIv = finite(row.bidIv)
    const askIv = finite(row.askIv)
    if (iv != null) values.push({ strike, iv, series: 'mark' })
    if (bidIv > 0) values.push({ strike, iv: bidIv, series: 'bid' })
    if (askIv > 0) values.push({ strike, iv: askIv, series: 'ask' })
  }
  return values
}

function smileFigure(book, expiry, frames, meta) {
  const values = smileRows(tickersOf(book.docs), expiry)
  return vega(
    heading(['Smile', meta.name, meta.when, expiry == null ? '' : `exp ${clock(expiry)}`]),
    'line',
    values,
    {
      x: axis('strike', 'quantitative', 'Strike'),
      y: axis('iv', 'quantitative', 'Implied vol'),
      color: axis('series', 'nominal', 'Series'),
    },
    frames,
  )
}

function curves3d(points, alongKey, curveKey, zKey) {
  const curves = new Map()
  for (const point of points) {
    const curve = point[curveKey]
    const along = point[alongKey]
    const z = point[zKey]
    if (curve == null || along == null || z == null) continue
    const bucket = curves.get(curve) ?? new Map()
    if (!bucket.has(along)) bucket.set(along, z)
    curves.set(curve, bucket)
  }
  const x = []
  const y = []
  const z = []
  for (const curve of [...curves.keys()].sort((a, b) => a - b)) {
    if (x.length) {
      x.push(null)
      y.push(null)
      z.push(null)
    }
    for (const along of [...curves.get(curve).keys()].sort((a, b) => a - b)) {
      x.push(along)
      y.push(curve)
      z.push(curves.get(curve).get(along))
    }
  }
  return { type: 'scatter3d', x, y, z }
}

const SMILE_CURVES = 36
const SMILE_POINTS = 7000

function dayKey(unix) {
  const n = finite(unix)
  if (n == null) return ''
  const date = new Date(n * 1000)
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${date.getUTCFullYear()}-${month}-${day}`
}

function parseDay(stamp) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(stamp ?? '').trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const unix = Date.UTC(year, month - 1, day) / 1000
  const check = new Date(unix * 1000)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  return unix
}

function smileCurveCap(strikes) {
  const byPoints = Math.max(1, Math.floor((SMILE_POINTS + 1) / (Math.max(1, strikes) + 1)))
  return Math.min(SMILE_CURVES, byPoints)
}

function sampledLength(count, skip) {
  if (count <= 0) return 0
  if (skip <= 1) return count
  const last = count - 1
  const covered = Math.floor(last / skip) * skip
  return Math.floor(last / skip) + 1 + (covered === last ? 0 : 1)
}

function smileStride(count, cap, asked) {
  const parsed = finite(asked)
  let skip = Math.max(1, Math.floor(parsed == null || parsed < 1 ? 1 : parsed))
  while (sampledLength(count, skip) > cap) skip += 1
  return skip
}

function takeEvery(items, skip) {
  if (skip <= 1 || items.length <= 1) return items
  const out = []
  for (let i = 0; i < items.length; i += skip) out.push(items[i])
  const last = items[items.length - 1]
  if (out[out.length - 1] !== last) out.push(last)
  return out
}

function ordinal(n) {
  const teen = n % 100
  if (teen >= 11 && teen <= 13) return `${n}th`
  if (n % 10 === 1) return `${n}st`
  if (n % 10 === 2) return `${n}nd`
  if (n % 10 === 3) return `${n}rd`
  return `${n}th`
}

function smileMarks(book, expiry) {
  return tickersOf(book.docs).some((row) => finite(row.expiry) === expiry && finite(row.iv) != null && finite(row.strike) != null)
}

function smileStrikes(book, expiry) {
  const seen = new Set()
  for (const row of tickersOf(book.docs)) {
    if (finite(row.expiry) !== expiry || finite(row.iv) == null) continue
    const strike = finite(row.strike)
    if (strike != null) seen.add(strike)
  }
  return seen.size
}

function counted(n, noun) {
  const one = noun.endsWith('s') ? noun.slice(0, -1) : noun
  return `${n} ${n === 1 ? one : noun}`
}

function historyWindow(tape, inputs, options = {}) {
  const now = finite(options.now) ?? Math.floor(Date.now() / 1000)
  const keep = options.keep ?? (() => true)
  const strikeCount = options.strikes ?? (() => 1)
  const noun = options.noun ?? 'snapshots'
  const eligible = tape.filter((book) => keep(book))
  const earliest = eligible[0]?.ts ?? tape[0]?.ts ?? now
  const min = dayKey(earliest)
  const max = dayKey(now)
  let from = dayKey(parseDay(inputs.from) ?? earliest)
  let to = dayKey(parseDay(inputs.to) ?? now)
  if (from < min) from = min
  if (from > max) from = max
  if (to < min) to = min
  if (to > max) to = max
  if (from > to) {
    const swap = from
    from = to
    to = swap
  }
  const start = parseDay(from)
  const end = Math.min(parseDay(to) + 86400 - 1, now)
  const ranged = eligible.filter((book) => book.ts >= start && book.ts <= end)
  const strikes = ranged.reduce((best, book) => Math.max(best, strikeCount(book)), 1)
  const skip = smileStride(ranged.length, smileCurveCap(strikes), inputs.skip)
  const chosen = takeEvery(ranged, skip)
  let caption = ''
  if (!chosen.length) caption = 'No snapshots in this range'
  else if (skip > 1 || noun === 'curves') caption = skip > 1 ? `Every ${ordinal(skip)} snapshot · ${counted(chosen.length, noun)}` : counted(chosen.length, noun)
  return { from, to, min, max, skip, ranged, books: chosen, caption }
}

function historyControls(window) {
  return [
    { type: 'input', id: 'from', label: 'From', kind: 'text', value: window.from, min: window.min, max: window.max },
    { type: 'input', id: 'to', label: 'To', kind: 'text', value: window.to, min: window.min, max: window.max },
    { type: 'input', id: 'skip', label: 'Skip', kind: 'number', value: String(window.skip) },
    { type: 'button', id: 'apply', label: 'Apply' },
  ]
}

function addHistoryCaption(figure, history) {
  if (!history?.caption) return figure
  if (!history.books.length) {
    figure.caption = history.caption
    return figure
  }
  figure.caption = [figure.caption, history.caption].filter(Boolean).join(' · ')
  return figure
}

function smile3dFigure(frames, expiry, booksAll, meta, caption) {
  const points = []
  for (const book of booksAll) {
    for (const row of tickersOf(book.docs)) {
      if (finite(row.expiry) !== expiry || finite(row.iv) == null || finite(row.strike) == null) continue
      points.push({ strike: finite(row.strike), time: book.ts, iv: finite(row.iv) })
    }
  }
  return plotly(
    heading(['Smile history', meta.name, expiry == null ? '' : `exp ${clock(expiry)}`]),
    [curves3d(points, 'strike', 'time', 'iv')],
    frames,
    caption,
  )
}

function surfaceFigure(book, frames, meta) {
  const points = []
  for (const row of tickersOf(book.docs)) {
    const strike = finite(row.strike)
    const expiry = finite(row.expiry)
    const iv = finite(row.iv)
    if (strike == null || expiry == null || iv == null) continue
    points.push({ strike, expiry, iv })
  }
  return plotly(
    heading(['Vol surface', meta.name, meta.when]),
    [curves3d(points, 'strike', 'expiry', 'iv')],
    frames,
  )
}

function interp(points, k) {
  if (!points.length) return null
  if (k <= points[0].k) return points[0].iv
  if (k >= points[points.length - 1].k) return points[points.length - 1].iv
  for (let i = 1; i < points.length; i += 1) {
    if (points[i].k < k) continue
    const span = points[i].k - points[i - 1].k
    const weight = span > 0 ? (k - points[i - 1].k) / span : 0
    return points[i - 1].iv + weight * (points[i].iv - points[i - 1].iv)
  }
  return null
}

function fitFailureCaption(failures) {
  const seen = new Set()
  const parts = []
  for (const row of failures ?? []) {
    const when = finite(row?.expiry) == null ? 'surface' : clock(row.expiry)
    const bit = `${when}: ${row?.reason ?? 'fit'}`
    if (seen.has(bit)) continue
    seen.add(bit)
    parts.push(bit)
  }
  return parts.join('; ')
}

function fittedSurface(book, frames, sliceExpiry, meta) {
  const now = book.ts
  const rows = tickersOf(book.docs).filter((row) => finite(row.iv) > 0 && finite(row.strike) > 0 && finite(row.expiry) != null)
  const fit = fitMarket(rows, { now, errorCap: 0.02 })
  const caption = fitFailureCaption(fit.failures)
  if (sliceExpiry != null) {
    const quoted = rows.filter((row) => finite(row.expiry) === sliceExpiry && finite(row.iv) != null)
    const curve = (fit.grids ?? []).find((grid) => grid.expiry === sliceExpiry)
    const values = []
    for (const row of quoted) values.push({ strike: finite(row.strike), iv: finite(row.iv), series: 'quoted' })
    for (const point of curve?.points ?? []) values.push({ strike: point.strike, iv: point.iv, series: 'fitted' })
    return vega(
      heading(['Fitted smile', meta.name, meta.when, `exp ${clock(sliceExpiry)}`, fit.model]),
      'line',
      values,
      {
        x: axis('strike', 'quantitative', 'Strike'),
        y: axis('iv', 'quantitative', 'Implied vol'),
        color: axis('series', 'nominal', 'Series'),
      },
      frames,
      caption,
    )
  }
  const curves = (fit.grids ?? []).map((grid) => ({
    expiry: grid.expiry,
    points: grid.points.map((point) => ({
      k: Math.log(point.strike / grid.forward),
      iv: point.iv,
    })).filter((point) => Number.isFinite(point.k)).sort((a, b) => a.k - b.k),
  })).filter((grid) => grid.points.length >= 2)
  const ks = []
  for (let i = 0; i < 16; i += 1) ks.push(-0.4 + (0.8 * i) / 15)
  const points = []
  for (const curve of curves) {
    for (const k of ks) {
      const iv = interp(curve.points, k)
      if (iv > 0) points.push({ k, expiry: curve.expiry, iv })
    }
  }
  return plotly(
    heading(['Fitted vol', meta.name, meta.when, fit.model]),
    [curves3d(points, 'k', 'expiry', 'iv')],
    frames,
    caption || (points.length ? '' : 'No expiry passed the fit'),
  )
}

const HESTON_POINTS = 80
const HESTON_STEPS = 16

function hestonExpiries(rows, now) {
  const groups = new Map()
  for (const row of rows) {
    const expiry = finite(row.expiry)
    const forward = finite(row.forward) ?? finite(row.index)
    if (expiry == null || !(forward > 0)) continue
    const time = finite(row.time) ?? (now == null ? null : yearFraction(now, expiry))
    if (!(time > 0)) continue
    const bucket = groups.get(expiry) ?? { expiry, time, forward }
    bucket.time = time
    bucket.forward = forward
    groups.set(expiry, bucket)
  }
  return [...groups.values()].sort((a, b) => a.expiry - b.expiry)
}

function hestonLogMoneyness() {
  const ks = []
  for (let i = 0; i < HESTON_STEPS; i += 1) ks.push(-0.4 + (0.8 * i) / (HESTON_STEPS - 1))
  return ks
}

function hestonIv(params, forward, time, k) {
  const strike = forward * Math.exp(k)
  const type = k < 0 ? 'put' : 'call'
  const priced = hestonPrice({
    type,
    spot: forward,
    strike,
    time,
    rate: 0,
    dividend: 0,
    v0: params.v0,
    kappa: params.kappa,
    theta: params.theta,
    sigma: params.sigma,
    rho: params.rho,
  }, HESTON_POINTS)
  if (!(priced.price > 0)) return null
  const solved = impliedVolBlack76({ type, strike, forward, price: priced.price, time, rate: 0 })
  return solved.iv > 0 ? solved.iv : null
}

function hestonSurface(book, frames, sliceExpiry, meta) {
  const now = book.ts
  const rows = tickersOf(book.docs).filter((row) => finite(row.iv) > 0 && finite(row.strike) > 0 && finite(row.expiry) != null)
  const fit = fitHeston(rows, { now, rate: 0, points: HESTON_POINTS, maxIter: 20 })
  const caption = !fit.heston
    ? (fit.reason || 'No Heston fit')
    : (fit.heston.feller ? '' : 'Feller condition fails')
  const slices = hestonExpiries(rows, now)
  const ks = hestonLogMoneyness()
  if (sliceExpiry != null) {
    const slice = slices.find((item) => item.expiry === sliceExpiry)
    const values = []
    for (const row of rows) {
      if (finite(row.expiry) !== sliceExpiry || finite(row.iv) == null) continue
      values.push({ strike: finite(row.strike), iv: finite(row.iv), series: 'quoted' })
    }
    if (fit.heston && slice) {
      for (const k of ks) {
        const iv = hestonIv(fit.heston, slice.forward, slice.time, k)
        if (!(iv > 0)) continue
        values.push({ strike: slice.forward * Math.exp(k), iv, series: 'heston' })
      }
    }
    return vega(
      heading(['Heston smile', meta.name, meta.when, `exp ${clock(sliceExpiry)}`]),
      'line',
      values,
      {
        x: axis('strike', 'quantitative', 'Strike'),
        y: axis('iv', 'quantitative', 'Implied vol'),
        color: axis('series', 'nominal', 'Series'),
      },
      frames,
      caption,
    )
  }
  const points = []
  if (fit.heston) {
    for (const slice of slices) {
      for (const k of ks) {
        const iv = hestonIv(fit.heston, slice.forward, slice.time, k)
        if (iv > 0) points.push({ k, expiry: slice.expiry, iv })
      }
    }
  }
  return plotly(
    heading(['Heston vol', meta.name, meta.when]),
    [curves3d(points, 'k', 'expiry', 'iv')],
    frames,
    caption || (points.length ? '' : 'No Heston fit'),
  )
}

function atmIv(rows, expiry) {
  const slice = rows.filter((row) => finite(row.expiry) === expiry && finite(row.iv) != null)
  const forward = forwardOf(slice)
  if (!(forward > 0)) return null
  const call = nearestStrike(slice, forward, 'call')
  const put = nearestStrike(slice, forward, 'put')
  const candidates = [call, put].filter((item) => item && item.distance / forward < 0.05)
  if (!candidates.length) return nearestStrike(slice, forward)?.row?.iv ?? null
  return candidates.reduce((sum, item) => sum + finite(item.row.iv), 0) / candidates.length
}

function termFigure(book, frames, meta) {
  const rows = tickersOf(book.docs)
  const values = []
  for (const expiry of expiriesOf(rows)) {
    const iv = finite(atmIv(rows, expiry))
    if (iv == null) continue
    values.push({ expiry, iv })
  }
  return vega(heading(['ATM term', meta.name, meta.when]), 'line', values, {
    x: axis('expiry', 'quantitative', 'Expiry'),
    y: axis('iv', 'quantitative', 'ATM implied vol'),
  }, frames)
}

function riskFigure(book, frames, meta) {
  const smile = optionSmile(tickersOf(book.docs))
  const values = []
  for (const slice of smile.expiries) {
    if (slice.expiry == null) continue
    const points = slice.points ?? []
    const forward = forwardOf(points)
    const atm = forward ? nearestStrike(points, forward)?.row : null
    const callIv = nearestCallPut(points, 0.25)
    const putIv = nearestCallPut(points, -0.25)
    const atmVol = finite(atm?.iv)
    const fly = callIv == null || putIv == null || atmVol == null ? null : ((callIv + putIv) / 2) - atmVol
    if (slice.riskReversal25 != null) values.push({ expiry: slice.expiry, value: slice.riskReversal25, series: 'risk reversal' })
    if (fly != null && Number.isFinite(fly)) values.push({ expiry: slice.expiry, value: fly, series: 'butterfly' })
  }
  return vega(heading(['25-delta', meta.name, meta.when]), 'line', values, {
    x: axis('expiry', 'quantitative', 'Expiry'),
    y: axis('value', 'quantitative', 'Vol points'),
    color: axis('series', 'nominal', 'Series'),
  }, frames)
}

function nearestCallPut(points, target) {
  const type = target > 0 ? 'call' : 'put'
  let best = null
  for (const point of points) {
    if (point.type !== type || finite(point.delta) == null || finite(point.iv) == null) continue
    const distance = Math.abs(point.delta - target)
    if (!best || distance < best.distance) best = { distance, iv: point.iv }
  }
  return best && best.distance <= 0.1 ? best.iv : null
}

function oiStrikeFigure(book, expiry, frames, meta) {
  const values = []
  for (const row of tickersOf(book.docs)) {
    if (finite(row.expiry) !== expiry) continue
    const oi = finite(row.openInterest)
    const strike = finite(row.strike)
    if (oi == null || strike == null || (row.type !== 'call' && row.type !== 'put')) continue
    values.push({ strike, openInterest: oi, side: row.type })
  }
  return vega(heading(['Open interest', meta.name, meta.when, expiry == null ? '' : `exp ${clock(expiry)}`]), 'bar', values, {
    x: axis('strike', 'quantitative', 'Strike'),
    y: axis('openInterest', 'quantitative', 'Open interest'),
    color: axis('side', 'nominal', 'Side'),
  }, frames, values.length ? '' : 'This snapshot has no open interest')
}

function oiExpiryFigure(book, frames, meta) {
  const totals = new Map()
  for (const row of tickersOf(book.docs)) {
    const expiry = finite(row.expiry)
    const oi = finite(row.openInterest)
    if (expiry == null || oi == null) continue
    const slot = totals.get(expiry) ?? { call: 0, put: 0 }
    if (row.type === 'call') slot.call += oi
    else if (row.type === 'put') slot.put += oi
    totals.set(expiry, slot)
  }
  const values = []
  for (const [expiry, slot] of [...totals.entries()].sort((a, b) => a[0] - b[0])) {
    values.push({ expiry, openInterest: slot.call, series: 'call' })
    values.push({ expiry, openInterest: slot.put, series: 'put' })
    values.push({ expiry, openInterest: slot.call + slot.put, series: 'total' })
  }
  return vega(heading(['Open interest by expiry', meta.name, meta.when]), 'line', values, {
    x: axis('expiry', 'quantitative', 'Expiry'),
    y: axis('openInterest', 'quantitative', 'Open interest'),
    color: axis('series', 'nominal', 'Series'),
  }, frames, values.length ? '' : 'This snapshot has no open interest')
}

/**
 * One options figure. documents are snapshot JSON objects for one venue and underlying.
 * action is { button, inputs } after a control click, and absent on the first call.
 */
export function optionsFigure(documents, request = {}) {
  const chart = String(request.chart || '')
  if (!CHARTS.includes(chart)) throw new Error(`chart must be one of ${CHARTS.join(', ')}`)
  const tape = books(documents)
  if (!tape.length) throw new Error('no option snapshots')
  const action = request.action ?? null
  const button = buttonOf(action)
  const inputs = inputsOf(action)
  const askedTime = finite(inputs.snapshot)
  const askedExpiry = finite(inputs.expiry)
  let history = null
  let times
  let timeIndex
  let timeStep = 1
  let book
  let expiries
  let expiryIndex
  let expiry
  if (chart === 'payoff') {
    times = tape.map((item) => item.ts)
    timeIndex = askedTime == null ? times.length - 1 : times.indexOf(askedTime)
    if (timeIndex < 0) timeIndex = times.length - 1
    timeIndex = stepIndex(timeIndex, times.length, button, 'prevSnapshot', 'nextSnapshot')
    book = tape[timeIndex]
    expiries = expiriesOf(tickersOf(book.docs))
  } else if (chart === 'smile3d') {
    const dated = historyWindow(tape, inputs)
    const anchor = dated.ranged[dated.ranged.length - 1] ?? tape[tape.length - 1]
    expiries = expiriesOf(tickersOf(anchor.docs))
    expiryIndex = askedExpiry == null ? 0 : expiries.indexOf(askedExpiry)
    if (expiryIndex < 0) expiryIndex = 0
    expiryIndex = stepIndex(expiryIndex, Math.max(expiries.length, 1), button, 'prevExpiry', 'nextExpiry')
    expiry = expiries[expiryIndex] ?? null
    history = historyWindow(tape, inputs, {
      keep: (item) => smileMarks(item, expiry),
      strikes: (item) => smileStrikes(item, expiry),
      noun: 'curves',
    })
    times = history.books.map((item) => item.ts)
    timeIndex = Math.max(0, times.length - 1)
    book = history.ranged[history.ranged.length - 1] ?? anchor
  } else if (chart === 'oiStrike' || chart === 'oiExpiry') {
    times = tape.map((item) => item.ts)
    timeIndex = askedTime == null ? times.length - 1 : times.indexOf(askedTime)
    if (timeIndex < 0) timeIndex = times.length - 1
    timeStep = wholeStep(inputs.step)
    if (button === 'apply') timeIndex = snapshotOnDay(times, inputs.asof || dayKey(times[timeIndex]))
    else timeIndex = moveIndex(timeIndex, times.length, button, 'prevSnapshot', 'nextSnapshot', timeStep)
    book = tape[timeIndex]
    expiries = expiriesOf(tickersOf(book.docs))
  } else {
    history = historyWindow(tape, inputs)
    times = history.books.map((item) => item.ts)
    timeIndex = askedTime == null ? times.length - 1 : times.indexOf(askedTime)
    if (timeIndex < 0) timeIndex = Math.max(0, times.length - 1)
    timeIndex = stepIndex(timeIndex, times.length, button, 'prevSnapshot', 'nextSnapshot')
    book = history.books[timeIndex] ?? { ts: tape[tape.length - 1].ts, docs: [] }
    expiries = expiriesOf(tickersOf(book.docs))
  }
  if (chart !== 'smile3d') {
    expiryIndex = askedExpiry == null ? 0 : expiries.indexOf(askedExpiry)
    if (expiryIndex < 0) expiryIndex = 0
    expiryIndex = stepIndex(expiryIndex, Math.max(expiries.length, 1), button, 'prevExpiry', 'nextExpiry')
    expiry = expiries[expiryIndex] ?? null
  }
  const snapshotFrames = frameButtons(timeIndex, times.length, 'prevSnapshot', 'nextSnapshot', 'Prev', 'Next')
  const expiryFrames = frameButtons(expiryIndex, expiries.length, 'prevExpiry', 'nextExpiry', 'Prev expiry', 'Next expiry')
  const both = [
    ...frameButtons(timeIndex, times.length, 'prevSnapshot', 'nextSnapshot', 'Prev time', 'Next time'),
    ...expiryFrames,
  ]
  const meta = { name: assetName(book, request), when: clock(book.ts) }
  const state = [
    { type: 'input', id: 'snapshot', label: 'Snapshot', kind: 'number', value: String(book.ts) },
  ]
  if (expiry != null) state.push({ type: 'input', id: 'expiry', label: 'Expiry', kind: 'number', value: String(expiry) })
  const withState = (controls) => [...state, ...controls]
  const withHistory = (controls) => [...state, ...(history ? historyControls(history) : []), ...controls]
  let figure
  if (chart === 'payoff') figure = payoffFigure(book, action, withState(both), meta, expiry)
  else if (chart === 'smile') figure = addHistoryCaption(smileFigure(book, expiry, withHistory(both), meta), history)
  else if (chart === 'smile3d') {
    figure = smile3dFigure(withHistory(expiryFrames), expiry, history.books, meta, history.caption)
  }
  else if (chart === 'surface') figure = addHistoryCaption(surfaceFigure(book, withHistory(snapshotFrames), meta), history)
  else if (chart === 'surfaceFit') {
    let view = inputs.view === 'slice' ? 'slice' : 'surface'
    if (button === 'slice') view = view === 'slice' ? 'surface' : 'slice'
    if (button === 'prevExpiry' || button === 'nextExpiry') view = 'slice'
    const fitFrames = view === 'slice' ? both : snapshotFrames
    figure = addHistoryCaption(fittedSurface(book, withHistory(fitFrames), view === 'slice' ? expiry : null, meta), history)
    figure.controls = [
      { type: 'input', id: 'view', label: 'View', kind: 'text', value: view },
      { type: 'button', id: 'slice', label: view === 'slice' ? 'Surface' : 'Slice' },
      ...figure.controls,
    ]
  } else if (chart === 'heston') {
    let view = inputs.view === 'slice' ? 'slice' : 'surface'
    if (button === 'slice') view = view === 'slice' ? 'surface' : 'slice'
    if (button === 'prevExpiry' || button === 'nextExpiry') view = 'slice'
    const fitFrames = view === 'slice' ? both : snapshotFrames
    figure = addHistoryCaption(hestonSurface(book, withHistory(fitFrames), view === 'slice' ? expiry : null, meta), history)
    figure.controls = [
      { type: 'input', id: 'view', label: 'View', kind: 'text', value: view },
      { type: 'button', id: 'slice', label: view === 'slice' ? 'Surface' : 'Slice' },
      ...figure.controls,
    ]
  } else if (chart === 'term') figure = addHistoryCaption(termFigure(book, withHistory(snapshotFrames), meta), history)
  else if (chart === 'risk') figure = addHistoryCaption(riskFigure(book, withHistory(snapshotFrames), meta), history)
  else if (chart === 'oiStrike') figure = oiStrikeFigure(book, expiry, [...state, ...oiTimeControls(times, timeIndex, timeStep), ...expiryFrames], meta)
  else figure = oiExpiryFigure(book, [...state, ...oiTimeControls(times, timeIndex, timeStep)], meta)
  const venue = venueToken(book?.docs?.[0]?.venue)
  if (venue) figure.venue = venue
  return figure
}
