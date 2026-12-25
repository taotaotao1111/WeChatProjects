const pageSize = 20;

module.exports = function pagination(db, records, invalid = () => new Error('分页已失效，请刷新后重试')) {
  function position(cursor, scope) {
    if (!cursor) return null;
    try {
      if (typeof cursor !== 'string' || cursor.length > 1024) throw new Error();
      const value = JSON.parse(Buffer.from(cursor, 'base64url').toString());
      if (value.scope !== scope || !Number.isSafeInteger(value.t) || value.t < 0 ||
          typeof value.id !== 'string' || !/^[a-f0-9]{32}$/.test(value.id)) throw new Error();
      return value;
    } catch {
      throw invalid();
    }
  }

  async function read(filter, cursor, scope, projection) {
    const after = position(cursor, scope);
    const criteria = after ? db.command.and([filter, db.command.or([
      { createdAt: db.command.lt(after.t) },
      { createdAt: after.t, _id: db.command.lt(after.id) },
    ])]) : filter;
    let query = records.where(criteria).orderBy('createdAt', 'desc').orderBy('_id', 'desc').limit(pageSize + 1);
    if (projection) query = query.field(projection);
    return (await query.get()).data;
  }

  function finish(rows, scope) {
    const ordered = [...rows].sort((a, b) => b.createdAt - a.createdAt || b._id.localeCompare(a._id));
    const hasMore = ordered.length > pageSize;
    const items = ordered.slice(0, pageSize);
    const last = items[items.length - 1];
    return { items, hasMore, cursor: hasMore ? Buffer.from(JSON.stringify({ t: last.createdAt, id: last._id, scope })).toString('base64url') : '' };
  }

  return { read, finish, position };
};
