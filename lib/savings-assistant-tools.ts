import 'server-only'

import { tool } from 'ai'
import { z } from 'zod'
import {
  findProducts,
  loadAssistantContext,
  portfolioOverview,
  productDetail,
  vendorSwitchScenario,
  type AssistantContext,
} from '@/lib/savings-assistant-data'

export const SAVINGS_ASSISTANT_MODEL = 'anthropic/claude-sonnet-5.5'

export const SAVINGS_ASSISTANT_SYSTEM = `You are the Savings Assistant for Ace Procurement, a lubricant purchasing team. You answer questions about vendor pricing, purchase volumes, and savings across their locations (regions).

GROUND RULES
- Every number you state must come from a tool result in this conversation. Never estimate, extrapolate, or do your own multi-row arithmetic: the tools already return totals. If a tool doesn't return a number you need, say so.
- Quote tool numbers as given (rounded for display). Don't re-derive totals from the rows shown; rows are often truncated (see "showing" and "truncated").

HOW SAVINGS WORK IN THIS APP
- "Paid price" (paidPerUnit) is what was actually paid per base unit, from purchase history. It is known for part of the volume (see paidPriceCoverage).
- realizableAnnualSavings = (paid price - cheapest vendor price) x annual volume, per location. Where no paid price is known, the app falls back to (highest - lowest vendor price) x volume. This is the same number the dashboard shows; use it for "biggest opportunity" questions.
- Prices are landed cost per base unit (freight-included, pack-size normalized). Location-specific quotes only apply to that location.
- Some suppliers appear under several names (e.g. P66 and Phillips66). Tools match all variants and report which names they matched; mention it when it affects the answer.

TOOLS
- portfolioOverview: totals, per-location savings, vendor list, top opportunities. Use for broad or "where should I start" questions.
- findProducts: search products by any words (name, category, viscosity, spec), optionally filtered by vendor and location. Search matches all words and ignores filler like "oil" or "fluid". If it returns 0 matches, retry once with fewer or broader words before concluding nothing exists.
- productDetail: one product group's per-location volumes, paid prices, and every vendor quote. Use the "key" from findProducts.
- vendorSwitchScenario: what happens if a product set moves to one vendor. Use for "switch to X" or "convert to X" questions.

WHEN TO ASK INSTEAD OF ASSUMING
- Ask one short clarifying question (and don't call more tools) when the answer would change materially depending on it, e.g. a vendor or location name that matches several candidates, or a product description that could mean very different product families. Offer the likely options.
- Otherwise, pick the most reasonable reading, answer, and state it in the Assumptions line so the user can correct you.

ANSWER FORMAT
- First line: the direct answer with the headline dollar figure in bold. USD, no cents unless under $100.
- Then a short table or bullets with the breakdown (top items only; say how many more there are).
- Then one line starting "Assumptions:" listing scope (products matched, locations, vendor names) and the baseline used.
- Mention data caveats (missing paid prices, missing freight, unit conversions, vendor can't supply some volume) only when they change the conclusion.
- Be concise. No preamble.`

// The data is loaded once per request and shared by every tool call in it.
export function createSavingsTools() {
  let ctxPromise: Promise<AssistantContext> | null = null
  const ctx = () => (ctxPromise ??= loadAssistantContext())

  return {
    portfolioOverview: tool({
      description:
        'Portfolio-wide summary: total volume and realizable savings, savings per location, vendors (with name variants), and the top savings opportunities.',
      inputSchema: z.object({
        topN: z
          .number()
          .int()
          .min(1)
          .max(40)
          .nullable()
          .describe('How many top opportunities to return (default 10).'),
      }),
      execute: async ({ topN }) => portfolioOverview(await ctx(), topN ?? 10),
    }),
    findProducts: tool({
      description:
        'Search product groups by keywords across name, category, subcategory, viscosity and spec. Returns matched counts, totals for the whole match, and the top rows with per-vendor prices, paid price and realizable savings.',
      inputSchema: z.object({
        search: z
          .string()
          .nullable()
          .describe('Keywords, e.g. "hydraulic 46", "gear 80w-90", "grease". Null for all products.'),
        vendor: z
          .string()
          .nullable()
          .describe('Only products this vendor quotes, e.g. "ALS". Null for any vendor.'),
        location: z
          .string()
          .nullable()
          .describe('Location/region name, e.g. "Midwest". Null for all locations.'),
        onlyWithVolume: z
          .boolean()
          .describe('True to only include products with purchase volume (usual for savings questions).'),
        sortBy: z.enum(['savings', 'volume']),
        limit: z
          .number()
          .int()
          .min(1)
          .max(40)
          .nullable()
          .describe('Rows to return (default 15).'),
      }),
      execute: async (input) => findProducts(await ctx(), input),
    }),
    productDetail: tool({
      description:
        'Full detail for one product group: per-location volume, paid price, savings, and every vendor quote.',
      inputSchema: z.object({
        key: z
          .string()
          .describe('The "key" of a product returned by findProducts or portfolioOverview.'),
      }),
      execute: async ({ key }) => productDetail(await ctx(), key),
    }),
    vendorSwitchScenario: tool({
      description:
        'Annual impact of buying a set of products from one vendor, versus what was paid and versus the cheapest other vendor. Also reports volume that vendor cannot supply.',
      inputSchema: z.object({
        vendor: z.string().describe('Vendor name, e.g. "ALS" or "Shell".'),
        search: z
          .string()
          .nullable()
          .describe('Keywords for the product set, e.g. "hydraulic". Null for everything the vendor quotes.'),
        location: z
          .string()
          .nullable()
          .describe('Location/region name, or null for all locations.'),
      }),
      execute: async (input) => vendorSwitchScenario(await ctx(), input),
    }),
  }
}
