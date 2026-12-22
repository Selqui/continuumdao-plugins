import { openOptionsDatabase, optionsFigure } from '@continuumdao/quantlib'
import { optionsDatabaseReady, userFolderFromEntrypoint } from './userFolder.js'

const CHARTS = ['payoff', 'smile', 'smile3d', 'surface', 'surfaceFit', 'heston', 'term', 'risk', 'oiStrike', 'oiExpiry']
const VENUES = ['derive', 'rysk', 'paradex']

export async function showOptionsChart(userFolder, args) {
  const chart = String(args?.chart ?? '').trim()
  const venue = String(args?.venue ?? '').trim().toLowerCase()
  const underlying = String(args?.underlying ?? '').trim().toUpperCase()
  if (!underlying) throw new Error('underlying is required')
  if (!VENUES.includes(venue)) throw new Error('venue must be derive, rysk, or paradex')
  if (!optionsDatabaseReady(userFolder)) throw new Error('options database is missing')
  const db = openOptionsDatabase(userFolder)
  try {
    const history = db.history(venue, underlying).map((row) => row.document)
    const figure = optionsFigure(history, { chart, venue, underlying, action: args?.action ?? null })
    return JSON.stringify(figure)
  } finally {
    db.close()
  }
}

export default async function plugin(pi) {
  pi.registerTool({
    name: 'show_options_chart',
    description: 'Draw one options chart from the stored snapshots. chart is payoff, smile, smile3d, surface, surfaceFit, heston, term, risk, oiStrike, or oiExpiry. The first call has no action. A later call from a figure button sends action.button and action.inputs. Reads options.sqlite. Does not write it and does not sign.',
    parameters: {
      type: 'object',
      properties: {
        chart: { type: 'string', description: `One of ${CHARTS.join(', ')}.` },
        venue: { type: 'string', description: 'derive, rysk, or paradex. Required. Reads the snapshots stored for that venue.' },
        underlying: { type: 'string', description: 'Underlying currency, such as ETH.' },
        action: {
          type: 'object',
          description: 'Present when a figure button was clicked. button is the control id. inputs are the current control values.',
        },
      },
      required: ['chart', 'underlying', 'venue'],
    },
    async execute(args) {
      return showOptionsChart(userFolderFromEntrypoint(import.meta.url), args)
    },
  })
}
