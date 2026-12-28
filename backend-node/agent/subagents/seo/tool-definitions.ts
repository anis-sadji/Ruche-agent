export const SEO_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'seo_audit_page',
      description:
        'Fetches a real page and audits its on-page SEO signals: title/meta description length, heading structure ' +
        '(exactly one h1 expected), image alt-text coverage, canonical tag, robots meta tag, Open Graph tags, ' +
        'structured data (JSON-LD), internal/external link counts, and word count. Returns concrete issues found ' +
        'AND what is already correct -- never a vague score.',
      parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'seo_check_technical',
      description: 'Checks domain-level technical SEO: HTTPS, robots.txt presence (and whether it references a sitemap), and sitemap.xml presence/validity at the default location.',
      parameters: { type: 'object', properties: { url: { type: 'string', description: 'Any URL on the domain to check.' } }, required: ['url'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'seo_check_ai_visibility',
      description:
        'Checks signals specific to being findable/quotable by AI answer engines (GEO/AEO -- Generative/Answer ' +
        'Engine Optimization, distinct from classic Google SEO): llms.txt presence, FAQ structured data, and ' +
        'whether the heading structure has gaps that make the page harder for an AI to outline cleanly.',
      parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'seo_compare_pages',
      description: 'Runs the same on-page audit as seo_audit_page across several URLs at once (e.g. your own page vs competitors) and returns them side by side. Max 10 URLs per call.',
      parameters: {
        type: 'object',
        properties: { urls: { type: 'array', items: { type: 'string' }, description: 'Up to 10 URLs to audit and compare.' } },
        required: ['urls']
      }
    }
  }
];
