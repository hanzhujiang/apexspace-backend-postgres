const { MemorySaver } = require('@langchain/langgraph');
const { tool } = require('@langchain/core/tools');
const { z } = require('zod');
const { randomUUID } = require('crypto');
const { SequelizeStore } = require('./sequelizeStore');

// Short-term checkpointer stays in-process — a session is bounded by the client
// anyway, so a server restart naturally ends it.
// Long-term store is backed by Postgres (admin_memories table) so facts about
// each admin survive restarts.
const checkpointer = new MemorySaver();
const store = new SequelizeStore();

function memoryNamespace(userId) {
  return ['memories', String(userId)];
}

async function listMemories(userId) {
  if (!userId) return [];
  const items = await store.search(memoryNamespace(userId));
  return items.map((item) => ({
    id: item.key,
    text: item.value?.text || '',
    created_at: item.value?.created_at,
  }));
}

const saveMemory = tool(
  async ({ text }, config) => {
    const userId = config?.configurable?.user_id;
    if (!userId) return 'Cannot save memory: no user_id in context.';
    const id = randomUUID();
    await store.put(memoryNamespace(userId), id, {
      text,
      created_at: new Date().toISOString(),
    });
    return `Saved memory (id=${id}): ${text}`;
  },
  {
    name: 'saveMemory',
    description:
      'Save a durable fact about the user to long-term memory so it is available in future sessions. Use for stable facts (name, role, preferences, recurring context), not transient details.',
    schema: z.object({
      text: z.string().min(1).describe('The fact to remember, phrased as a short standalone statement.'),
    }),
  }
);

const recallMemory = tool(
  async ({ query }, config) => {
    const userId = config?.configurable?.user_id;
    if (!userId) return 'Cannot recall memory: no user_id in context.';
    const items = await listMemories(userId);
    if (items.length === 0) return 'No stored memories for this user.';
    const q = (query || '').toLowerCase().trim();
    const matched = q
      ? items.filter((m) => m.text.toLowerCase().includes(q))
      : items;
    if (matched.length === 0) return `No memories match "${query}".`;
    return matched.map((m) => `- ${m.text}`).join('\n');
  },
  {
    name: 'recallMemory',
    description:
      'Recall facts previously saved to long-term memory. Pass an empty query to list every stored memory, or a keyword to filter.',
    schema: z.object({
      query: z.string().optional().describe('Keyword to filter memories (case-insensitive substring). Omit to list all.'),
    }),
  }
);

module.exports = {
  checkpointer,
  store,
  listMemories,
  saveMemory,
  recallMemory,
};
