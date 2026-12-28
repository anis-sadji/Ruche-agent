export const SCRAPING_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'scrape_url',
      description:
        'Crawls ONE page and saves its content as clean, LLM-ready Markdown to a file (boilerplate/nav/scripts ' +
        'already stripped out). Returns the real file path plus a short preview. Prefer this over web_get_text ' +
        'when you need a persisted, reusable extract of a page rather than a one-off read.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          save_path: { type: 'string', description: 'Optional filename/path. A name is auto-generated from the URL if omitted.' }
        },
        required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'scrape_urls_batch',
      description:
        'Crawls multiple independent pages in parallel and saves all their Markdown content into ONE combined ' +
        'file (one section per URL). Max 30 URLs per call -- split a larger list into several calls. Use this ' +
        'instead of calling scrape_url repeatedly when you already have the full list of URLs up front.',
      parameters: {
        type: 'object',
        properties: {
          urls: { type: 'array', items: { type: 'string' }, description: 'Up to 30 URLs.' },
          save_path: { type: 'string', description: 'Optional filename/path for the combined output file.' }
        },
        required: ['urls']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'scrape_extract_structured',
      description:
        'Extracts repeated structured data (a list/table of items -- prices, titles, links...) from ONE page using ' +
        'a CSS schema, returned as real JSON. Much more reliable than parsing raw Markdown by hand for anything ' +
        'repetitive. The schema: baseSelector is the CSS selector matching EACH repeated item (e.g. "div.product"), ' +
        'fields is a list of {name, selector, type: "text"|"attribute"[, attribute: "href"/"src"/...]} extracted ' +
        'relative to each matched item.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          schema: {
            type: 'object',
            description: 'e.g. {"baseSelector":"div.product","fields":[{"name":"title","selector":"h2","type":"text"},{"name":"link","selector":"a","type":"attribute","attribute":"href"}]}',
            properties: {
              baseSelector: { type: 'string' },
              fields: { type: 'array', items: { type: 'object' } }
            },
            required: ['baseSelector', 'fields']
          }
        },
        required: ['url', 'schema']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'scrape_deep_crawl',
      description:
        'Crawls a whole section of a site starting from one URL, following links breadth-first, and saves every ' +
        'page it visits as combined Markdown (one section per page, tagged with its crawl depth). Bounded by ' +
        'max_depth (<=3) and max_pages (<=40) to stay fast and local -- for a single page use scrape_url instead.',
      parameters: {
        type: 'object',
        properties: {
          start_url: { type: 'string' },
          max_depth: { type: 'number', description: 'How many link-hops beyond the start page. Defaults to 1, capped at 3.' },
          max_pages: { type: 'number', description: 'Total page budget for the whole crawl. Defaults to 10, capped at 40.' },
          same_domain_only: { type: 'boolean', description: 'Stay on the start URL\'s domain (recommended). Defaults to true.' },
          save_path: { type: 'string', description: 'Optional filename/path for the combined output file.' }
        },
        required: ['start_url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'scrape_screenshot',
      description: 'Loads a page and saves a full-page PNG screenshot of it. Returns the real file path.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' }, save_path: { type: 'string' } },
        required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'scrape_export_pdf',
      description: 'Loads a page and exports it as a PDF file. Returns the real file path.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' }, save_path: { type: 'string' } },
        required: ['url']
      }
    }
  }
];
