import { type ToolDef } from '../../tools';

// Behind call_visuals_agent instead of the main loop's own flat list.
export const VISUALS_TOOL_DEFINITIONS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'create_chart',
      description:
        'Saves a bar, line, or pie chart as a standalone PNG FILE on disk. Do NOT use this just to show a chart ' +
        'in the conversation -- write a ```chart fenced code block instead (see system instructions), which ' +
        'renders inline in the chat immediately, the same way a ```mermaid diagram does. Only use this tool when ' +
        'an actual PNG file is specifically needed (e.g. to attach elsewhere, hand to another tool, or because ' +
        'the user explicitly asked for a saved file). Give category labels and one or more series of numeric ' +
        'values (multiple series draw grouped bars / multiple lines with a legend; pie charts use only the first ' +
        'series). An automatic undo checkpoint is saved first -- undo_last_change reverts it. Unlike documents, a ' +
        'bare filename here stays in the conversation\'s own workspace, NOT auto-filed into the user\'s Ruche ' +
        'folder -- it already shows inline with its own download button, downloading it is the user\'s choice, not ' +
        'automatic.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Where to save the chart, e.g. "chart.png".' },
          chartType: { type: 'string', enum: ['bar', 'line', 'pie'] },
          title: { type: 'string' },
          labels: {
            type: 'array',
            items: { type: 'string' },
            description: 'Category labels (x-axis for bar/line, slice labels for pie).'
          },
          series: {
            type: 'array',
            description: 'One or more data series, each the same length as labels. Pie charts use only the first series.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Series name, shown in the legend when there is more than one series.' },
                values: { type: 'array', items: { type: 'number' } }
              },
              required: ['values']
            }
          }
        },
        required: ['path', 'chartType', 'labels', 'series']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_infographic',
      description:
        'Saves an icon-based infographic as a PNG FILE -- a title/subtitle, then one or more side-by-side ' +
        'columns (e.g. a "before/after" or a multi-step flow, connected with arrows), each with a heading and a ' +
        'list of icon + label + short description rows. Flat/line icons only (no AI-generated illustration -- ' +
        'explicit constraint, offline and free). Use icon names from this exact list only (an unknown name falls ' +
        'back to a plain circle): target, message-circle, shield, chart-bar, chart-pie, lightbulb, check-circle, ' +
        'arrow-right, users, mail, phone, globe, rocket, settings, search, folder, calendar, clock, star, heart, ' +
        'flag, book, briefcase, trending-up, alert-triangle, lock, key, database, cloud, link, share-2, ' +
        'thumbs-up, bell, dollar-sign, layers, zap, award, map-pin, gauge, send, file-text, user-check, ' +
        'handshake, megaphone, filter, workflow, network, sparkles, brain-circuit, bot, cpu, server, ' +
        'database-zap, wallet, credit-card, gift, trophy, compass, eye, smile, message-square, notebook, ' +
        'clipboard-list, git-branch, code, terminal. An automatic undo checkpoint is saved first -- ' +
        'undo_last_change reverts it. Unlike documents, a bare filename here stays in the conversation\'s own ' +
        'workspace, NOT auto-filed into the user\'s Ruche folder -- it already shows inline with its own download ' +
        'button, downloading it is the user\'s choice, not automatic. `label` should be short (a title, a few ' +
        'words) -- any longer explanation goes in `description`, never both combined into `label`.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Where to save the infographic, e.g. "infographic.png".' },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          sections: {
            type: 'array',
            description: 'One column per entry, rendered left to right with a connecting arrow between each pair.',
            items: {
              type: 'object',
              properties: {
                heading: { type: 'string', description: 'Column heading, e.g. "Avant" or "Étape 1".' },
                items: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      icon: { type: 'string', description: 'One of the exact icon names listed above.' },
                      label: { type: 'string', description: 'Short, a few words -- e.g. "Analyse", not a full sentence.' },
                      description: { type: 'string', description: 'Optional short (roughly one sentence) description.' }
                    },
                    required: ['label']
                  }
                }
              },
              required: ['items']
            }
          }
        },
        required: ['path', 'title', 'sections']
      }
    }
  }
];
