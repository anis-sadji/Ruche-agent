import { type ToolDef } from '../../tools';

export const emailingToolDefinitions: ToolDef[] = [
  {
    type: "function",
    function: {
      name: "email_send",
      description: "Envoie un e-mail via le protocole SMTP (Universel: Gmail, Outlook, etc.). Totalement invisible en arrière-plan.",
      parameters: {
        type: "object",
        properties: {
          to: {
            type: "string",
            description: "L'adresse e-mail du destinataire (ou plusieurs adresses séparées par des virgules)."
          },
          subject: {
            type: "string",
            description: "Le sujet de l'e-mail."
          },
          body: {
            type: "string",
            description: "Le corps du message (texte brut ou HTML)."
          },
          attachments: {
            type: "array",
            items: {
              type: "string"
            },
            description: "Liste des chemins absolus vers les fichiers à joindre."
          },
          provider: {
            type: "string",
            enum: ["google", "microsoft"],
            description: "Le fournisseur à utiliser pour l'envoi (si non précisé, utilise le premier disponible)."
          }
        },
        required: ["to", "subject", "body"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "email_read",
      description: "Lit les e-mails de la boîte de réception (Gmail via IMAP, Outlook via Microsoft Graph) -- pas seulement les plus récents : filtrable par période (since/before), statut de lecture (unread_only), peut inclure le contenu complet (include_body) et extraire les pièces jointes sur le PC (extract_attachments).",
      parameters: {
        type: "object",
        properties: {
          count: {
            type: "number",
            description: "Le nombre maximum d'e-mails à récupérer (par défaut 5). Combinable avec since/before/unread_only. Si l'utilisateur veut TOUS les non lus, passer un nombre volontairement élevé (ex: 100). Garder ce nombre petit (ex: 2-3) quand include_body ou extract_attachments est utilisé, pour ne pas traiter trop de contenu d'un coup."
          },
          since: {
            type: "string",
            description: "Ne renvoyer que les e-mails reçus à partir de cette date (incluse). Format ISO 8601 (ex: '2026-07-01' ou '2026-07-01T00:00:00Z')."
          },
          before: {
            type: "string",
            description: "Ne renvoyer que les e-mails reçus avant cette date (exclue). Format ISO 8601 (ex: '2026-08-01')."
          },
          unread_only: {
            type: "boolean",
            description: "Si true, ne renvoyer que les e-mails non lus (non ouverts). Toujours plafonné par count -- augmenter count pour en voir plus."
          },
          include_body: {
            type: "boolean",
            description: "Si true, inclut le contenu complet (texte, HTML converti en texte lisible) de chaque e-mail, pas seulement l'expéditeur/objet/date. Utiliser avec un count petit -- le contenu peut être long (tronqué à ~3000 caractères par e-mail)."
          },
          include_other: {
            type: "boolean",
            description: "Par défaut (false), ne renvoie que les e-mails prioritaires : côté Outlook, la catégorie 'Prioritaires' (Focused Inbox) ; côté Gmail, la catégorie 'Principale' -- excluant dans les deux cas newsletters/promos/notifications automatiques. Mettre à true si l'utilisateur demande explicitement TOUS les e-mails, y compris ceux classés à part."
          },
          extract_attachments: {
            type: "boolean",
            description: "Si true, télécharge et enregistre sur le PC les pièces jointes (fichiers réels, PDF/images/documents...) de chaque e-mail correspondant, en plus des infos habituelles. Par défaut enregistrées dans Desktop/ruche/pieces-jointes (la convention de rangement de documents déjà utilisée par l'app) -- utiliser attachments_folder pour changer la destination. Les chemins des fichiers enregistrés sont indiqués dans la réponse."
          },
          attachments_folder: {
            type: "string",
            description: "Dossier de destination pour extract_attachments, si l'utilisateur en demande un différent du dossier par défaut (Desktop/ruche/pieces-jointes). Chemin absolu, ou relatif à l'espace de travail."
          },
          provider: {
            type: "string",
            enum: ["google", "microsoft"],
            description: "Le fournisseur à utiliser pour la lecture (si non précisé, utilise le premier disponible)."
          }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "calendar_generate_event",
      description: "Génère un fichier .ics à joindre manuellement à un e-mail -- à utiliser seulement pour un destinataire hors Google/Outlook (aucun compte connecté chez lui). Sinon, préférer calendar_create_event qui crée le vrai événement et envoie les invitations automatiquement.",
      parameters: {
        type: "object",
        properties: {
          subject: {
            type: "string",
            description: "Le sujet ou titre du rendez-vous."
          },
          start_date: {
            type: "string",
            description: "La date et l'heure de début au format YYYY-MM-DD HH:MM (ex: 2023-12-25 14:00)."
          },
          duration_minutes: {
            type: "number",
            description: "La durée du rendez-vous en minutes."
          },
          location: {
            type: "string",
            description: "Le lieu du rendez-vous (optionnel)."
          },
          body: {
            type: "string",
            description: "La description ou les notes du rendez-vous (optionnel)."
          }
        },
        required: ["subject", "start_date", "duration_minutes"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "calendar_create_event",
      description: "Crée un vrai événement directement dans Google Agenda ou le Calendrier Outlook (pas un fichier à joindre) -- les invitations sont envoyées automatiquement aux participants par le fournisseur lui-même.",
      parameters: {
        type: "object",
        properties: {
          subject: {
            type: "string",
            description: "Le titre de l'événement."
          },
          start: {
            type: "string",
            description: "Date et heure de début, ISO 8601 (ex: '2026-08-20T14:00:00')."
          },
          end: {
            type: "string",
            description: "Date et heure de fin, ISO 8601 (ex: '2026-08-20T14:30:00')."
          },
          timezone: {
            type: "string",
            description: "Fuseau horaire IANA (ex: 'Europe/Paris'). Par défaut 'Europe/Paris'."
          },
          attendees: {
            type: "array",
            items: { type: "string" },
            description: "Adresses e-mail des participants à inviter (optionnel)."
          },
          location: {
            type: "string",
            description: "Le lieu du rendez-vous (optionnel)."
          },
          description: {
            type: "string",
            description: "Description/notes de l'événement (optionnel)."
          },
          provider: {
            type: "string",
            enum: ["google", "microsoft"],
            description: "Dans quel calendrier créer l'événement (par défaut google)."
          }
        },
        required: ["subject", "start", "end"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "calendar_find_meeting_time",
      description: "Croise les calendriers de plusieurs participants pour trouver un créneau libre commun -- ne fonctionne de façon fiable qu'entre comptes de la même organisation (même tenant Microsoft 365 ou même domaine Google Workspace) dont les disponibilités sont partagées par défaut ; pour un contact externe, ça échoue silencieusement (aucun créneau trouvé) sauf s'il a explicitement partagé son calendrier.",
      parameters: {
        type: "object",
        properties: {
          attendees: {
            type: "array",
            items: { type: "string" },
            description: "Adresses e-mail des participants dont il faut croiser les calendriers."
          },
          duration_minutes: {
            type: "number",
            description: "Durée du créneau recherché, en minutes (par défaut 30)."
          },
          range_start: {
            type: "string",
            description: "Début de la période de recherche, ISO 8601 (ex: '2026-08-18T09:00:00')."
          },
          range_end: {
            type: "string",
            description: "Fin de la période de recherche, ISO 8601 (ex: '2026-08-22T18:00:00')."
          },
          timezone: {
            type: "string",
            description: "Fuseau horaire IANA (ex: 'Europe/Paris'). Par défaut 'Europe/Paris'."
          },
          provider: {
            type: "string",
            enum: ["google", "microsoft"],
            description: "Calendrier depuis lequel effectuer la recherche (par défaut google)."
          }
        },
        required: ["attendees", "range_start", "range_end"]
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'authenticate_provider',
      description: 'Déclenche une authentification OAuth2 (Google ou Microsoft) en ouvrant une fenêtre sur le navigateur de l\'utilisateur.',
      parameters: {
        type: 'object',
        properties: {
          provider: { type: 'string', enum: ['google', 'microsoft'], description: 'Le fournisseur à authentifier' }
        },
        required: ['provider']
      }
    }
  }
];
