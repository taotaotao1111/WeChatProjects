module.exports = function managedCompany({ records, db, find, readId, isAdmin, requireAdmin, InputError, postView, profileFields }) {
  async function operator(id, user) {
    const row = await find(readId(id), 'companyImport');
    if (!row || row.status !== 'unclaimed' || !row.managedBy || (user && row.managedBy !== user) ||
        !(await isAdmin(row.managedBy))) return null;
    return row;
  }

  async function requireOperator(id, user) {
    const row = await operator(id, user);
    if (!row) throw new InputError('当前账号未代运营该企业或企业已移交');
    return row;
  }

  async function savePost(post, user) {
    return db.runTransaction(async tx => {
      const collection = tx.collection('alumni_records');
      const origin = collection.doc(post.companyId);
      const { data: source } = await origin.get();
      if (source?.recordType !== 'companyImport' || source.status !== 'unclaimed' || source.managedBy !== user) {
        throw new InputError('代运营已结束');
      }
      const ids = source.managedPostIds || [];
      const { _id, ...data } = post;
      if (ids.includes(_id)) return (await collection.doc(_id).get()).data;
      if (post.draftIndex !== undefined && source.publishedDrafts?.includes(post.draftIndex)) {
        throw new InputError('该岗位已经提交，请在代运营中查看');
      }
      const publishedDrafts = source.publishedDrafts || [];
      await collection.doc(_id).set({ data });
      await origin.update({ data: { managedPostIds: [...ids, _id],
        publishedDrafts: post.draftIndex === undefined ? publishedDrafts : [...publishedDrafts, post.draftIndex] } });
      return post;
    });
  }

  // The original company link redirects to the approved record. Keep post IDs and history stable.
  async function handover(collection, source, current) {
    if (!source.managedBy || source.status !== 'unclaimed') return;
    const posts = [];
    for (const id of source.managedPostIds || []) {
      const doc = collection.doc(id);
      const { data: post } = await doc.get();
      if (post?.recordType !== 'post' || !post.managed || post.companyId !== source._id || post.owner !== source.managedBy) {
        throw new InputError('代运营发布记录有变动，请核实后再移交');
      }
      posts.push({ doc, post });
    }
    for (const { doc, post } of posts) {
      await doc.update({ data: { owner: current.owner, companyId: current._id, managed: false,
        author: { ...post.author, name: current.name, profile: current.industry, role: '认证企业' } } });
    }
  }

  function drafts(row) {
    return (row.jobDrafts || []).map((draft, index) => ({ ...draft, index, submitted: !!row.publishedDrafts?.includes(index) }));
  }

  return { operator, requireOperator, savePost, handover, drafts, actions: {
    async startManagement({ id }, user) {
      await requireAdmin(user);
      const row = await find(readId(id), 'companyImport');
      if (!row || row.status !== 'unclaimed') throw new InputError('该企业已认领或不存在');
      if (row.managedBy === user) return { id };
      if (row.managedBy && await isAdmin(row.managedBy)) throw new InputError('已有管理员代运营');
      if (row.managedBy) throw new InputError('原管理员已停用，请先核实交接');
      const { stats } = await records.where({ _id: id, recordType: 'companyImport', status: 'unclaimed',
        managedBy: db.command.exists(false) }).update({ data: { managedBy: user, managedAt: Date.now() } });
      if (!stats.updated) throw new InputError('企业状态已变化，请刷新');
      return { id };
    },
    async managedCompany({ id }, user) {
      const row = await requireOperator(id, user);
      const { name, industry, district, tagline, address, coverImage } = row;
      const { data } = await records.where({ recordType: 'post', companyId: id, owner: user, managed: true })
        .orderBy('createdAt', 'desc').limit(100).field({ images: false, description: false, summary: false }).get();
      return { id, name, industry, district, tagline, address, coverImage, ...profileFields(row), jobDrafts: drafts(row),
        publications: data.map(p => postView(p, user)), managed: true };
    },
  } };
};
