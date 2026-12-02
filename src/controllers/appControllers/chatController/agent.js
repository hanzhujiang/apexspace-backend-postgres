const { ChatAnthropic } = require('@langchain/anthropic');
const { createAgent, dynamicSystemPromptMiddleware } = require('langchain');
const { HumanMessage, AIMessage, SystemMessage } = require('@langchain/core/messages');
const {
  getSalesSummary,
  getTopSKUs,
  getInventory,
  getProducts,
  getPlatforms,
  getSkuCosts,
  getCustomers,
} = require('./tools');
const { SYSTEM_PROMPT, buildSystemPrompt } = require('./prompts');
const {
  checkpointer,
  listMemories,
  saveMemory,
  recallMemory,
} = require('./memory');

const tools = [
  getSalesSummary,
  getTopSKUs,
  getInventory,
  getProducts,
  getPlatforms,
  getSkuCosts,
  getCustomers,
  saveMemory,
  recallMemory,
];

// Inject stored long-term facts into the system prompt on every model call so the
// agent sees them without having to call recallMemory first. runtime.configurable.user_id
// is set by runChat for each invocation.
const memoryPrompt = dynamicSystemPromptMiddleware(async (_state, runtime) => {
  const userId = runtime?.configurable?.user_id;
  const facts = userId ? await listMemories(userId) : [];
  return buildSystemPrompt(facts);
});

let agent;
function getAgent() {
  if (!agent) {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error('ANTHROPIC_API_KEY is not set');
    }
    const model = new ChatAnthropic({
      model: 'claude-opus-4-7',
      apiKey: process.env.ANTHROPIC_API_KEY,
    });
    agent = createAgent({
      model,
      tools,
      checkpointer,
      middleware: [memoryPrompt],
    });
  }
  return agent;
}

async function runChat(message, options = {}) {
  // Backwards-compat: controller used to pass (message, history) as a positional array.
  const { thread_id, user_id, history } = Array.isArray(options)
    ? { history: options }
    : options;

  const configurable = {};
  if (thread_id) configurable.thread_id = thread_id;
  if (user_id) configurable.user_id = String(user_id);

  const messages = [];

  // Only replay client-side history when there is no thread_id — with a thread_id
  // the checkpointer already holds the conversation state.
  if (!thread_id && Array.isArray(history)) {
    messages.push(new SystemMessage(SYSTEM_PROMPT));
    for (const msg of history) {
      if (msg.role === 'user') messages.push(new HumanMessage(msg.content));
      else if (msg.role === 'assistant') messages.push(new AIMessage(msg.content));
    }
  }

  messages.push(new HumanMessage(message));

  const result = await getAgent().invoke({ messages }, { configurable });

  const lastMessage = result.messages[result.messages.length - 1];
  return lastMessage.content;
}

module.exports = { runChat };
