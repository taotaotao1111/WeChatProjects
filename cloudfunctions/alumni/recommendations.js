module.exports = function recommendations({
  db, records, key, find, insertOnce, readId, requiredText, optionalText, findPosts, publicCompanyFilter, InputError,
}) {
  const profileType = 'matchProfile';
  const logType = 'matchLog';
  const profileId = (user) => key(profileType, user);
  const shanghaiDay = () => Math.floor((Date.now() + 8 * 3600000) / 86400000);
  const logId = (user, postId) => key(logType, user, postId, shanghaiDay());
  const profileView = (profile) => ({
    enabled: profile?.enabled !== false,
    industry: profile?.industry || '', role: profile?.role || '', city: profile?.city || '',
    intent: profile?.intent || '', tags: profile?.tags || [],
  });

  function publicPost(post) {
    return post && !post.withdrawnAt && post.expiresAt > Date.now() && (!post.reviewStatus || post.reviewStatus === 'approved');
  }

  return {
    async matchProfile(payload, user) {
      return profileView(await find(profileId(user), profileType));
    },

    async saveMatchProfile({ enabled, industry, role, city, intent, tags }, user) {
      if (typeof enabled !== 'boolean' || !Array.isArray(tags) || tags.length > 5) throw new InputError('请填写有效的推荐设置');
      const fields = {
        enabled, industry: optionalText(industry, 24, '行业'), role: optionalText(role, 40, '岗位'),
        city: optionalText(city, 24, '期望城市或地区'), intent: optionalText(intent, 120, '对接意向'),
        tags: [...new Set(tags.map((tag) => requiredText(tag, 18, '兴趣标签')))], updatedAt: Date.now(),
      };
      if (enabled && fields.tags.length < 3) throw new InputError('请填写 3–5 个不同兴趣标签');
      const _id = profileId(user);
      await insertOnce({ _id, recordType: profileType, owner: user, ...fields });
      await records.where({ _id, recordType: profileType, owner: user }).update({ data: fields });
      return profileView(fields);
    },

    async recommendations(payload, user) {
      const profile = await find(profileId(user), profileType);
      if (profile?.enabled === false) return { state: 'disabled', items: [] };
      if (!profile || profile.tags.length < 3) return { state: 'setup', items: [] };
      const [candidates, favorites, contacts, threads, views] = await Promise.all([
        records.where({ recordType: 'post', expiresAt: db.command.gt(Date.now()) }).orderBy('createdAt', 'desc').limit(100)
          .field({ images: false, facts: false, author: false, publicPhone: false }).get(),
        records.where({ recordType: 'favorite', owner: user }).orderBy('createdAt', 'desc').limit(20).get(),
        records.where({ recordType: 'contact', owner: user }).orderBy('createdAt', 'desc').limit(20).get(),
        records.where({ recordType: 'directThread', initiator: user, createdAt: db.command.gt(0) }).orderBy('createdAt', 'desc').limit(20).get(),
        records.where({ recordType: 'matchBrowse', owner: user }).orderBy('createdAt', 'desc').limit(20).get(),
      ]);
      const eligible = candidates.data.filter((post) => publicPost(post) && post.owner !== user);
      const companyIds = [...new Set(eligible.map((post) => post.companyId).filter(Boolean))];
      const { data: companies } = companyIds.length ? await records.where({ ...publicCompanyFilter(), _id: db.command.in(companyIds) })
        .limit(companyIds.length).field({ _id: true, businessTags: true }).get() : { data: [] };
      const companyTags = new Map(companies.map((company) => [company._id, company.businessTags || []]));
      const contactedIds = new Set([...contacts.data.map((item) => item.postId),
        ...threads.data.filter((thread) => thread.context?.targetType === 'post').map((thread) => thread.context.id)]);
      const groups = [views.data.map((item) => item.postId), favorites.data.map((item) => item.postId), [...contactedIds]];
      const seen = await findPosts(groups.flat());
      const weights = new Map();
      groups.forEach((ids, index) => {
        const industries = new Set(ids.map((id) => seen.get(id)?.industry).filter(Boolean));
        for (const industry of industries) weights.set(industry, (weights.get(industry) || 0) + index + 1);
      });
      const ranked = eligible.filter((post) => !contactedIds.has(post._id) && (!post.companyId || companyTags.has(post.companyId))).flatMap((post) => {
        const text = [post.title, post.summary, post.description, post.industry, post.district, post.category,
          ...(post.businessTags || []), ...(companyTags.get(post.companyId) || [])].join(' ').toLowerCase();
        const matched = profile.tags.filter((tag) => text.includes(tag.toLowerCase()));
        const industry = profile.industry && text.includes(profile.industry.toLowerCase());
        const role = profile.role && text.includes(profile.role.toLowerCase());
        const location = profile.city && (post.district === profile.city || (profile.city === '上海' && Boolean(post.district)));
        const intent = (profile.intent || '').split(/[\s,，、；;]+/).some((word) => word.length >= 2 && text.includes(word.toLowerCase()));
        const score = matched.length * 4 + (industry ? 3 : 0) + (role ? 4 : 0) + (intent ? 2 : 0) + (location ? 1 : 0) + (weights.get(post.industry) || 0);
        const reason = matched.length ? '符合兴趣 · ' + matched.slice(0, 2).join('、') : role ? '符合岗位方向' : industry ? '符合所在行业' :
          intent ? '符合对接意向' : weights.has(post.industry) ? '与你关注的行业相关' : '';
        return reason ? [{ post, score, reason }] : [];
      }).sort((a, b) => b.score - a.score || b.post.createdAt - a.post.createdAt || a.post._id.localeCompare(b.post._id)).slice(0, 6);
      await Promise.all(ranked.map(({ post, score }) => insertOnce({
        _id: logId(user, post._id), recordType: logType, owner: user, targetId: post._id, targetType: 'post',
        source: 'rules', score, clicked: false, contacted: false, createdAt: Date.now(),
      })));
      return { state: 'ready', items: ranked.map(({ post, reason }) => ({
        id: post._id, title: post.title, label: post.label || post.category, reason,
      })) };
    },

    async recordMatchBrowse({ id, recommended = false }, user) {
      const post = await find(readId(id), 'post');
      if (!publicPost(post) || post.owner === user) return;
      const profile = await find(profileId(user), profileType);
      if (!profile?.enabled) return;
      await insertOnce({ _id: key('matchBrowse', user, id, shanghaiDay()), recordType: 'matchBrowse', owner: user, postId: id, createdAt: Date.now() });
      if (recommended === true) await records.where({ _id: logId(user, id), owner: user, recordType: logType }).update({ data: { clicked: true } });
    },

    async recordMatchContact(postId, user) {
      const { data } = await records.where({ recordType: logType, owner: user, targetId: postId, clicked: true })
        .orderBy('createdAt', 'desc').limit(1).get();
      const latest = data[0];
      if (latest && Date.now() - latest.createdAt < 7 * 86400000) {
        await records.where({ _id: latest._id, recordType: logType, owner: user }).update({ data: { contacted: true } });
      }
    },
  };
};
