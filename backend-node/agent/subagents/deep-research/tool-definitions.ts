export const DEEP_RESEARCH_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'research_web_search',
      description:
        'Runs one web search query and returns up to 6 results (title, url, snippet). Call this several times ' +
        'with DIFFERENT phrasings/angles for a broad research question -- one query rarely surfaces every relevant ' +
        'source. Use research_fetch_page afterward to actually read a promising result\'s full content, a snippet ' +
        'alone is not enough to cite as a fact.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'research_fetch_page',
      description:
        'Fetches a real page (JS-rendered, not just a raw HTTP response) and returns its actual text content, so ' +
        'you can read what it really says before citing it. Content is truncated for a very long page -- enough to ' +
        'judge relevance and pull the real facts, not necessarily the entire page.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url']
      }
    }
  }
];
