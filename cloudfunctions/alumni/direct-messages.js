function companyActivities(items, group, key) {
  if (!Array.isArray(items)) return [];
  const unique = new Map();
  for (const item of items) {
    if (!item || typeof item.title !== 'string' || !item.title.trim()) continue;
    const { title, description } = item;
    const id = key('companyActivity', group, title, description || '');
    unique.set(id, { id, title, description, group });
  }
  return [...unique.values()];
}

function directMessages({ db, records, paging, key, find, readId, requiredText, insertOnce, publicCompanyFilter, identities, anonymousAuthor, InputError, recordMatchContact, requireLeadConsent, operator }) {
  const threadType = 'directThread';
  const messageType = 'directMessage';

  function unreadFilter(user) {
    return { recordType: messageType, recipient: user, readAt: 0 };
  }

  async function getContext({ targetType, targetId, activityId = '' }, user) {
    const id = readId(targetId);
    if (targetType === 'aiLead') {
      const { lead, company, post } = await requireLeadConsent(id, user);
      return {
        _id: key(threadType, 'aiLead', lead._id), recordType: threadType,
        initiator: lead.initiator, recipient: lead.recipient, leadId: lead._id,
        context: { targetType: 'post', id: post._id, title: post.title, label: post.category === '求职招聘' ? '岗位' : '企业业务' },
        createdAt: 0, lastId: '',
      };
    }
    let context;
    let recipient;
    let companyId;
    let proxy;
    if (targetType === 'post') {
      const post = await find(id, 'post');
      if (!post || post.withdrawnAt || post.expiresAt <= Date.now() ||
          (post.reviewStatus && post.reviewStatus !== 'approved')) throw new InputError('这条信息暂无法发起对接');
      if (post.managed) {
        proxy = await operator(post.companyId, post.owner);
        if (!proxy) throw new InputError('企业已移交，请重新打开岗位');
      }
      recipient = post.owner;
      companyId = post.companyId;
      const isJob = post.category === '求职招聘' && post.kind === 'opportunity';
      context = { targetType, id, title: post.title, label: isJob ? '岗位' : post.companyId ? '企业业务' : '校友信息' };
    } else if (targetType === 'company') {
      const result = await records.where({ ...publicCompanyFilter(), _id: id }).limit(1).get();
      proxy = result.data[0] ? null : await operator(id);
      const company = result.data[0] || proxy;
      if (!company) throw new InputError('这家企业暂无法发起对接');
      recipient = proxy ? proxy.managedBy : company.owner;
      companyId = id;
      context = { targetType, id, title: company.name, label: '企业对接' };
      if (activityId) {
        const activity = [...companyActivities(company.offers, 'offers', key), ...companyActivities(company.needs, 'needs', key)]
          .find((item) => item.id === readId(activityId));
        if (!activity) throw new InputError('这条企业业务已更新，请返回企业主页重新选择');
        context = { ...context, activityId: activity.id, title: activity.title, label: '企业业务' };
      }
    } else {
      throw new InputError('对接来源无效');
    }

    if (typeof recipient !== 'string' || !recipient || recipient === user) throw new InputError('无法向自己发起对接');
    const company = proxy || (companyId ? await find(companyId, 'company') : null);
    if (companyId && !proxy && (!company || company.owner !== recipient || company.status !== 'approved' || company.certificationExpiresAt <= Date.now())) {
      throw new InputError('这家企业暂无法发起对接');
    }
    return {
      _id: key(threadType, user, recipient, targetType, id, activityId), recordType: threadType,
      ...(proxy ? { managedId: proxy._id } : {}),
      initiator: user, recipient, recipientCompany: company?.name || '', context, createdAt: 0, lastId: '',
    };
  }

  async function getThread(id, user) {
    const thread = await find(readId(id), threadType);
    if (!thread || (user !== thread.initiator && user !== thread.recipient)) throw new InputError('会话不存在或无权访问');
    return thread;
  }

  function otherId(thread, user) {
    return user === thread.initiator ? thread.recipient : thread.initiator;
  }

  function threadView(thread, user, people, unread = 0) {
    const other = people.get(otherId(thread, user))?.author || anonymousAuthor;
    const companyName = user === thread.initiator ? thread.recipientCompany || '' : '';
    const managed = Boolean(thread.managedId);
    const name = managed && companyName ? companyName : (other.personalized && other.name) || companyName || '未设置昵称';
    return {
      id: thread._id, context: thread.context, name, companyName, managed,
      initial: managed && companyName ? companyName[0] : other.personalized ? other.initial : companyName ? Array.from(companyName)[0] : other.initial,
      lastText: thread.lastText || '', lastAt: thread.createdAt || 0, unread,
    };
  }

  function messageView(message, user) {
    return {
      id: message._id, text: message.text, createdAt: message.createdAt,
      own: message.sender === user, unread: message.recipient === user && message.readAt === 0,
    };
  }

  async function storeMessage(thread, { text, submissionId }, user) {
    if (typeof submissionId !== 'string' || !/^[a-z0-9-]{8,80}$/.test(submissionId)) throw new InputError('发送编号无效');
    if (thread.managedId && !await operator(thread.managedId, thread.recipient)) {
      throw new InputError('代运营已结束，请从企业主页重新发起对接');
    }
    if (thread.leadId) await requireLeadConsent(thread.leadId, user);
    const message = await insertOnce({
      _id: key(messageType, thread._id, user, submissionId), recordType: messageType,
      threadId: thread._id, sender: user, recipient: otherId(thread, user),
      text: requiredText(text, 500, '私信'), createdAt: Math.max(Date.now(), thread.createdAt + 1), readAt: 0,
    });
    await records.where(db.command.and([
      { _id: thread._id, recordType: threadType },
      db.command.or([
        { createdAt: db.command.lt(message.createdAt) },
        { createdAt: message.createdAt, lastId: db.command.lt(message._id) },
      ]),
    ])).update({ data: { createdAt: message.createdAt, lastId: message._id, lastText: message.text } });
    return messageView(message, user);
  }

  async function readThread(thread, user, cursor) {
    const scope = key('directThreadMessages', thread._id, user);
    const [rows, people] = await Promise.all([
      paging.read({ recordType: messageType, threadId: thread._id }, cursor, scope),
      identities([otherId(thread, user)], false),
    ]);
    const page = paging.finish(rows, scope);
    const closed = Boolean(thread.managedId && !await operator(thread.managedId, thread.recipient));
    return { ...page, thread: { ...threadView(thread, user, people), closed }, items: page.items.map((message) => messageView(message, user)) };
  }

  async function unreadDirectCount(payload, user) {
    return (await records.where(unreadFilter(user)).count()).total;
  }

  return {
    unreadDirectCount,

    async directInbox({ cursor = '' }, user) {
      const filter = db.command.and([
        { recordType: threadType, createdAt: db.command.gt(0) },
        db.command.or([{ initiator: user }, { recipient: user }]),
      ]);
      const scope = key('directInbox', user);
      const [rows, unreadCount] = await Promise.all([paging.read(filter, cursor, scope), unreadDirectCount({}, user)]);
      const page = paging.finish(rows, scope);
      const [people, unread] = await Promise.all([
        identities(page.items.map((thread) => otherId(thread, user)), false),
        Promise.all(page.items.map((thread) => records.where({ ...unreadFilter(user), threadId: thread._id }).count())),
      ]);
      return { ...page, unreadCount, items: page.items.map((thread, index) => threadView(thread, user, people, unread[index].total)) };
    },

    async directContext(values, user) {
      const thread = await getContext(values, user);
      return readThread(await find(thread._id, threadType) || thread, user, '');
    },

    async directThread({ id, cursor = '' }, user) {
      return readThread(await getThread(id, user), user, cursor);
    },

    async startDirectMessage(values, user) {
      requiredText(values.text, 500, '私信');
      if (typeof values.submissionId !== 'string' || !/^[a-z0-9-]{8,80}$/.test(values.submissionId)) throw new InputError('发送编号无效');
      const thread = await insertOnce(await getContext(values, user));
      const message = await storeMessage(thread, values, user);
      if (thread.context.targetType === 'post' && recordMatchContact) {
        try {
          await recordMatchContact(thread.context.id, user);
        } catch (error) {
          console.warn('recommendation attribution failed', error.code || error.name);
        }
      }
      return { threadId: thread._id, message };
    },

    async sendDirectMessage({ id, ...values }, user) {
      const thread = await getThread(id, user);
      return { threadId: thread._id, message: await storeMessage(thread, values, user) };
    },

    async readDirectMessages({ id, ids }, user) {
      const thread = await getThread(id, user);
      if (!Array.isArray(ids) || ids.length > 20) throw new InputError('已读记录无效');
      if (ids.length) await records.where({
        ...unreadFilter(user), threadId: thread._id, _id: db.command.in([...new Set(ids.map(readId))]),
      }).update({ data: { readAt: Date.now() } });
      return unreadDirectCount({}, user);
    },
  };
}

module.exports = { companyActivities, directMessages };
