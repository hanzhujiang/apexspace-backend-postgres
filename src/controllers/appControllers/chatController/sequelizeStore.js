const { BaseStore } = require('@langchain/langgraph');
const { models, Op } = require('@/db');

const NS_SEPARATOR = ':';

function joinNamespace(ns) {
  return ns.join(NS_SEPARATOR);
}

function splitNamespace(path) {
  return path === '' ? [] : path.split(NS_SEPARATOR);
}

// If the caller used the ['memories', <admin_id>] convention we persist admin_id
// for FK cascade/reporting. Any other namespace shape leaves admin_id null.
function extractAdminId(namespace) {
  if (namespace[0] === 'memories' && namespace[1]) {
    const n = Number.parseInt(namespace[1], 10);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function rowToItem(row) {
  return {
    value: row.value,
    key: row.key,
    namespace: splitNamespace(row.namespace_path),
    createdAt: row.created,
    updatedAt: row.updated,
  };
}

// Persistent BaseStore backed by the admin_memories table. Implements the
// subset of operations the chat agent actually uses: get, put (incl. delete via
// value=null), and prefix search. Vector/semantic query is not supported —
// `query` is treated as a substring filter over the stringified value.
class SequelizeStore extends BaseStore {
  constructor(model = models.AdminMemory) {
    super();
    this.model = model;
  }

  async batch(operations) {
    return Promise.all(operations.map((op) => this.execOne(op)));
  }

  async execOne(op) {
    if ('namespacePrefix' in op) return this.doSearch(op);
    if ('matchConditions' in op || ('limit' in op && 'offset' in op && !('key' in op))) {
      return this.doListNamespaces(op);
    }
    if ('value' in op) return this.doPut(op);
    if ('namespace' in op && 'key' in op) return this.doGet(op);
    return null;
  }

  async doGet({ namespace, key }) {
    const row = await this.model.findOne({
      where: { namespace_path: joinNamespace(namespace), key },
    });
    return row ? rowToItem(row) : null;
  }

  async doPut({ namespace, key, value }) {
    const namespace_path = joinNamespace(namespace);
    if (value === null) {
      await this.model.destroy({ where: { namespace_path, key } });
      return;
    }
    const admin_id = extractAdminId(namespace);
    const now = new Date();
    const [row, created] = await this.model.findOrCreate({
      where: { namespace_path, key },
      defaults: { namespace_path, key, admin_id, value, created: now, updated: now },
    });
    if (!created) {
      row.value = value;
      row.admin_id = admin_id;
      row.updated = now;
      await row.save();
    }
  }

  async doSearch({ namespacePrefix, filter, limit = 10, offset = 0, query }) {
    const prefix = joinNamespace(namespacePrefix);
    const where = prefix === ''
      ? {}
      : {
          [Op.or]: [
            { namespace_path: prefix },
            { namespace_path: { [Op.like]: `${prefix}${NS_SEPARATOR}%` } },
          ],
        };

    const rows = await this.model.findAll({
      where,
      order: [['updated', 'DESC']],
      limit: Math.min(Math.max(limit, 1), 100),
      offset: Math.max(offset, 0),
    });

    let items = rows.map(rowToItem);

    if (filter && typeof filter === 'object') {
      items = items.filter((it) =>
        Object.entries(filter).every(([k, v]) => it.value && it.value[k] === v)
      );
    }
    if (query && typeof query === 'string') {
      const q = query.toLowerCase();
      items = items.filter((it) => JSON.stringify(it.value || {}).toLowerCase().includes(q));
    }
    return items;
  }

  async doListNamespaces() {
    const rows = await this.model.findAll({
      attributes: ['namespace_path'],
      group: ['namespace_path'],
    });
    return rows.map((r) => splitNamespace(r.namespace_path));
  }
}

module.exports = { SequelizeStore };
