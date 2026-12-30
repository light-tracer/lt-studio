import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createConnection, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { socketFor } from './paths.js';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Request } from './bridge.js';

const socketPath = socketFor(
  resolve(process.env.LT_STUDIO_HOME || fileURLToPath(new URL('../.studio', import.meta.url))),
);
const server = new McpServer({ name: 'lt-studio', version: '0.1.0' });
type Reply = { error?: string; data?: { png?: string; [key: string]: unknown } };
let client: Socket | undefined;
let waiting: ((value: Reply) => void) | undefined;
function connect() {
  const socket = createConnection(socketPath);
  client = socket;
  const lines = createInterface({ input: socket });
  lines.on('line', (line) => {
    if (client === socket) {
      waiting?.(JSON.parse(line));
      waiting = undefined;
    }
  });
  lines.on('error', () => socket.destroy());
  socket.on('error', () => socket.destroy());
  socket.on('close', () => {
    if (client !== socket) return;
    client = undefined;
    waiting?.({ error: 'Open LT Studio, then retry.' });
    waiting = undefined;
  });
  return socket;
}
let queue = Promise.resolve();
function call(req: Request) {
  const answer = queue.then(
    () =>
      new Promise<Reply>((resolve) => {
        waiting = resolve;
        const socket = client && !client.destroyed ? client : connect();
        socket.write(JSON.stringify(req) + '\n');
      }),
  );
  queue = answer.then(() => {});
  return answer.then(({ data, error }) => {
    if (error || !data)
      return { isError: true, content: [{ type: 'text' as const, text: error || 'Empty response' }] };
    const { png, ...info } = data;
    return {
      content: [
        { type: 'text' as const, text: JSON.stringify(info) },
        ...(png ? [{ type: 'image' as const, mimeType: 'image/png', data: png }] : []),
      ],
    };
  });
}
const target = {
  node: z.string().optional().describe('Stable only for this generation, e.g. e14'),
  selector: z.string().optional().describe('Unique CSS selector within .blog-content'),
};
server.registerTool(
  'page_read',
  {
    description:
      'Read the open document generation, human selection, outline and asset counts. Use format html for exact source, or css for style blocks. Optional target scopes the source.',
    inputSchema: { ...target, format: z.enum(['outline', 'html', 'css']).default('outline') },
  },
  (args) => call({ name: 'read', ...args }),
);
server.registerTool(
  'dom_inspect',
  {
    description:
      'Measure a source element in the live Chromium preview. Returns source, text indexes, children, ancestor handles, box, computed styles and matched CSS. Defaults to human selection or h1.',
    inputSchema: { ...target, properties: z.array(z.string()).optional() },
  },
  (args) => call({ name: 'inspect', ...args }),
);
const node = z.string().min(1);
const operation = z.discriminatedUnion('op', [
  z.object({ op: z.literal('replaceDocument'), html: z.string() }),
  z.object({ op: z.literal('appendCSS'), css: z.string() }),
  z.object({ op: z.enum(['before', 'after', 'replace', 'prepend', 'append']), node, html: z.string() }),
  z.object({ op: z.literal('setAttribute'), node, name: z.string(), value: z.string().nullable() }),
  z.object({ op: z.literal('setText'), node, index: z.number().int().nonnegative(), text: z.string() }),
]);
server.registerTool(
  'page_apply',
  {
    description:
      'Apply raw HTML/CSS or source-range operations atomically, autosave locally as a single undo step. Use empty replace to delete a node. Read again after changes. Keep {{ buttons_cta }} markers. Scripts are stored but inert.',
    inputSchema: {
      generation: z.number().int(),
      label: z.string().min(1).max(160),
      operations: z.array(operation).min(1),
    },
  },
  (args) => call({ name: 'apply', ...args }),
);
server.registerTool(
  'asset_import',
  {
    description: 'Copy a local raster image into the project and return its URL and dimensions.',
    inputSchema: { path: z.string() },
  },
  (args) => call({ name: 'import', ...args }),
);
server.registerTool(
  'image_replace',
  {
    description:
      'Replace a selected or targeted img, including responsive attributes and linked full-size original. Keeps alt.',
    inputSchema: { ...target, generation: z.number().int(), path: z.string() },
  },
  (args) => call({ name: 'replaceImage', ...args }),
);
server.registerTool(
  'page_check',
  {
    description:
      'Capture the visible article viewport as PNG, list broken images and horizontal overflow. Optional width in CSS px and target to scroll to (changes visible preview).',
    inputSchema: { ...target, width: z.number().int().min(320).max(1920).optional() },
  },
  (args) => call({ name: 'check', ...args }),
);
server.registerTool(
  'page_diff',
  {
    description:
      'Return a unified diff from the original sample, edit history and custom JavaScript added or removed by MCP.',
    inputSchema: {},
  },
  () => call({ name: 'diff' }),
);
const revision = { generation: z.number().int(), articleId: z.number().int() };
const revisionNumber = z.number().int().nonnegative();
const articleId = revision.articleId.describe('Open server article ID from page_read.server.id');
server.registerTool(
  'page_history',
  {
    description:
      'List server revisions of the open article, newest first, with authors, dates, head and live numbers.',
    inputSchema: { articleId },
  },
  (args) => call({ name: 'history', ...args }),
);
server.registerTool(
  'page_revision',
  {
    description:
      'Read the complete HTML and metadata of one server revision without changing the open document.',
    inputSchema: { articleId, revision: revisionNumber },
  },
  (args) => call({ name: 'revision', ...args }),
);
server.registerTool(
  'page_revision_diff',
  {
    description:
      'Compare two server revisions, from older to newer or in reverse. Returns a unified diff per changed field.',
    inputSchema: { articleId, from: revisionNumber, to: revisionNumber },
  },
  (args) => call({ name: 'revisionDiff', ...args }),
);
server.registerTool(
  'page_restore',
  {
    description:
      'Create a new server draft from an older revision and load it locally. Does not publish. Requires a clean, current document and generation from page_read.',
    inputSchema: { ...revision, revision: revisionNumber },
  },
  (args) => call({ name: 'restore', ...args }),
);
const metadataFields = {
  title: z.string(),
  tags: z.string(),
  description: z.string(),
  meta_title: z.string(),
  meta_description: z.string(),
  preview_image: z.string(),
};
const metadataPatch = z.object(metadataFields).partial();
server.registerTool(
  'page_metadata',
  {
    description:
      'Update local metadata fields (title, tags, description, meta_title, meta_description, preview_image) of the open server article without saving to Django. Follow with page_save to upload a new draft revision.',
    inputSchema: { ...revision, metadata: metadataPatch },
  },
  (args) => call({ name: 'metadata', ...args }),
);
server.registerTool(
  'page_save',
  {
    description:
      'Save the attached article to Django as a working draft. No publication. Use page_read first for generation and server.id.',
    inputSchema: revision,
  },
  (args) => call({ name: 'save', ...args }),
);
server.registerTool(
  'page_conflict',
  {
    description: 'Read the base, local and latest remote fields for a draft conflict.',
    inputSchema: {},
  },
  () => call({ name: 'conflict' }),
);
const fields = z.object({ ...metadataFields, contents: z.string() });
server.registerTool(
  'page_resolve',
  {
    description:
      'Install merged fields locally against the conflicting server version. Review, then save separately.',
    inputSchema: { ...revision, fields },
  },
  (args) => call({ name: 'resolve', ...args }),
);
server.registerTool(
  'gallery_read',
  {
    description:
      'Read the image gallery of the main landing page in slide order, with the local draft version, unpublished changes and image keys. Fetches the server state first and merges it into the draft. Independent of the open article.',
    inputSchema: {},
  },
  () => call({ name: 'galleryRead' }),
);
const galleryKey = z.string().min(1).describe('Image key from gallery_read');
server.registerTool(
  'gallery_image',
  {
    description: 'Look at one gallery image, for example before writing its alt text.',
    inputSchema: { key: galleryKey },
  },
  (args) => call({ name: 'galleryImage', ...args }),
);
const position = z.number().int().min(1).describe('Slide position, starting at 1');
const galleryText = {
  name: z.string().min(1).max(150).optional().describe('Internal name, defaults to the file name'),
  alt: z.string().max(150).optional().describe('What the render shows. Must differ from the name'),
  description: z.string().max(10000).optional().describe('Public caption'),
};
const galleryFile = z.string().describe('Absolute path to a local JPEG, PNG or WebP');
server.registerTool(
  'gallery_apply',
  {
    description:
      'Edit the local draft of the landing gallery atomically as a single undo step. Operations run in order. Does not publish: ask the user to review and publish it in Gallery in LT Studio. Requires version from gallery_read.',
    inputSchema: {
      version: z.number().int(),
      label: z.string().min(1).max(160),
      operations: z
        .array(
          z.discriminatedUnion('op', [
            z.object({
              op: z.literal('add'),
              path: galleryFile,
              position: position.optional(),
              ...galleryText,
            }),
            z.object({ op: z.literal('update'), key: galleryKey, ...galleryText }),
            z.object({ op: z.literal('replace'), key: galleryKey, path: galleryFile }),
            z
              .object({ op: z.literal('return'), key: galleryKey })
              .describe('Put back the original file of a converted image'),
            z.object({ op: z.literal('move'), key: galleryKey, position }),
            z.object({ op: z.literal('remove'), key: galleryKey }),
          ]),
        )
        .min(1),
    },
  },
  ({ operations, ...args }) => call({ name: 'galleryApply', ...args, galleryOperations: operations }),
);
server.registerTool(
  'gallery_webp',
  {
    description:
      'Convert one gallery image to WebP in the local draft as a single undo step. Returns sizes and a close-up of the area that changed most at 100%, the original on the left and WebP on the right. Use preview to compare qualities without changing the draft. Always encodes the first original. Does not publish.',
    inputSchema: {
      version: z.number().int().describe('version from gallery_read'),
      key: galleryKey,
      quality: z.number().int().min(1).max(95).optional().describe('Defaults to 82'),
      width: z
        .number()
        .int()
        .min(320)
        .optional()
        .describe(
          'Scale down to this width in pixels, keeping proportions. Never enlarges. A slide is at most 1184 × 790 CSS pixels (3:2), so 2368 × 1580 covers dense screens',
        ),
      preview: z.boolean().optional().describe('Only compare'),
    },
  },
  (args) => call({ name: 'galleryWebp', ...args }),
);
connect();
process.stdin.on('end', () => client?.destroy());
server.connect(new StdioServerTransport()).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
