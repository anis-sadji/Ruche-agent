export const PRICING_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'pricing_find_product',
      description:
        'Searches for a product (by name or EAN barcode) and returns its price(s) if they can be detected ' +
        'automatically -- a page can expose several prices at once (pack sizes, promo vs regular, variants), all ' +
        'are returned, not just one -- plus the real page text so you can read the price yourself if detection ' +
        "finds nothing. Give site_url for a specific store/competitor's site; omit it for a general web search " +
        "(useful when you don't know who sells it, or for personal shopping across the whole web).",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Product name or EAN barcode.' },
          site_url: {
            type: 'string',
            description:
              'Optional. Either a bare domain (searches within that site) OR a full URL directly to the product ' +
              "page (fetched immediately, no search needed -- use this whenever you already know the exact page)."
          }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pricing_compare',
      description:
        'Finds the SAME product across several specific sites (competitors/stores) and returns a side-by-side ' +
        'result, fetched in parallel. At least 10 sites are always accepted; beyond that use your own judgment ' +
        'on how many is reasonable for the task rather than splitting unnecessarily.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Product name or EAN barcode.' },
          sites: { type: 'array', items: { type: 'string' }, description: 'Site URLs/domains to compare across (at least 10 always accepted).' }
        },
        required: ['query', 'sites']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pricing_bulk_compare',
      description:
        'Mass benchmark: checks MANY products across MANY sites in one call, all fetched in parallel -- for a ' +
        'real competitive-monitoring sweep (e.g. a whole product list against several competitors) rather than ' +
        'one product at a time. At least 15 items are always accepted; beyond that use your own judgment on how ' +
        'many is reasonable rather than splitting unnecessarily.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                query: { type: 'string', description: 'Product name or EAN barcode.' },
                sites: { type: 'array', items: { type: 'string' }, description: 'Optional specific sites for this product -- omit for a general search.' }
              },
              required: ['query']
            }
          }
        },
        required: ['items']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pricing_find_deals',
      description:
        'Searches for promo codes / discount coupons / good deals related to a product or site. Best-effort only ' +
        '-- returns candidate codes/pages found, NONE are verified to actually still work (that would need going ' +
        'through a real checkout on the target site). Say this limitation explicitly when reporting results.',
      parameters: { type: 'object', properties: { query: { type: 'string' }, site_url: { type: 'string' } }, required: ['query'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pricing_track_add',
      description: 'Adds a product to the persistent watchlist, to check its price again later (across future conversations, not just this one).',
      parameters: {
        type: 'object',
        properties: {
          alias: { type: 'string', description: 'A short name to refer to this tracked item later.' },
          query: { type: 'string', description: 'Product name or EAN barcode.' },
          site_url: { type: 'string', description: 'Optional: a specific site to track it on.' }
        },
        required: ['alias', 'query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pricing_track_list',
      description: 'Lists every product currently on the watchlist.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pricing_track_remove',
      description: 'Removes a product from the watchlist (its price history is kept).',
      parameters: { type: 'object', properties: { alias: { type: 'string' } }, required: ['alias'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pricing_track_check',
      description:
        'Re-checks the current price of one (or, if alias is omitted, every) watched item, records it in the ' +
        'history, and reports any change since the last check. Note: this only checks when called -- it does not ' +
        'push a notification on its own; there is no background/scheduled alerting yet.',
      parameters: { type: 'object', properties: { alias: { type: 'string', description: 'Omit to check everything on the watchlist.' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pricing_track_history',
      description: 'Shows the recorded price history over time for one tracked item.',
      parameters: { type: 'object', properties: { alias: { type: 'string' } }, required: ['alias'] }
    }
  }
];
