const { randomUUID } = require('node:crypto');
const scheduleTypes = ['banner', 'company', 'feed'];
const limits = { banner: 3, company: 1, feed: 3 };

module.exports = function placements({
  db, records, key, find, insertOnce, readId, requiredText, optionalText, image: readImage, publicCompanyFilter, requireAdmin, InputError,
}) {
  const scheduleType = 'placementSchedule';
  const scheduleId = key(scheduleType, 'home');
  const loadSchedule = async () => await find(scheduleId, scheduleType) || { version: 0, items: [] };
  const overlaps = (a, b) => a.startAt < b.endAt && b.startAt < a.endAt;
  const activeAt = (item, now) => item.enabled && item.startAt <= now && now < item.endAt;
  const ordered = (a, b) => a.startAt - b.startAt || a.id.localeCompare(b.id);
  const liveCompany = (company) => company?.status === 'approved' && company.certificationExpiresAt > Date.now();
  const publicPost = (post) => post && !post.withdrawnAt && post.expiresAt > Date.now() && (!post.reviewStatus || post.reviewStatus === 'approved');

  function validateSchedule(item, others) {
    const overlapping = others.filter((other) => other.enabled && overlaps(item, other));
    const sameType = overlapping.filter((other) => other.type === item.type);
    if (overlapping.some((other) => other.companyId === item.companyId && (other.type === item.type || other.type === 'banner' || item.type === 'banner'))) {
      throw new InputError('同一企业已有冲突的推广排期');
    }
    const competing = item.type === 'company' ? sameType.filter((other) => other.industry === item.industry) : sameType;
    const starts = [item.startAt, ...competing.map((other) => Math.max(item.startAt, other.startAt))];
    if (starts.some((at) => competing.filter((other) => other.startAt <= at && at < other.endAt).length >= limits[item.type])) {
      throw new InputError(item.type === 'company' ? '该行业已有企业专区置顶排期' : '这个时间段的推广位置已满');
    }
    if (item.type === 'banner' && item.firstFrame && overlapping.some((other) => other.type === 'banner' && other.firstFrame)) {
      throw new InputError('此时段已有 Banner 首帧');
    }
    if (item.type === 'banner') {
      const banners = [...others.filter((other) => other.enabled && other.type === 'banner'), item]
        .sort((a, b) => Number(b.firstFrame) - Number(a.firstFrame) || ordered(a, b));
      const boundaries = [...new Set(banners.flatMap((banner) => [banner.startAt, banner.endAt]))].sort((a, b) => a - b);
      let previous;
      for (const at of boundaries) {
        const first = banners.find((banner) => activeAt(banner, at));
        if (!first || first.id === previous?.id) continue;
        if (first.companyId === previous?.companyId && (first.id === item.id || previous.id === item.id)) {
          throw new InputError('同一企业不能连续两期占用首帧');
        }
        previous = first;
      }
    }
  }

  async function updateSchedule(build) {
    await insertOnce({ _id: scheduleId, recordType: scheduleType, version: 0, items: [] });
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = await loadSchedule();
      const items = build(current.items);
      const { stats } = await records.where({ _id: scheduleId, recordType: scheduleType, version: current.version }).update({
        data: { items, version: current.version + 1 },
      });
      if (stats.updated) return;
    }
    throw new InputError('其他管理员也在调整排期，请刷新后再试');
  }

  async function activePlacements() {
    const now = Date.now();
    const { items } = await loadSchedule();
    const scheduled = items.filter((item) => activeAt(item, now));
    const companyIds = [...new Set(scheduled.map((item) => item.companyId))];
    if (!companyIds.length) return [];
    const eligibleIds = new Set();
    for (let offset = 0; offset < companyIds.length; offset += 100) {
      const batch = companyIds.slice(offset, offset + 100);
      const { data } = await records.where({ ...publicCompanyFilter(), _id: db.command.in(batch) })
        .limit(batch.length).field({ _id: true }).get();
      for (const company of data) eligibleIds.add(company._id);
    }
    return (await Promise.all(scheduled.filter((item) => eligibleIds.has(item.companyId)).map(async (item) =>
      item.targetType === 'post' && !publicPost(await find(item.targetId, 'post')) ? null : item
    ))).filter(Boolean);
  }

  return {
    activePlacements,

    async homeBanners() {
      const banners = (await activePlacements()).filter((item) => item.type === 'banner')
        .sort((a, b) => Number(b.firstFrame) - Number(a.firstFrame) || ordered(a, b));
      return (await Promise.all(banners.map(async ({ id, title, targetType, targetId, imageId }) => {
        const asset = await find(imageId, 'placementImage');
        return asset?.image ? { id, title, targetType, targetId, image: asset.image } : null;
      }))).filter(Boolean);
    },

    async listPlacements(payload, user) {
      await requireAdmin(user);
      const { items } = await loadSchedule();
      const latest = [...items].sort((a, b) => b.startAt - a.startAt).slice(0, 60);
      return Promise.all(latest.map(async (item) => {
        const [impressions, clicks] = await Promise.all(['impression', 'click'].map((event) =>
          records.where({ recordType: 'placementEvent', placementId: item.id, event }).count()));
        return { ...item, impressions: impressions.total, clicks: clicks.total };
      }));
    },

    async addPlacement(values, user) {
      await requireAdmin(user);
      const { type, startAt, endAt } = values;
      if (!scheduleTypes.includes(type) || !Number.isSafeInteger(startAt) || !Number.isSafeInteger(endAt) ||
          startAt >= endAt || endAt <= Date.now() || endAt - startAt > 366 * 86400000) throw new InputError('请设置有效的推广位置与起止时间');
      const company = await find(readId(values.companyId), 'company');
      if (!liveCompany(company)) throw new InputError('请选择有效认证的企业');
      const targetType = type === 'feed' || (type === 'banner' && values.targetType === 'post') ? 'post' : 'company';
      const targetId = targetType === 'company' ? company._id : readId(values.targetId);
      if (targetType === 'post') {
        const post = await find(targetId, 'post');
        if (!publicPost(post) || post.companyId !== company._id) throw new InputError('请选择该企业已发布且有效的内容');
      }
      const title = type === 'banner' ? requiredText(values.title, 40, 'Banner 标题') : company.name;
      const image = type === 'banner' ? await readImage(values.image, 'banner', user, 'Banner 图片', scheduleId) : null;
      const imageId = image ? key('placementImage', image.id) : '';
      if (image) await insertOnce({ _id: imageId, recordType: 'placementImage', image, createdAt: Date.now() });
      const item = {
        id: randomUUID().replace(/-/g, ''), type, companyId: company._id, companyName: company.name, industry: company.industry,
        targetType, targetId, title, imageId, startAt, endAt, enabled: true, createdAt: Date.now(),
        firstFrame: type === 'banner' && values.firstFrame === true,
        payment: values.payment === 'paid' ? 'paid' : 'unpaid', note: optionalText(values.note, 120, '合作备注'),
      };
      await updateSchedule((items) => {
        const now = Date.now();
        const current = items.filter((entry) => entry.endAt > now);
        const history = items.filter((entry) => entry.endAt <= now).sort((a, b) => b.endAt - a.endAt).slice(0, 60);
        if (current.length >= 140) throw new InputError('待投放和在投放的排期已达到 140 条');
        validateSchedule(item, [...current, ...history]);
        return [...history, ...current, item];
      });
      return item.id;
    },

    async setPlacementEnabled({ id, enabled }, user) {
      await requireAdmin(user);
      readId(id);
      if (typeof enabled !== 'boolean') throw new InputError('开关状态无效');
      await updateSchedule((items) => {
        const item = items.find((entry) => entry.id === id);
        if (!item) throw new InputError('排期不存在');
        if (enabled) {
          if (item.endAt <= Date.now()) throw new InputError('排期已结束，请新建排期');
          validateSchedule(item, items.filter((entry) => entry.id !== id));
        }
        return items.map((entry) => entry.id === id ? { ...entry, enabled } : entry);
      });
    },

    async updatePlacementPayment({ id, payment, note }, user) {
      await requireAdmin(user);
      readId(id);
      if (!['paid', 'unpaid'].includes(payment)) throw new InputError('收款状态无效');
      const checkedNote = optionalText(note, 120, '合作备注');
      await updateSchedule((items) => {
        if (!items.some((item) => item.id === id)) throw new InputError('排期不存在');
        return items.map((item) => item.id === id ? { ...item, payment, note: checkedNote } : item);
      });
    },

    async recordPlacement({ id, event }, user) {
      readId(id);
      if (!['impression', 'click'].includes(event)) throw new InputError('统计事件无效');
      const { items } = await loadSchedule();
      if (!items.some((item) => item.id === id && activeAt(item, Date.now()))) return;
      const day = Math.floor((Date.now() + 8 * 3600000) / 86400000);
      await insertOnce({ _id: key('placementEvent', id, event, user, day), recordType: 'placementEvent', placementId: id, event, createdAt: Date.now() });
    },
  };
};
