#!/usr/bin/env node
/*
 * Optional options-analysis MCP server.
 * It is not part of the built-in continuum server. A node loads it from the catalog.
 */

import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'
import {
  assessOption,
  assessOptionRange,
  impliedVolatility,
  listStoredOptions,
  priceOptions,
  smileFor,
} from './analyze.js'
import { openOptionsDatabase, userFolderFromEnv } from './db.js'

const venue = z.enum(['derive', 'rysk', 'paradex'])
const model = z.enum(['black76', 'black-scholes', 'binomial', 'barone-adesi-whaley', 'heston', 'svi'])
const weight = z.enum(['none', 'openInterest', 'volume'])

const common = {
  venue,
  underlying: z.string().describe('Underlying name, such as ETH.'),
  asOf: z.number().optional().describe('Latest snapshot at or before this unix time. Omit for the newest.'),
  rate: z.number().optional().describe('Continuous risk-free rate. Default 0.'),
}

const filter = {
  strike: z.number().optional(),
  expiry: z.number().optional().describe('Expiry as unix seconds.'),
  type: z.enum(['call', 'put']).optional(),
}

function text(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

function failure(error) {
  return {
    isError: true,
    content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
  }
}

function run(fn) {
  return async (input) => {
    let store
    try {
      store = openOptionsDatabase(userFolderFromEnv())
      return text(fn(store, input))
    } catch (error) {
      return failure(error)
    } finally {
      store?.close()
    }
  }
}

export function createOptionsAnalysisServer() {
  const server = new McpServer({ name: 'options-analysis', version: '0.1.3' })
  server.registerTool(
    'list_stored_options',
    {
      description: 'List Derive, Rysk, and Paradex underlyings stored in the options database, with snapshot counts and the latest time.',
      inputSchema: z.object({}).strict(),
    },
    run((store) => listStoredOptions(store)),
  )
  server.registerTool(
    'price_options',
    {
      description: 'Price stored options with black76, black-scholes, binomial, barone-adesi-whaley, heston, or svi. SVI is refused on an expiry with fewer than six strikes. cheap means the model is above the ask. rich means it is below the bid.',
      inputSchema: z.object({ ...common, ...filter, model }).strict(),
    },
    run((store, input) => priceOptions(store, input)),
  )
  server.registerTool(
    'implied_volatility',
    {
      description: 'Venue implied vol when the snapshot has one, plus implied vol inverted from the mark. Rysk has no venue vol. Paradex stores mark implied vol.',
      inputSchema: z.object({ ...common, ...filter }).strict(),
    },
    run((store, input) => impliedVolatility(store, input)),
  )
  server.registerTool(
    'option_smile',
    {
      description: 'Smile and smirk for one expiry or the whole snapshot. A thick expiry also gets an SVI fit. quoteStrikes reads that curve at strikes that are not listed. weight openInterest or volume on Derive and Paradex. minOpenInterest and minVolume skip thin strikes. Rysk has no liquidity fields, so a requested weight is ignored.',
      inputSchema: z.object({
        ...common,
        expiry: z.number().optional(),
        weight: weight.optional(),
        minOpenInterest: z.number().optional(),
        minVolume: z.number().optional(),
        quoteStrikes: z.array(z.number()).optional().describe('Strikes to quote from the SVI curve, including ones that are not listed.'),
      }).strict(),
    },
    run((store, input) => smileFor(store, input)),
  )
  server.registerTool(
    'assess_option',
    {
      description: 'One stored contract: model price, implied vol, Greeks the engine can produce, and cheap, rich, or inside versus the stored quote.',
      inputSchema: z.object({
        ...common,
        model,
        strike: z.number(),
        expiry: z.number(),
        type: z.enum(['call', 'put']),
      }).strict(),
    },
    run((store, input) => assessOption(store, input)),
  )
  server.registerTool(
    'assess_option_range',
    {
      description: 'Assess a strike span, an expiry span, or a delta band. Returns each row plus counts of cheap, rich, and inside.',
      inputSchema: z.object({
        ...common,
        model,
        strikeMin: z.number().optional(),
        strikeMax: z.number().optional(),
        expiryMin: z.number().optional(),
        expiryMax: z.number().optional(),
        minDelta: z.number().optional().describe('Minimum absolute delta.'),
        maxDelta: z.number().optional().describe('Maximum absolute delta.'),
        type: z.enum(['call', 'put']).optional(),
      }).strict(),
    },
    run((store, input) => assessOptionRange(store, input)),
  )
  return server
}

function invokedPath() {
  const invoked = process.argv[1]
  if (!invoked) return ''
  try {
    return realpathSync(invoked)
  } catch {
    return invoked
  }
}

if (invokedPath() && import.meta.url === pathToFileURL(invokedPath()).href) {
  serveStdio(() => createOptionsAnalysisServer(), {
    onerror(error) {
      console.error(error)
    },
  })
}
