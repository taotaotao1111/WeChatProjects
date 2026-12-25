const cloud = require('wx-server-sdk');
const { createHash } = require('node:crypto');
const { handleHttp } = require('./wechat-http');
const { companyActivities, directMessages } = require('./direct-messages');
const experienceFixtures = require('./experience-fixtures.json');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const records = db.collection('alumni_records');
const batchSize = 100;
const paging = require('./pagination')(db, records, () => new InputError('分页已失效，请刷新后重试'));
const listProjection = { description: false, facts: false, highlights: false, images: false };
const categories = ['求职招聘', '创业合作', '职业发展', '生活互助', '兴趣社交'];
const industries = ['不限行业', '互联网', '金融', '制造业', '汽车', '医疗健康', '教育', '其他', '建筑工程', '建筑设计', '养老服务'];
const districts = ['全上海', '浦东', '徐汇', '黄浦', '静安', '长宁', '普陀', '虹口', '杨浦', '闵行', '宝山', '嘉定', '松江', '青浦', '奉贤', '金山', '崇明'];
const anonymousAuthor = { name: '校友用户', initial: '校', profile: '武理沪联', role: '' };
const degrees = ['本科', '硕士', '博士'];
const daysInMs = 86400000;
const validityDays = [7, 15, 30];
const recruiting = { role: '岗位名称', experience: '经验要求', application: '投递方式' };
const jobSeeking = { role: '目标岗位', experience: '已有经验', support: '希望获得' };
const partnership = { stage: '项目阶段', role: '寻找角色', cooperation: '合作方式' };

class InputError extends Error {}

function key(...parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

function readId(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) throw new InputError('信息编号无效');
  return value;
}

function requiredText(value, max, field) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new InputError(field + '应为 1–' + max + ' 字');
  }
  return value.trim();
}

async function find(id, recordType) {
  const result = await records.where({ _id: id, recordType }).limit(1).get();
  return result.data[0] || null;
}

async function scan(filter, projection) {
  const results = [];
  let cursor = '';
  while (true) {
    const criteria = cursor ? { ...filter, _id: db.command.gt(cursor) } : filter;
    const batch = records.where(criteria).orderBy('_id', 'asc').limit(batchSize);
    const { data } = await (projection ? batch.field(projection) : batch).get();
    results.push(...data);
    if (data.length < batchSize) return results;
    cursor = data[data.length - 1]._id;
  }
}

async function insertOnce(record) {
  try {
    await records.add({ data: record });
    return record;
  } catch (error) {
    const existing = await find(record._id, record.recordType);
    if (existing) return existing;
    throw error;
  }
}

function newestFirst(a, b) {
  return b.createdAt - a.createdAt;
}

function postView(post, user, authorVerified = false) {
  const { _id, owner, kind, category, industry, district, title, summary, label, context,
    description, author, facts, validity, createdAt, expiresAt } = post;
  return {
    id: _id, managed: Boolean(post.managed), kind, category, industry, district, title, summary, label, context,
    description, author, validity, createdAt, expiresAt, authorVerified,
    facts: post.renewedFrom ? (facts || []).map((fact) => fact.label === '信息有效期' ? { ...fact, value: validity } : fact) : facts,
    highlights: post.highlights, authorType: post.authorType, companyId: post.companyId,
    reviewStatus: post.reviewStatus, reviewNote: owner === user ? post.reviewNote : undefined,
    ...(post.contentSource ? { contentSource: post.contentSource } : {}),
    images: post.images, businessTags: post.businessTags, publicPhone: post.publicPhone,
    completionLabel: post.completionLabel || '',
    own: owner === user,
    withdrawn: Boolean(post.withdrawnAt),
    expired: expiresAt <= Date.now(),
  };
}

function contactView(record, post, user) {
  const { _id, postId, message, status, createdAt } = record;
  const incoming = record.recipient === user;
  const outgoing = record.owner === user;
  const ownWechatId = incoming ? record.recipientWechatId : record.wechatId;
  const otherWechatId = incoming ? record.wechatId : record.recipientWechatId;
  return {
    id: _id, postId, message, status, createdAt, post: postView(post, user),
    wechatId: status === 'accepted' && (incoming || outgoing) ? otherWechatId || '' : '',
    hasSharedWechatId: (incoming || outgoing) && Boolean(ownWechatId),
  };
}

function readWechatId(value) {
  if (typeof value !== 'string' || value.trim().length > 30) throw new InputError('请输入有效的微信号');
  return value.trim();
}

function pendingContacts(user) {
  return { recordType: 'contact', recipient: user, status: 'pending' };
}

function verificationView(record) {
  if (!record) return null;
  const { name, college, major, year, degree, status, createdAt } = record;
  return { name, college, major, year, degree, status, createdAt, reviewNote: record.reviewNote || '' };
}

function configuredAdmins() {
  return (process.env.ALUMNI_ADMIN_OPENIDS || '').split(',').map((id) => id.trim()).filter(Boolean);
}

function isAdminOwner(user) {
  const owner = process.env.ALUMNI_OWNER_OPENID?.trim() || configuredAdmins()[0];
  return Boolean(user && owner === user);
}

function isConfiguredAdmin(user) {
  return isAdminOwner(user) || configuredAdmins().includes(user);
}

async function isAdmin(user) {
  if (isConfiguredAdmin(user)) return true;
  const grant = await find(key('adminGrant', user), 'adminGrant');
  return grant?.active === true;
}

async function requireAdmin(user) {
  if (!await isAdmin(user)) throw new InputError('当前账号没有管理权限');
}

function requireAdminOwner(user) {
  if (!isAdminOwner(user)) throw new InputError('只有创始管理员可以管理其他管理员');
}

async function adminCandidate(code) {
  const account = await find(readId(code), 'accountProfile');
  if (!account?.owner || !account.nickname) throw new InputError('账号编号未匹配，请让对方先保存昵称');
  if (isConfiguredAdmin(account.owner)) throw new InputError('该账号已通过云端配置拥有管理权限');
  return account;
}

async function managedAdminList() {
  const grants = await scan({ recordType: 'adminGrant', active: true });
  const people = await identities(grants.map((grant) => grant.owner), false);
  return grants.sort(newestFirst).map((grant) => ({
    id: grant._id, name: people.get(grant.owner)?.author?.name || '校友用户',
  }));
}

function accountAuthor(profile) {
  if (!profile) return anonymousAuthor;
  return { ...anonymousAuthor, name: profile.nickname, initial: Array.from(profile.nickname)[0], avatar: profile.avatar, personalized: true };
}

function readAvatar(value, label = '头像') {
  if (typeof value !== 'string' || value.length > 174764 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new InputError('请选择小于 128 KB 的' + label + '图片');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value || bytes.length > 131072) throw new InputError(label + '图片无效');
  const isPng = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  const isJpeg = bytes.subarray(0, 3).toString('hex') === 'ffd8ff' && bytes.subarray(-2).toString('hex') === 'ffd9';
  if (!isPng && !isJpeg) throw new InputError('请选择 JPG 或 PNG ' + label);
  return { data: value, extension: isPng ? 'png' : 'jpg', id: key('avatar', value) };
}

function postFields({ category, industry, district, title, description, highlights }, validity, kind, oldFacts = []) {
  if (!categories.includes(category) || !industries.includes(industry) || !districts.includes(district)) {
    throw new InputError('请选择分类、行业和地区');
  }
  title = requiredText(title, 40, '标题');
  description = requiredText(description, 600, '详细介绍');
  const labels = category === '创业合作' ? partnership : category === '求职招聘' ? (kind === 'opportunity' ? recruiting : jobSeeking) : {};
  if (highlights === undefined) {
    highlights = Object.fromEntries(Object.entries(labels).map(([key, label]) => [key, oldFacts.find((fact) => fact.label === label)?.value]));
  }
  if (!highlights || typeof highlights !== 'object' || Array.isArray(highlights)) throw new InputError('请检查补充信息');
  const normalizedHighlights = {};
  const highlightFacts = [];
  for (const [key, label] of Object.entries(labels)) {
    const raw = highlights[key];
    if (raw === undefined || raw === '') continue;
    if (typeof raw !== 'string' || raw.trim().length > 80) throw new InputError(label + '最多填写 80 字');
    if (raw.trim()) {
      normalizedHighlights[key] = raw.trim();
      highlightFacts.push({ label, value: normalizedHighlights[key] });
    }
  }
  const baseFacts = [
    { label: '信息分类', value: category },
    { label: '所属行业', value: industry },
    { label: '所在地区', value: district === '全上海' ? district : '上海 · ' + district },
    { label: '信息有效期', value: validity },
  ];
  const currentLabels = new Set([...Object.values(labels), ...baseFacts.map((fact) => fact.label)]);
  return {
    category, industry, district, title, description,
    highlights: normalizedHighlights,
    summary: description.replace(/\s+/g, ' '),
    context: category + ' · ' + industry,
    facts: [...highlightFacts, ...baseFacts, ...oldFacts.filter((fact) => !currentLabels.has(fact.label))],
  };
}

function completionLabel(post) {
  if (post.category === '创业合作') return '已找到合伙人';
  if (post.category === '求职招聘' && post.kind === 'opportunity') return '已招满';
  return '已解决';
}

async function withdraw(filter) {
  const { stats } = await records.where(filter).update({ data: { expiresAt: 0, withdrawnAt: Date.now() } });
  if (!stats.updated) throw new InputError('无法下架这条信息');
}

async function findPosts(ids) {
  const unique = Array.from(new Set(ids));
  const posts = new Map();
  for (let offset = 0; offset < unique.length; offset += batchSize) {
    const batch = unique.slice(offset, offset + batchSize);
    const result = await records.where({ recordType: 'post', _id: db.command.in(batch) }).limit(batchSize).get();
    for (const post of result.data) posts.set(post._id, post);
  }
  return posts;
}

// Read current account data rather than copying avatars into every post/contact.
async function identities(owners, includeAvatar = true) {
  const ids = [...new Set(owners.filter(Boolean))].flatMap((owner) => [key('accountProfile', owner), key('verification', owner)]);
  const result = new Map();
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    let query = records.where({ _id: db.command.in(ids.slice(offset, offset + batchSize)), recordType: db.command.in(['accountProfile', 'verification']) }).limit(batchSize);
    query = query.field({ _id: true, recordType: true, owner: true, nickname: true, status: true, ...(includeAvatar ? { avatar: true } : {}) });
    for (const entry of (await query.get()).data) {
      const identity = result.get(entry.owner) || {};
      if (entry.recordType === 'accountProfile') identity.author = accountAuthor(entry);
      else identity.verified = entry.status === 'approved';
      result.set(entry.owner, identity);
    }
  }
  return result;
}

function withIdentity(post, user, people, brief = false) {
  const identity = people.get(post.owner);
  const value = postView({ ...post, author: (post.authorType === 'company' ? post.author : identity?.author) || post.author || anonymousAuthor }, user, !post.managed && (post.authorType === 'company' || Boolean(identity?.verified)));
  if (brief) {
    delete value.description;
    delete value.facts;
    delete value.highlights;
    delete value.images;
    delete value.publicPhone;
    value.summary = (value.summary || '').slice(0, 100);
  }
  return value;
}

async function personalList(kind, cursor, user) {
  const scope = key('personalList', user, kind);
  if (kind === 'publications') {
    const page = paging.finish(await paging.read(db.command.and([{ recordType: 'post', owner: user }, db.command.or([
      { authorType: 'personal' }, { authorType: db.command.exists(false) },
    ])]), cursor, scope, listProjection), scope);
    return { ...page, items: page.items.map((post) => { const view = postView(post, user); delete view.author; return view; }) };
  }
  if (kind !== 'favorites') throw new InputError('列表类型无效');
  const page = paging.finish(await paging.read({ recordType: 'favorite', owner: user }, cursor, scope), scope);
  const posts = await findPosts(page.items.map((item) => item.postId));
  return { ...page, items: page.items.map((item) => posts.get(item.postId)).filter((post) => post && !post.withdrawnAt)
    .map((post) => { const view = postView(post, user); delete view.description; delete view.facts; delete view.highlights; delete view.author; return view; }) };
}

const { normalize: normalizeImport, profileFields } = require('./company-import');
async function hiringCounts(companyId) {
  const filter = { recordType: 'post', authorType: 'company', type: '招聘', reviewStatus: 'approved', expiresAt: db.command.gt(Date.now()) };
  if (companyId) filter.companyId = companyId;
  const jobs = await scan(filter, { _id: true, companyId: true });
  const counts = new Map();
  for (const job of jobs) counts.set(job.companyId, (counts.get(job.companyId) || 0) + 1);
  return counts;
}

const companyCardFields = {
  managedBy: true,
  recordType: true, shortName: true, logoImage: true,
  _id: true, createdAt: true, name: true, logo: true, industry: true,
  district: true, tagline: true, jobCount: true, viewCount: true,
};

function companyCard(company) {
  const { _id: id, name, logo, industry, district, tagline, jobCount, viewCount } = company;
  return { id, name, logo, industry, district, tagline, shortName: company.shortName,
    ...(company.recordType === 'companyImport' ? { unclaimed: true, managed: !!company.managedBy, verified: false } : {}), jobCount: jobCount || 0, viewCount: viewCount || 0 };
}

function publicCompanyFilter() {
  return { recordType: 'company', status: 'approved', certificationExpiresAt: db.command.gt(Date.now()) };
}

const entryTypes = {
  personal: {
    求职: ['request', '求职招聘'], 招聘内推: ['opportunity', '求职招聘'],
    交友: ['request', '兴趣社交'], 生活求助: ['request', '生活互助'], 二手闲置: ['opportunity', '生活互助'],
  },
  company: {
    业务推广: ['opportunity', '创业合作'], 供需对接: ['request', '创业合作'],
    招聘: ['opportunity', '求职招聘'], 活动与赞助: ['opportunity', '职业发展'],
  },
};

function companyStatus(company) {
  if (!company) return null;
  const expired = company.status === 'approved' && company.certificationExpiresAt <= Date.now();
  return {
    ...companyCard(company), importId: company.importId, status: expired ? 'expired' : company.status,
    certificationExpiresAt: company.certificationExpiresAt, reviewNote: company.reviewNote || '',
    licenseNumber: company.licenseNumber, alumniRelation: company.alumniRelation,
    description: company.description, publicPhone: company.publicPhone, logoImage: company.logoImage, coverImage: company.coverImage, address: company.address, businessTags: company.businessTags || [],
  };
}

function optionalText(value, max, label) {
  return value === undefined || value === '' ? '' : requiredText(value, max, label);
}

function maskedPhone(phone) {
  if (phone === undefined || phone === '') return '';
  if (typeof phone !== 'string' || !/^1[0-9]{10}$/.test(phone.trim())) throw new InputError('请输入 11 位手机号');
  const value = phone.trim();
  return value.slice(0, 3) + '****' + value.slice(-4);
}

function readBusinessTags(value = '') {
  return optionalText(value, 120, '业务标签').split(/[,，、]/).map((tag) => tag.trim()).filter(Boolean).slice(0, 6);
}

const experienceEnabled = process.env.ALUMNI_ENABLE_EXAMPLES === 'true';
const experienceRecordType = 'experiencePreview';
const experienceRecordId = key(experienceRecordType, experienceFixtures.revision);

const recommendationActions = require('./recommendations')({
  db, records, key, find, insertOnce, readId, requiredText, optionalText, findPosts, publicCompanyFilter, InputError,
});
const { recordMatchContact, ...publicRecommendationActions } = recommendationActions;
const media = require('./image-storage')({ db, key, records, find, readId, requireAdmin, InputError, readAvatar });
const { activePlacements, ...placementActions } = require('./placements')({
  db, records, key, find, insertOnce, readId, requiredText, optionalText, image: media.image, publicCompanyFilter, requireAdmin, InputError,
});
const { requireLeadConsent, ...aiActions } = require('./ai-matching')({
  db, records, paging, key, find, insertOnce, readId, requiredText, publicCompanyFilter, districts, industries, entryTypes, InputError,
  provider: require('./ai-provider').createProvider({ env: process.env, request: globalThis.fetch }),
  publishDraft: (values, user) => actions.publishAs(values, user, { aiDraft: true }),
  rules: recommendationActions.recommendations,
});

const management = require('./managed-company')({
  records, db, find, readId, isAdmin, requireAdmin, InputError, postView, profileFields,
});
const actions = {
  ...management.actions,
  ...media.actions,
  ...directMessages({
    db, records, paging, key, find, readId, requiredText, insertOnce, publicCompanyFilter, identities, anonymousAuthor, InputError,
    recordMatchContact, requireLeadConsent, operator: management.operator,
  }),
  ...publicRecommendationActions,
  ...placementActions,
  ...aiActions,
  async homePins(payload, user) {
    const active = await activePlacements();
    const companyPins = active.filter((item) => item.type === 'company');
    const feedPins = active.filter((item) => item.type === 'feed');
    const [companies, posts] = await Promise.all([
      Promise.all(companyPins.map((pin) => find(pin.companyId, 'company'))),
      findPosts(feedPins.map((pin) => pin.targetId)),
    ]);
    const people = await identities([...posts.values()].map((post) => post.owner), false);
    return {
      companies: companyPins.flatMap((pin, index) => companies[index] ? [{
        ...companyCard(companies[index]), pinned: true, placementId: pin.id,
      }] : []),
      posts: feedPins.flatMap((pin) => posts.has(pin.targetId) ? [{
        ...withIdentity(posts.get(pin.targetId), user, people, true), pinned: true, placementId: pin.id,
      }] : []),
    };
  },
  async experiencePreview({ channel }) {
    if (!experienceEnabled || !['develop', 'trial'].includes(channel)) return null;
    const record = await find(experienceRecordId, experienceRecordType);
    return record?.data || null;
  },

  async seedExperiencePreview(payload, user) {
    await requireAdmin(user);
    if (!experienceEnabled) throw new InputError('云端样例已停用');
    return seedExperiencePreview();
  },

  async importCompany(payload, user) {
    await requireAdmin(user);
    const row = normalizeImport(payload, { key, readAvatar: () => null, industries, districts, InputError });
    if (payload.logo) row.logoImage = await media.image(payload.logo, 'logo', user, '企业标识', row._id);
    if ((await records.where({ recordType: 'company', licenseNumber: row.licenseNumber,
      status: db.command.in(['pending', 'approved']) }).count()).total) throw new InputError('企业已存在或正在审核');
    const saved = await insertOnce(row);
    return { id: saved._id, name: saved.name, duplicate: saved !== row };
  },

  async companyImports({ cursor = '', id = '' }, user) {
    await requireAdmin(user);
    const scope = key('companyImports', user, id);
    const page = paging.finish(await paging.read({ recordType: 'companyImport', ...(id ? { _id: readId(id) } : {}) }, cursor, scope,
      { _id: true, name: true, createdAt: true, status: true, companyId: true, managedBy: true }), scope);
    const ids = page.items.filter(r => r.status === 'unclaimed').map(r => r._id);
    const pending = ids.length ? await scan({ recordType: 'company', status: 'pending',
      importId: db.command.in(ids) }, { _id: true, importId: true }) : [];
    return { ...page, items: page.items.map(r => ({ id: r._id, name: r.name, status: r.status,
      companyId: r.companyId, managed: !!r.managedBy, mine: r.managedBy === user,
      claimPending: pending.some(application => application.importId === r._id) })) };
  },

  // Retire only the signed-in administrator's expired integration fixture.
  async archiveTestCompany(payload, user) {
    await requireAdmin(user);
    const id = key('company', user);
    const posts = await scan({ recordType: 'post', owner: user, companyId: id }, { _id: true });
    return db.runTransaction(async tx => {
      const collection = tx.collection('alumni_records');
      const original = collection.doc(id);
      const { data: row } = await original.get();
      const archivedAt = Date.now();
      if (row?.recordType !== 'company' || row.owner !== user || row.importId ||
          row.name !== '【测试】武理沪联联调企业' || companyStatus(row)?.status !== 'expired') {
        throw new InputError('仅能归档本人已到期的联调企业');
      }
      for (const post of posts) {
        const { data: current } = await collection.doc(post._id).get();
        if (current?.recordType !== 'post' || current.owner !== user || current.companyId !== id ||
            current.managed || current.title !== '【测试】前端工程师' || !(current.expiresAt <= archivedAt)) {
          throw new InputError('存在其他关联内容，请先核实');
        }
      }
      const { _id, ...snapshot } = row;
      await collection.doc(key('archivedCompany', id, archivedAt)).set({ data: {
        ...snapshot, recordType: 'archivedCompany', originalId: id, archivedAt,
      } });
      for (const post of posts) await collection.doc(post._id).update({ data: { recordType: 'archivedPost', archivedAt } });
      await original.remove();
      return { archivedPosts: posts.length };
    });
  },

  async companyContact({ id }, user) {
    await requireAdmin(user);
    const row = await find(readId(id), 'companyImport');
    if (!row) throw new InputError('资料不存在');
    return row.privateContact;
  },

  async myCompany(payload, user) {
    const row = await find(key('company', user), 'company');
    const result = companyStatus(row);
    if (result?.status === 'approved' && row.importId) {
      const source = await find(row.importId, 'companyImport');
      if (source?.companyId === row._id) {
        result.jobDrafts = management.drafts(source);
        result.privateContact = source.privateContact;
        result.contactVisibility = row.contactVisibility || [];
      }
    }
    return result;
  },

  async applyCompany(values, user) {
    const _id = key('company', user);
    const existing = await find(_id, 'company');
    const status = companyStatus(existing)?.status;
    if (status === 'pending') return companyStatus(existing);
    if (status === 'approved') throw new InputError('企业已认证');
    const licenseNumber = requiredText(values.licenseNumber, 18, '统一社会信用代码').toUpperCase();
    if (!/^[0-9A-Z]{18}$/.test(licenseNumber)) throw new InputError('请输入 18 位统一社会信用代码');
    const imported = await find(key('companyImport', licenseNumber), 'companyImport');
    if ((existing?.status === 'approved' || existing?.boundLicense) && existing.licenseNumber !== licenseNumber) throw new InputError('续期请使用原企业信用代码');
    if (values.importId && imported?._id !== values.importId) throw new InputError('信用代码与认领企业不匹配');
    if (imported && (imported.name !== values.name?.trim() ||
        (imported.status !== 'unclaimed' && imported.companyId !== _id))) throw new InputError('企业名称不匹配或已被认领');
    const fields = {
      importId: imported?._id || '',
      name: requiredText(values.name, 60, '企业名称'), licenseNumber,
      alumniRelation: requiredText(values.alumniRelation, 400, '校友关系说明'),
      industry: requiredText(values.industry, 24, '行业'),
      district: requiredText(values.district, 24, '地区'),
      tagline: requiredText(values.tagline, 80, '一句话业务'),
      licenseImage: await media.image(values.licenseImage, 'licenseImage', user, '营业执照', _id),
      alumniProof: await media.image(values.alumniProof, 'alumniProof', user, '校友关系证明', _id),
      status: 'pending', appliedAt: Date.now(), reviewNote: '',
    };
    if (!existing) return companyStatus(await insertOnce({
      _id, recordType: 'company', owner: user, createdAt: Date.now(), ...fields,
    }));
    const { stats } = await records.where({ _id, recordType: 'company', owner: user, status: existing.status,
      appliedAt: existing.appliedAt }).update({ data: fields });
    if (!stats.updated) throw new InputError('申请状态已变化，请刷新后重试');
    return companyStatus({ ...existing, ...fields });
  },

  async readCompanyEvidence({ id }, user) {
    await requireAdmin(user);
    const company = await find(readId(id), 'company');
    if (!company || company.status !== 'pending') throw new InputError('申请已处理或不存在');
    return { licenseImage: company.licenseImage, alumniProof: company.alumniProof };
  },

  async reviewCompany({ id, status, note = '', days = 365 }, user) {
    await requireAdmin(user);
    if (!['approved', 'rejected', 'supplement'].includes(status) || !Number.isInteger(days) || days < 1 || days > 1095) {
      throw new InputError('请选择有效的审核结果和认证有效期');
    }
    const reviewNote = status === 'approved' ? '' : requiredText(note, 120, '审核原因');
    const reviewedAt = Date.now();
    const pending = await find(readId(id), 'company');
    if (pending?.status !== 'pending') throw new InputError('申请已处理或不存在');
    const decision = { status, reviewNote, reviewedAt, certificationExpiresAt: status === 'approved' ? reviewedAt + days * daysInMs : 0 };
    if (status === 'approved' && !pending.importId && await find(key('companyImport', pending.licenseNumber), 'companyImport')) {
      throw new InputError('企业资料已更新，请退回补充后重新认领');
    }
    if (status === 'approved' && pending.importId) {
      if (pending.owner === user) throw new InputError('请由另一位管理员核验认领证明');
      return db.runTransaction(async tx => {
        const collection = tx.collection('alumni_records');
        const target = collection.doc(id);
        const origin = collection.doc(pending.importId);
        const { data: current } = await target.get();
        const { data: source } = await origin.get();
        if (current?.status !== 'pending' || current.appliedAt !== pending.appliedAt ||
            current.importId !== pending.importId || source?.recordType !== 'companyImport' ||
            current.licenseNumber !== source.licenseNumber || source.name !== current.name ||
            (source.status !== 'unclaimed' && source.companyId !== id)) throw new InputError('认领状态已变化，请刷新');
        await management.handover(collection, source, current);
        await target.update({ data: { ...(source.status === 'unclaimed' ? profileFields(source) : {}),
          ...(source.managedBy ? { address: source.address || '', ...(source.coverImage ? { coverImage: source.coverImage } : {}) } : {}),
          boundLicense: source.licenseNumber, ...decision } });
        await origin.update({ data: { status: 'claimed', companyId: id, reviewedAt, managedBy: '', previousOperator: source.managedBy || source.previousOperator || '' } });
        return { id };
      });
    }
    const { stats } = await records.where({ _id: id, recordType: 'company', status: 'pending', appliedAt: pending.appliedAt }).update({
      data: decision,
    });
    if (!stats.updated) throw new InputError('申请已处理或不存在');
  },

  async updateCompany(values, user) {
    const changes = {
      ...(values.contactVisibility !== undefined ? { contactVisibility: ['phone', 'email', 'wechat'].filter(k =>
        Array.isArray(values.contactVisibility) && values.contactVisibility.includes(k)) } : {}),
      updatedAt: Date.now(),
      tagline: requiredText(values.tagline, 80, '一句话业务'),
      address: optionalText(values.address, 120, '地址'),
      ...(values.clearPhone === true ? { publicPhone: '' } : values.phone ? { publicPhone: maskedPhone(values.phone) } : {}),
      description: optionalText(values.description, 1000, '企业介绍'),
      businessTags: readBusinessTags(values.businessTags),
      ...(values.logo ? { logoImage: await media.image(values.logo, 'logo', user, '企业标识', values.managedId || key('company', user)) } : {}),
      ...(values.cover ? { coverImage: await media.image(values.cover, 'cover', user, '企业头图', values.managedId || key('company', user)) } : {}),
    };
    if (values.managedId) {
      const row = await management.requireOperator(values.managedId, user);
      delete changes.contactVisibility;
      delete changes.publicPhone;
      const { stats } = await records.where({ _id: row._id, recordType: 'companyImport', status: 'unclaimed', managedBy: user })
        .update({ data: changes });
      if (!stats.updated) throw new InputError('企业已移交');
      return actions.managedCompany({ id: row._id }, user);
    }
    const { stats } = await records.where({ ...publicCompanyFilter(), _id: key('company', user), owner: user }).update({ data: changes });
    if (!stats.updated) throw new InputError('企业认证有效后可维护主页');
    return actions.myCompany({}, user);
  },

  async companyDashboard(payload, user) {
    const companyId = key('company', user);
    const since = Date.now() - 7 * daysInMs;
    const [views, contacts, favorites] = await Promise.all(['companyVisit', 'contact', 'favorite'].map((recordType) =>
      records.where({ recordType, companyId, createdAt: db.command.gt(since) }).count()));
    return { views: views.total, contacts: contacts.total, favorites: favorites.total };
  },

  async inquireCompanyPromotion({ placement, note }, user) {
    const companyId = key('company', user);
    if (companyStatus(await find(companyId, 'company'))?.status !== 'approved') throw new InputError('企业认证有效后可咨询推广');
    if (!['Banner', '置顶'].includes(placement)) throw new InputError('请选择推广位置');
    note = requiredText(note, 120, '联系方式与咨询说明');
    const createdAt = Date.now();
    await insertOnce({
      _id: key('promotionInquiry', companyId, placement, note),
      recordType: 'promotionInquiry', companyId, owner: user, placement, note, createdAt, status: 'pending',
    });
  },

  async reviewPromotionInquiry({ id, note = '' }, user) {
    await requireAdmin(user);
    const followUpNote = note ? requiredText(note, 120, '跟进备注') : '';
    const { stats } = await records.where({ _id: readId(id), recordType: 'promotionInquiry', status: 'pending' }).update({
      data: { status: 'handled', followUpNote, reviewedAt: Date.now() },
    });
    if (!stats.updated) throw new InputError('咨询已处理或不存在');
  },

  async companyPublications({ cursor = '' }, user) {
    const scope = key('companyPublications', user);
    const page = paging.finish(await paging.read({ recordType: 'post', owner: user, authorType: 'company', companyId: key('company', user) },
      cursor, scope, listProjection), scope);
    return { ...page, items: page.items.map((post) => postView(post, user)) };
  },

  async publishAs({ authorType, type, days, submissionId, ...values }, user, { aiDraft = false } = {}) {
    if (!Object.hasOwn(entryTypes, authorType) || !Object.hasOwn(entryTypes[authorType], type) ||
        !(authorType === 'company' ? [30, 90] : [7, 30]).includes(days)) throw new InputError('请选择发布类型和有效期');
    if (typeof submissionId !== 'string' || !/^[a-z0-9-]{8,80}$/.test(submissionId)) throw new InputError('请重新打开发布表单');
    const managed = Boolean(values.managedId);
    if (managed && (authorType !== 'company' || aiDraft)) throw new InputError('请选择企业发布');
    const company = managed ? await management.requireOperator(values.managedId, user)
      : authorType === 'company' ? await find(key('company', user), 'company') : null;
    if (managed && values.draftIndex !== undefined && (type !== '招聘' || !Number.isInteger(values.draftIndex) ||
        !company.jobDrafts?.[values.draftIndex])) throw new InputError('岗位草稿不存在');
    if (!managed && authorType === 'company' && companyStatus(company)?.status !== 'approved') throw new InputError('企业认证有效后可发布');
    const _id = managed ? key('managedPost', company._id, user, submissionId) : key('identityPost', user, authorType, type, submissionId);
    const existing = await find(_id, 'post');
    if (existing) return postView(existing, user);
    const createdAt = Date.now();
    if (company) {
      const recent = await records.where({ recordType: 'post', companyId: company._id,
        createdAt: db.command.gt(createdAt - daysInMs) }).count();
      if (recent.total >= 5) throw new InputError('企业 24 小时内最多发布 5 条');
    }
    const [kind, category] = entryTypes[authorType][type];
    const title = requiredText(values.title, 30, '标题');
    const description = requiredText(values.description, company ? 2000 : 1000, '正文');
    if (!industries.includes(values.industry) || !districts.includes(values.district)) throw new InputError('请选择行业和地区');
    const rawImages = values.images ?? [];
    if (!Array.isArray(rawImages) || rawImages.length > 9) throw new InputError('最多上传 9 张图片');
    const images = await Promise.all(rawImages.map(image => media.image(image, 'post', user, '配图', _id)));
    const pending = Boolean(company) || aiDraft || process.env.ALUMNI_REVIEW_PERSONAL === 'true';
    const author = company ? { name: company.name, initial: company.name.slice(0, 1), profile: company.industry, role: managed ? '管理员代运营' : '认证企业' } : anonymousAuthor;
    const record = {
      ...(managed ? { managed: true, ...(values.draftIndex !== undefined ? { draftIndex: values.draftIndex } : {}) } : {}),
      _id, recordType: 'post', owner: user, authorType, type, kind, category,
      ...(company ? { companyId: company._id, businessTags: readBusinessTags(values.businessTags) } : {}),
      industry: values.industry, district: values.district, title, description, summary: description.replace(/\s+/g, ' '),
      images, publicPhone: maskedPhone(values.phone), label: type, context: type + ' · ' + values.industry, author, createdAt, days,
      ...(aiDraft ? { contentSource: 'aiDraft' } : {}),
      validity: days + ' 天有效', expiresAt: pending ? 0 : createdAt + days * daysInMs,
      reviewStatus: pending ? 'pending' : 'approved',
    };
    const post = await (managed ? management.savePost(record, user) : insertOnce(record));
    return postView(post, user);
  },

  async reviewIdentityPost({ id, status, note = '' }, user) {
    await requireAdmin(user);
    if (!['approved', 'rejected'].includes(status)) throw new InputError('审核状态无效');
    const reviewNote = status === 'rejected' ? requiredText(note, 120, '驳回原因') : '';
    const post = await find(readId(id), 'post');
    if (!post || post.reviewStatus !== 'pending' || post.withdrawnAt) throw new InputError('内容已处理或不存在');
    if (status === 'approved' && post.managed) await management.requireOperator(post.companyId, post.owner);
    if (status === 'approved' && post.authorType === 'company' && !post.managed &&
        companyStatus(await find(post.companyId, 'company'))?.status !== 'approved') throw new InputError('企业认证已失效');
    const reviewedAt = Date.now();
    const { stats } = await records.where({ _id: id, recordType: 'post', reviewStatus: 'pending', expiresAt: 0 }).update({
      data: { reviewStatus: status, reviewNote, reviewedAt, expiresAt: status === 'approved' ? reviewedAt + post.days * daysInMs : 0 },
    });
    if (!stats.updated) throw new InputError('内容已处理或不存在');
  },

  async reviewIdentityPosts({ ids, status, note = '' }, user) {
    await requireAdmin(user);
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 20) throw new InputError('每批请选择 1–20 条内容');
    if (!['approved', 'rejected'].includes(status)) throw new InputError('审核状态无效');
    const uniqueIds = [...new Set(ids.map(readId))];
    if (status === 'rejected') note = requiredText(note, 120, '驳回原因');
    const failed = [];
    for (const id of uniqueIds) {
      try {
        await actions.reviewIdentityPost({ id, status, note }, user);
      } catch (error) {
        if (!(error instanceof InputError)) console.error('batch review failed', error.errCode || error.code || error.name);
        failed.push({ id, message: error instanceof InputError ? error.message : '暂时无法处理，请重试' });
      }
    }
    return { updated: uniqueIds.length - failed.length, failed };
  },

  async companies({ includeUnclaimed = false, query = '', industry = '', district = '', hiring = false, activeOnly = false, cursor = '' }, user) {
    if ([query, industry, district].some((value) => typeof value !== 'string' || value.length > 60) ||
        typeof hiring !== 'boolean' || typeof activeOnly !== 'boolean') throw new InputError('筛选条件无效');
    const filter = {};
    if (industry) filter.industry = industry === '物流贸易' ? db.command.in(['物流', '贸易']) : industry;
    if (district) filter.district = district;
    const jobs = await hiringCounts();
    const clauses = query.trim().split(/\s+/).filter(Boolean).slice(0, 8).map((word) => {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regexp = db.RegExp({ regexp: escaped, options: 'i' });
      return db.command.or(['name', 'shortName', 'tagline', 'industry', 'district'].map((field) => ({ [field]: regexp })));
    });
    if (hiring) {
      const choices = [{ jobCount: db.command.gt(0) }];
      if (jobs.size) choices.push({ _id: db.command.in([...jobs.keys()]) });
      clauses.push(db.command.or(choices));
    }
    if (activeOnly) {
      const since = Date.now() - 30 * daysInMs;
      clauses.push(db.command.or(['createdAt', 'reviewedAt', 'updatedAt'].map((field) => ({ [field]: db.command.gt(since) }))));
    }
    const scope = key('companies', query, industry, district, hiring, activeOnly, includeUnclaimed);
    const eligible = includeUnclaimed === true ? db.command.or([publicCompanyFilter(),
      { recordType: 'companyImport', status: 'unclaimed' }]) : publicCompanyFilter();
    if (Object.keys(filter).length) clauses.push(filter);
    const criteria = clauses.length ? db.command.and([eligible, ...clauses]) : eligible;
    const [rows, count, placements] = await Promise.all([
      paging.read(criteria, cursor, scope, companyCardFields),
      cursor ? null : records.where(criteria).count(),
      cursor ? [] : activePlacements(),
    ]);
    const page = paging.finish(rows, scope);
    const pins = new Map(placements.filter((item) => item.type === 'company').map((item) => [item.companyId, item.id]));
    const { data: pinned } = pins.size ? await records.where(db.command.and([criteria, { _id: db.command.in([...pins.keys()]) }]))
      .limit(pins.size).field(companyCardFields).get() : { data: [] };
    const pinnedIds = new Set(pinned.map((company) => company._id));
    // Keep inline logos bounded even if every company has a full-size image.
    let remaining = 450000;
    const canOperate = [...pinned, ...page.items].some(r => r.managedBy && r.managedBy === user) && await isAdmin(user);
    function directoryCard(row) {
      const card = companyCard(row);
      if (card.managed) card.operating = canOperate && row.managedBy === user;
      card.jobCount = jobs.get(row._id) || card.jobCount;
      if (includeUnclaimed === true && row.logoImage?.storagePath) card.logoImage = row.logoImage;
      else if (includeUnclaimed === true && row.logoImage?.data?.length <= remaining) {
        remaining -= row.logoImage.data.length;
        card.logoImage = row.logoImage;
      }
      return card;
    }
    return { ...page, items: [
      ...pinned.map((company) => ({ ...directoryCard(company), pinned: true, placementId: pins.get(company._id) })),
      ...page.items.filter((company) => !pinnedIds.has(company._id)).map(directoryCard),
    ], ...(count ? { total: count.total } : {}) };
  },

  async company({ id }, user) {
    const result = await records.where({ ...publicCompanyFilter(), _id: readId(id) }).limit(1).get();
    let company = result.data[0];
    if (!company) {
      const row = await find(id, 'companyImport');
      if (row?.status === 'claimed' && row.companyId !== id) {
        const linked = await find(row.companyId, 'company');
        if (linked?.importId !== id || companyStatus(linked)?.status !== 'approved') return null;
        company = linked;
        id = linked._id;
      } else if (row?.status === 'unclaimed') company = row;
      else return null;
    }
    const contact = {};
    const jobs = await hiringCounts(id);
    if (company.importId && company.contactVisibility?.length) {
      const source = await find(company.importId, 'companyImport');
      if (source?.companyId === id) for (const k of ['phone', 'email', 'wechat']) {
        if (company.contactVisibility.includes(k)) contact[k] = source.privateContact[k];
      }
    }
    if (company.owner && company.owner !== user) {
      const createdAt = Date.now();
      const day = Math.floor((createdAt + 8 * 3600000) / daysInMs);
      try {
        await insertOnce({ _id: key('companyVisit', id, user, day), recordType: 'companyVisit', companyId: id, createdAt });
      } catch (error) {
        console.warn('company visit could not be recorded', error.code || error.name);
      }
    }
    const { cover, coverImage, logoImage, description, size, foundedYear, address, businessTags, offers, needs, publicPhone } = company;
    const recentPosts = await records.where({ recordType: 'post', companyId: id, expiresAt: db.command.gt(Date.now()) })
      .orderBy('createdAt', 'desc').limit(3).field({ _id: true, title: true }).get();
    return {
      ...companyCard(company), jobCount: jobs.get(id) || company.jobCount || 0,
      operating: !!company.managedBy && company.managedBy === user && await isAdmin(user), cover, coverImage, logoImage, description, size, foundedYear, address, publicPhone, contact,
      qualifications: company.qualifications || [], relatedEntities: company.relatedEntities || [],
      affiliations: company.affiliations || [], news: company.news || [],
      businessTags: Array.isArray(businessTags) ? businessTags : [],
      offers: companyActivities(offers, 'offers', key), needs: companyActivities(needs, 'needs', key),
      recentPosts: recentPosts.data.map(({ _id, title }) => ({ id: _id, title })),
    };
  },

  async feedPage({ cursor = '', kind = 'all', category = '', query = '' }, user) {
    if (!['all', 'company', 'opportunity', 'request'].includes(kind) || (category && !categories.includes(category)) || typeof query !== 'string' || query.length > 60) throw new InputError('筛选条件无效');
    query = query.trim();
    const filter = { recordType: 'post', expiresAt: db.command.gt(Date.now()) };
    if (kind === 'company') filter.authorType = 'company';
    else if (kind !== 'all') filter.kind = kind;
    if (category) filter.category = category;
    const words = query.split(/\s+/).filter(Boolean).slice(0, 8);
    const clauses = words.map((word) => {
      const regexp = db.RegExp({ regexp: word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), options: 'i' });
      return db.command.or(['title', 'summary', 'district', 'context', 'category', 'industry', 'highlights.role', 'highlights.experience', 'highlights.application', 'highlights.support', 'highlights.stage', 'highlights.cooperation'].map((field) => ({ [field]: regexp })));
    });
    const scope = key('feed', kind, category, query);
    const page = paging.finish(await paging.read(clauses.length ? db.command.and([filter, ...clauses]) : filter, cursor, scope, listProjection), scope);
    const [people, pending] = await Promise.all([
      identities(page.items.map((post) => post.owner), false), records.where(pendingContacts(user)).count(),
    ]);
    return { ...page, items: page.items.map((post) => withIdentity(post, user, people, true)), pendingCount: pending.total };
  },

  async profilePage(payload, user) {
    const [publications, favorites, outgoing, pending, verification, account] = await Promise.all([
      personalList('publications', '', user), personalList('favorites', '', user),
      records.where({ recordType: 'contact', owner: user }).count(), records.where(pendingContacts(user)).count(),
      find(key('verification', user), 'verification'), find(key('accountProfile', user), 'accountProfile'),
    ]);
    return { author: accountAuthor(account), adminAccountCode: account?._id || '', verification: verificationView(verification), isAdmin: await isAdmin(user), requestCount: outgoing.total, pendingCount: pending.total, publications, favorites };
  },

  async profileList({ kind, cursor = '' }, user) {
    return personalList(kind, cursor, user);
  },

  async messagesPage({ tab = 'incoming', cursor = '' }, user) {
    if (!['incoming', 'outgoing', 'notices'].includes(tab)) throw new InputError('消息类型无效');
    const scope = key('messages', user, tab);
    const pending = await records.where(pendingContacts(user)).count();
    if (tab === 'notices') {
      const rows = await paging.read({ recordType: 'post', owner: user }, cursor, scope, { _id: true, title: true, createdAt: true, reviewStatus: true, reviewNote: true });
      const verification = await find(key('verification', user), 'verification');
      const after = paging.position(cursor, scope);
      if (verification) {
        const t = verification.reviewedAt || verification.createdAt;
        if (!after || t < after.t || (t === after.t && verification._id < after.id)) rows.push({ ...verification, createdAt: t });
      }
      const company = await find(key('company', user), 'company');
      if (company) {
        const t = company.reviewedAt || company.appliedAt || company.createdAt;
        if (!after || t < after.t || (t === after.t && company._id < after.id)) rows.push({ ...company, createdAt: t });
      }
      const page = paging.finish(rows, scope);
      return { ...page, pendingCount: pending.total, items: page.items.map((item) => item.recordType === 'verification' ? {
        id: item._id, createdAt: item.createdAt, title: { approved: '校友认证已通过', rejected: '校友认证未通过' }[item.status] || '认证申请已提交',
        description: item.reviewNote || (item.status === 'pending' ? '等待管理员审核。' : ''),
      } : item.recordType === 'company' ? {
        id: item._id, createdAt: item.createdAt,
        title: { approved: '企业认证已通过', rejected: '企业认证未通过', supplement: '企业认证待补充' }[item.status] || '企业认证已提交',
        description: item.reviewNote || item.name,
      } : {
        id: item._id, createdAt: item.createdAt,
        title: { pending: '内容等待审核', rejected: '内容审核未通过' }[item.reviewStatus] || '发布成功',
        description: item.reviewNote ? item.title + ' · ' + item.reviewNote : item.title,
      }) };
    }
    const filter = { recordType: 'contact', [tab === 'incoming' ? 'recipient' : 'owner']: user };
    const page = paging.finish(await paging.read(filter, cursor, scope), scope);
    const posts = await findPosts(page.items.map((item) => item.postId));
    const people = await identities([...posts.values()].map((post) => post.owner).concat(page.items.map((item) => item.owner)));
    return { ...page, pendingCount: pending.total, items: page.items.filter((item) => posts.has(item.postId)).map((item) => {
      const post = posts.get(item.postId);
      const sender = people.get(item.owner)?.author || anonymousAuthor;
      const view = contactView(item, post, user);
      view.post = withIdentity(post, user, people, true);
      const avatar = tab === 'incoming' ? sender.avatar : view.post.author.avatar;
      view.post.author = { ...view.post.author };
      delete view.post.author.avatar;
      return { ...view, name: sender.name, initial: sender.initial, avatar, subject: '想联系你：' + post.title };
    }) };
  },

  async feed(payload, user) {
    const posts = await scan({ recordType: 'post', expiresAt: db.command.gt(Date.now()) });
    const people = await identities(posts.map((post) => post.owner), false);
    return posts.sort(newestFirst).map((post) => withIdentity(post, user, people));
  },

  async detail({ id }, user) {
    const post = await find(readId(id), 'post');
    if (!post || ((post.withdrawnAt || ['pending', 'rejected'].includes(post.reviewStatus)) && post.owner !== user && !(await isAdmin(user)))) {
      return { post: null, request: null, saved: false };
    }
    const [request, favorite, people] = await Promise.all([
      find(key('contact', user, id), 'contact'),
      find(key('favorite', user, id), 'favorite'),
      identities([post.owner]),
    ]);
    return { post: withIdentity(post, user, people), request: request ? contactView(request, post, user) : null, saved: Boolean(favorite) };
  },

  async publish({ kind, days, submissionId, ...values }, user) {
    if (values.authorType !== undefined) throw new InputError('请选择对应的身份发布入口');
    if (!['opportunity', 'request'].includes(kind) || !validityDays.includes(days)) {
      throw new InputError('请选择发布类型和有效期');
    }
    if (typeof submissionId !== 'string' || !/^[a-z0-9-]{8,80}$/.test(submissionId)) {
      throw new InputError('请重新打开发布表单');
    }
    const createdAt = Date.now();
    const validity = days + ' 天';
    const post = await insertOnce({
      _id: key('post', user, submissionId), recordType: 'post', owner: user,
      ...postFields(values, validity, kind),
      kind, createdAt,
      label: kind === 'opportunity' ? '校友资源' : '校友求助',
      validity: validity + '有效',
      expiresAt: createdAt + days * daysInMs,
      author: anonymousAuthor,
    });
    return withIdentity(post, user, await identities([user]));
  },

  async editPost({ id, ...values }, user) {
    const post = await find(readId(id), 'post');
    if (!post || post.owner !== user || post.expiresAt <= Date.now() || post.authorType) throw new InputError('这条信息暂无法通过旧表单编辑');
    const sameCategory = values.category === post.category;
    const highlights = values.highlights ?? (sameCategory ? post.highlights : undefined);
    const oldFacts = sameCategory ? post.facts || [] : [];
    const validity = (post.renewedFrom ? post.validity : post.facts?.find((fact) => fact.label === '信息有效期')?.value) || post.validity;
    const fields = postFields({ ...values, highlights }, validity, post.kind, oldFacts);
    const { stats } = await records.where({
      _id: id, recordType: 'post', owner: user, expiresAt: db.command.gt(Date.now()),
    }).update({ data: fields });
    if (!stats.updated) throw new InputError('这条信息暂无法编辑');
    return postView({ ...post, ...fields }, user);
  },

  async withdrawPost({ id }, user) {
    const post = await find(readId(id), 'post');
    if (post?.managed) await management.requireOperator(post.companyId, user);
    if (!post || post.owner !== user || post.completionLabel) throw new InputError('无法下架这条信息');
    if (post.withdrawnAt) return;
    await withdraw({ _id: id, recordType: 'post', owner: user, expiresAt: db.command.gt(0) });
  },

  async completePost({ id }, user) {
    const post = await find(readId(id), 'post');
    if (!post || post.owner !== user || post.withdrawnAt || (post.reviewStatus && post.reviewStatus !== 'approved')) throw new InputError('无法标记这条信息');
    if (post.completionLabel) return;
    const { stats } = await records.where({
      _id: id, recordType: 'post', owner: user, expiresAt: post.expiresAt, category: post.category,
    }).update({ data: { expiresAt: 0, completedAt: Date.now(), completionLabel: completionLabel(post) } });
    if (!stats.updated) throw new InputError('信息状态已变化，请刷新后重试');
  },

  async renewPost({ id, days, expiresAt }, user) {
    if (![...validityDays, 90].includes(days) || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) throw new InputError('请选择续期时长');
    const post = await find(readId(id), 'post');
    if (!post || post.owner !== user || post.withdrawnAt || post.completionLabel || (post.reviewStatus && post.reviewStatus !== 'approved') || (post.authorType === 'personal' && ![7, 30].includes(days))) throw new InputError('这条信息暂无法续期');
    if (post.authorType === 'company') {
      if (![30, 90].includes(days) || companyStatus(await find(post.companyId, 'company'))?.status !== 'approved') {
        throw new InputError('请选择企业有效期，并确保企业认证状态有效');
      }
    } else if (days === 90) throw new InputError('请选择正确的续期时长');
    if (post.expiresAt !== expiresAt) {
      if (post.renewedFrom === expiresAt && post.renewedDays === days) return;
      throw new InputError('信息有效期已更新，请刷新后重试');
    }
    const newExpiry = Math.max(post.expiresAt, Date.now()) + days * daysInMs;
    const validity = '已续期 ' + days + ' 天';
    const { stats } = await records.where({ _id: id, recordType: 'post', owner: user, expiresAt })
      .update({ data: { expiresAt: newExpiry, renewedFrom: expiresAt, renewedDays: days, validity } });
    if (!stats.updated) throw new InputError('信息状态已变化，请刷新后重试');
  },

  async favorite({ id, saved }, user) {
    const post = await find(readId(id), 'post');
    if (typeof saved !== 'boolean' || !post || (saved && ['pending', 'rejected'].includes(post.reviewStatus))) throw new InputError('信息不存在');
    const favoriteId = key('favorite', user, id);
    if (saved) {
      await insertOnce({ _id: favoriteId, recordType: 'favorite', owner: user, postId: id, ...(post.companyId ? { companyId: post.companyId } : {}), createdAt: Date.now() });
    } else {
      await records.where({ _id: favoriteId, recordType: 'favorite', owner: user }).remove();
    }
    return saved;
  },

  async contact({ id, message, wechatId = '' }, user) {
    const post = await find(readId(id), 'post');
    if (!post || post.managed || post.owner === user || post.expiresAt <= Date.now()) throw new InputError('这条信息暂无法申请联系');
    message = requiredText(message, 120, '联系说明');
    const request = await insertOnce({
      _id: key('contact', user, id), recordType: 'contact', owner: user, recipient: post.owner,
      postId: id, ...(post.companyId ? { companyId: post.companyId } : {}), message, wechatId: readWechatId(wechatId), status: 'pending', createdAt: Date.now(),
    });
    return contactView(request, post, user);
  },

  async respond({ id, status, wechatId = '' }, user) {
    if (!['accepted', 'declined'].includes(status)) throw new InputError('申请状态无效');
    const data = status === 'accepted' ? { status, recipientWechatId: readWechatId(wechatId) } : { status };
    const { stats } = await records.where({
      ...pendingContacts(user), _id: readId(id),
    }).update({ data });
    if (!stats.updated) throw new InputError('申请已处理或无法访问');
    return status;
  },

  async updateContactWechat({ id, wechatId }, user) {
    wechatId = readWechatId(wechatId);
    if (!wechatId) throw new InputError('请填写你的微信号');
    const { stats } = await records.where({
      _id: readId(id), recordType: 'contact', owner: user, status: db.command.in(['pending', 'accepted']),
    }).update({ data: { wechatId } });
    if (!stats.updated) throw new InputError('这条申请无法更新微信号');
  },

  async pendingContactCount(payload, user) {
    const { total } = await records.where(pendingContacts(user)).count();
    return total;
  },

  async profile(payload, user) {
    const [publications, favorites, outgoing, verification, account] = await Promise.all([
      scan({ recordType: 'post', owner: user }),
      scan({ recordType: 'favorite', owner: user }),
      scan({ recordType: 'contact', owner: user }),
      find(key('verification', user), 'verification'),
      find(key('accountProfile', user), 'accountProfile'),
    ]);
    const favoritePosts = await findPosts(favorites.map((item) => item.postId));
    return {
      author: accountAuthor(account),
      publications: publications.filter((post) => post.authorType !== 'company').sort(newestFirst).map((post) => postView(post, user)),
      favorites: favorites.sort(newestFirst).map((item) => favoritePosts.get(item.postId))
        .filter((post) => post && !post.withdrawnAt)
        .map((post) => postView(post, user)),
      requestCount: outgoing.length,
      verification: verificationView(verification),
      isAdmin: await isAdmin(user),
    };
  },

  async saveAccountProfile({ nickname, avatar }, user) {
    nickname = requiredText(nickname, 32, '昵称');
    const fields = { nickname };
    if (avatar !== undefined) fields.avatar = readAvatar(avatar);
    const _id = key('accountProfile', user);
    const existing = await insertOnce({ _id, recordType: 'accountProfile', owner: user, ...fields });
    if (existing.nickname !== nickname || (fields.avatar && existing.avatar?.id !== fields.avatar.id)) {
      const { stats } = await records.where({ _id, recordType: 'accountProfile', owner: user }).update({ data: fields });
      if (!stats.updated) throw new InputError('资料暂时无法保存，请重试');
    }
    return accountAuthor({ ...existing, ...fields });
  },

  async messages(payload, user) {
    const [incoming, outgoing, publications, verification] = await Promise.all([
      scan({ recordType: 'contact', recipient: user }),
      scan({ recordType: 'contact', owner: user }),
      scan({ recordType: 'post', owner: user }),
      find(key('verification', user), 'verification'),
    ]);
    const posts = await findPosts([...incoming, ...outgoing].map((item) => item.postId));
    const people = await identities([...posts.values()].map((post) => post.owner).concat(incoming.map((item) => item.owner)));
    const mapContact = (item) => ({ ...contactView(item, posts.get(item.postId), user), post: withIdentity(posts.get(item.postId), user, people) });
    const notices = publications.map((post) => ({
      id: post._id, title: '发布成功', description: post.title, createdAt: post.createdAt,
    }));
    if (verification) {
      const title = { approved: '校友认证已通过', rejected: '校友认证未通过' }[verification.status] || '认证申请已提交';
      notices.push({
        id: verification._id, title, description: verification.reviewNote || (verification.status === 'pending' ? '等待管理员审核。' : ''),
        createdAt: verification.reviewedAt || verification.createdAt,
      });
    }
    return {
      incoming: incoming.filter((item) => posts.has(item.postId)).sort(newestFirst).map((item) => ({
        ...mapContact(item),
        name: (people.get(item.owner)?.author || anonymousAuthor).name,
        initial: (people.get(item.owner)?.author || anonymousAuthor).initial,
        avatar: people.get(item.owner)?.author?.avatar,
        subject: '想联系你：' + posts.get(item.postId).title,
      })),
      outgoing: outgoing.filter((item) => posts.has(item.postId)).sort(newestFirst).map(mapContact),
      notices: notices.sort(newestFirst),
    };
  },

  async verification(payload, user) {
    return verificationView(await find(key('verification', user), 'verification'));
  },

  async verify({ name, college, major, year, degree }, user) {
    name = requiredText(name, 20, '姓名');
    college = requiredText(college, 40, '学院');
    major = requiredText(major, 40, '专业');
    if (typeof year !== 'string' || !/^\d{4}$/.test(year) || Number(year) < 1950 ||
        Number(year) > new Date().getFullYear() + 8) throw new InputError('请输入有效的毕业年份');
    if (!degrees.includes(degree)) throw new InputError('请选择学历');
    const record = {
      _id: key('verification', user), recordType: 'verification', owner: user,
      name, college, major, year, degree, status: 'pending', createdAt: Date.now(),
    };
    const existing = await find(record._id, 'verification');
    if (existing?.status === 'rejected') {
      const { _id, recordType, owner, ...fields } = record;
      const { stats } = await records.where({ _id, recordType, owner, status: 'rejected' })
        .update({ data: { ...fields, reviewedAt: null, reviewNote: '' } });
      if (stats.updated) return verificationView(record);
    }
    return verificationView(await insertOnce(record));
  },

  async reportPost({ id, reason }, user) {
    const post = await find(readId(id), 'post');
    if (!post || post.owner === user || post.withdrawnAt) throw new InputError('这条信息暂无法举报');
    await insertOnce({
      _id: key('report', user, id), recordType: 'report', owner: user,
      postId: id, title: post.title, reason: requiredText(reason, 120, '举报说明'), status: 'pending', createdAt: Date.now(),
    });
  },

  async myReports({ cursor = '' }, user) {
    const scope = key('myReports', user);
    const page = paging.finish(await paging.read({ recordType: 'report', owner: user }, cursor, scope), scope);
    const posts = await findPosts(page.items.filter((item) => !item.title).map((item) => item.postId));
    return { ...page, items: page.items.map(({ _id, postId, title, reason, status, createdAt, reviewedAt }) => ({
      id: _id, title: title || posts.get(postId)?.title || '原信息已不可用', reason, status, createdAt, reviewedAt,
    })) };
  },

  async previewAdminGrant({ code }, user) {
    requireAdminOwner(user);
    const account = await adminCandidate(code);
    return { name: account.nickname, alreadyAdmin: await isAdmin(account.owner) };
  },

  async grantAdmin({ code }, user) {
    requireAdminOwner(user);
    const account = await adminCandidate(code);
    const _id = key('adminGrant', account.owner);
    const recorded = await insertOnce({
      _id, recordType: 'adminGrant', owner: account.owner, grantedBy: user, active: true, createdAt: Date.now(),
    });
    if (!recorded.active) await records.where({ _id, recordType: 'adminGrant', active: false }).update({
      data: { active: true, grantedBy: user, grantedAt: Date.now() },
    });
  },

  async revokeAdmin({ id }, user) {
    requireAdminOwner(user);
    const grant = await find(readId(id), 'adminGrant');
    if (!grant || isConfiguredAdmin(grant.owner)) throw new InputError('这个管理员由云端配置管理');
    await records.where({ _id: grant._id, recordType: 'adminGrant', active: true }).update({
      data: { active: false, revokedAt: Date.now(), revokedBy: user },
    });
  },

  async moderation(payload, user) {
    await requireAdmin(user);
    const [verifications, reports, companyApplications, pendingPosts, inquiries, promotionHistory, admins] = await Promise.all([
      scan({ recordType: 'verification', status: 'pending' }),
      scan({ recordType: 'report', status: db.command.in(['pending', 'withdrawing']) }),
      scan({ recordType: 'company', status: 'pending' }),
      scan({ recordType: 'post', reviewStatus: 'pending' }),
      scan({ recordType: 'promotionInquiry', status: 'pending' }),
      records.where({ recordType: 'promotionInquiry', status: 'handled' }).orderBy('createdAt', 'desc').limit(20).get(),
      isAdminOwner(user) ? managedAdminList() : [],
    ]);
    const [posts, inquiryCompanies] = await Promise.all([
      findPosts(reports.map((report) => report.postId)),
      Promise.all([...new Set([...inquiries, ...promotionHistory.data].map((inquiry) => inquiry.companyId))].map((id) => find(id, 'company'))),
    ]);
    const companyNames = new Map(inquiryCompanies.filter(Boolean).map((company) => [company._id, company.name]));
    const inquiryView = ({ _id, companyId, placement, note, followUpNote }) => ({
      id: _id, companyName: companyNames.get(companyId), placement, note, followUpNote,
    });
    return {
      canManageAdmins: isAdminOwner(user),
      managedAdmins: admins,
      promotionInquiries: inquiries.sort(newestFirst).map(inquiryView),
      promotionHistory: promotionHistory.data.map(inquiryView),
      companyApplications: companyApplications.sort(newestFirst).map(companyStatus),
      pendingPosts: pendingPosts.filter((post) => !post.withdrawnAt).sort(newestFirst).map(({ images, ...post }) => postView(post, user)),
      verifications: verifications.sort(newestFirst).map((entry) => ({ id: entry._id, ...verificationView(entry) })),
      reports: reports.sort(newestFirst).map(({ _id, postId, reason, status }) => ({
        id: _id, postId, reason, status, title: posts.get(postId)?.title || '信息不可用',
      })),
    };
  },

  async moderationStats(payload, user) {
    await requireAdmin(user);
    const filters = {
      accounts: { recordType: 'accountProfile' },
      companies: publicCompanyFilter(),
      posts: { recordType: 'post', expiresAt: db.command.gt(Date.now()) },
      conversations: { recordType: 'directThread', createdAt: db.command.gt(0) },
      recommendations: { recordType: 'matchLog' },
      recommendationClicks: { recordType: 'matchLog', clicked: true },
      recommendationContacts: { recordType: 'matchLog', contacted: true },
    };
    const totals = await Promise.all(Object.values(filters).map((filter) => records.where(filter).count()));
    return Object.fromEntries(Object.keys(filters).map((name, index) => [name, totals[index].total]));
  },

  async reviewVerification({ id, status, reviewNote = '' }, user) {
    await requireAdmin(user);
    if (!['approved', 'rejected'].includes(status)) throw new InputError('审核状态无效');
    const note = status === 'rejected' ? requiredText(reviewNote, 120, '拒绝原因') : '';
    const { stats } = await records.where({ _id: readId(id), recordType: 'verification', status: 'pending' })
      .update({ data: { status, reviewNote: note, reviewedAt: Date.now() } });
    if (!stats.updated) throw new InputError('申请已处理或不存在');
  },

  async resolveReport({ id, status }, user) {
    await requireAdmin(user);
    if (!['dismissed', 'withdrawn'].includes(status)) throw new InputError('处理状态无效');
    const criteria = { _id: readId(id), recordType: 'report' };
    if (status === 'dismissed') {
      const { stats } = await records.where({ ...criteria, status: 'pending' })
        .update({ data: { status, reviewedAt: Date.now() } });
      if (!stats.updated) throw new InputError('举报已处理或不存在');
      return;
    }

    await records.where({ ...criteria, status: 'pending' }).update({ data: { status: 'withdrawing' } });
    const report = await find(id, 'report');
    if (report?.status === 'withdrawn') return;
    if (report?.status !== 'withdrawing') throw new InputError('举报已处理或不存在');
    if (await find(report.postId, 'post')) await withdraw({ _id: report.postId, recordType: 'post' });
    await records.where({ ...criteria, status: 'withdrawing' })
      .update({ data: { status, reviewedAt: Date.now() } });
  },
};

async function dispatch(event, openId) {
  if (!Object.prototype.hasOwnProperty.call(actions, event.action)) return { ok: false, message: '不支持的操作' };
  const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
  try {
    const data = await actions[event.action](payload, openId);
    return { ok: true, data: await media.present(data, event.action) };
  } catch (error) {
    if (error instanceof InputError) return { ok: false, message: error.message };
    console.error('alumni action failed', event.action, error.errCode || error.code || error.name);
    return { ok: false, message: '暂时无法访问云端，请稍后重试' };
  }
}

async function seedExperiencePreview() {
  const now = Date.now();
  const { stats } = await records.where({ _id: experienceRecordId, recordType: experienceRecordType }).update({
    data: { data: experienceFixtures, updatedAt: now },
  });
  if (!stats.updated) await insertOnce({
    _id: experienceRecordId, recordType: experienceRecordType, data: experienceFixtures, createdAt: now, updatedAt: now,
  });
  const stored = await find(experienceRecordId, experienceRecordType);
  if (!stored?.data) throw new Error('Experience fixture was not stored');
  return { revision: stored.data.revision, companies: stored.data.companies.length,
    posts: new Set([...stored.data.posts, ...stored.data.companyPosts].map((post) => post.id)).size };
}

exports.main = async (event = {}) => {
  if (event.httpMethod) return handleHttp(event, dispatch);
  if (event.Type === 'Timer' && event.TriggerName === 'imageCleanup') return media.sweep();
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) return { ok: false, message: '请从微信小程序打开' };
  return dispatch(event, OPENID);
};
