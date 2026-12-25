const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const id = (n) => n.toString(16).padStart(32, '0');
const key = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
const plain = (value) => JSON.parse(JSON.stringify(value));

function backend(rows, { env = {}, fetch, imageStore } = {}) {
  let user = 'viewer';
  const op = (name) => (value) => ({ op: name, value });
  const command = Object.fromEntries(['gt', 'lt', 'in', 'and', 'or', 'exists'].map((name) => [name, op(name)]));
  function matches(row, filter) {
    if (filter.op === 'and') return filter.value.every((part) => matches(row, part));
    if (filter.op === 'or') return filter.value.some((part) => matches(row, part));
    return Object.entries(filter).every(([field, condition]) => {
      const actual = field.split('.').reduce((value, name) => value?.[name], row);
      if (condition instanceof RegExp) return condition.test(actual || '');
      if (condition?.op === 'gt') return actual > condition.value;
      if (condition?.op === 'lt') return actual < condition.value;
      if (condition?.op === 'exists') return (actual !== undefined) === condition.value;
      if (condition?.op === 'in') return condition.value.includes(actual);
      return actual === condition;
    });
  }
  const queries = [];
  class Query {
    constructor(filter) { this.filter = filter; this.sorts = []; this.size = Infinity; }
    orderBy(field, direction) { this.sorts.push([field, direction]); return this; }
    limit(size) { this.size = size; return this; }
    field(projection) { this.projection = projection; return this; }
    selected() { return rows.filter((row) => matches(row, this.filter)); }
    async get() {
      queries.push(this);
      const data = this.selected().sort((a, b) => {
        for (const [field, direction] of this.sorts) {
          if (a[field] !== b[field]) return (a[field] < b[field] ? -1 : 1) * (direction === 'desc' ? -1 : 1);
        }
        return 0;
      }).slice(0, this.size).map((row) => {
        if (!this.projection) return { ...row };
        const inclusion = Object.values(this.projection).some(Boolean);
        return Object.fromEntries(Object.entries(row).filter(([field]) => inclusion ? this.projection[field] : this.projection[field] !== false));
      });
      return { data };
    }
    async count() { return { total: this.selected().length }; }
    async update({ data }) { const selected = this.selected(); selected.forEach((row) => Object.assign(row, data)); return { stats: { updated: selected.length } }; }
    async remove() { const selected = this.selected(); selected.forEach((row) => rows.splice(rows.indexOf(row), 1)); return { stats: { removed: selected.length } }; }
  }
  const records = {
    where: (filter) => new Query(filter),
    async add({ data }) { if (rows.some((row) => row._id === data._id)) throw Error('duplicate'); rows.push(data); return { _id: data._id }; },
  };
  const db = { command, RegExp: ({ regexp, options }) => new RegExp(regexp, options), collection: () => records };
  db.runTransaction = async operation => {
    const copy = plain(rows);
    const result = await operation({ collection: () => ({ doc: _id => ({
      get: async () => ({ data: copy.find(r => r._id === _id) }),
      set: async ({ data }) => { assert.ok(!copy.some(r => r._id === _id)); copy.push({ _id, ...data }); },
      remove: async () => { const i = copy.findIndex(r => r._id === _id); assert.ok(i >= 0); copy.splice(i, 1); },
      update: async ({ data }) => Object.assign(copy.find(r => r._id === _id), data),
    }) }) });
    rows.splice(0, rows.length, ...copy);
    return result;
  };
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: user }) };
  const sandbox = { exports: {}, Buffer, console, fetch, process: { env: { ALUMNI_ADMIN_OPENIDS: 'admin', ...env } }, require: (name) => name === 'wx-server-sdk' ? cloud :
    name === './image-storage' && imageStore ? options => require('../cloudfunctions/alumni/image-storage')({...options,store:imageStore}) : name.startsWith('./') ? require(path.join(root, 'cloudfunctions/alumni', name)) : require(name) };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'cloudfunctions/alumni/index.js'), 'utf8'), sandbox);
  return { queries, timer:()=>sandbox.exports.main({Type:'Timer',TriggerName:'imageCleanup'}), async call(action, payload = {}, actor = 'viewer') { user = actor; return plain(await sandbox.exports.main({ action, payload })); } };
}

function post(n, overrides = {}) {
  return { _id: id(n), recordType: 'post', owner: 'publisher', createdAt: 1000 + Math.floor(n / 3), expiresAt: Date.now() + 86400000,
    kind: n % 2 ? 'request' : 'opportunity', category: '求职招聘', industry: '互联网', district: '浦东',
    title: '岗位 ' + n, summary: '需要 Java 工程师 ' + n, description: '完整介绍', facts: [{ label: '测试', value: '事实' }],
    author: { name: '旧昵称', initial: '旧' }, ...overrides };
}
const avatar = { id: id(999), extension: 'png', data: 'image-data' };
function account(owner, nickname) { return { _id: key('accountProfile', owner), recordType: 'accountProfile', owner, nickname, avatar }; }

test('feed pagination has stable ties, excludes expired posts, never leaks owner or full details', async () => {
  const rows = Array.from({ length: 55 }, (_, index) => post(index + 1));
  rows.push(post(100, { expiresAt: 0 }), account('publisher', '王同学'));
  const api = backend(rows);
  const all = [];
  let cursor = '';
  do {
    const result = await api.call('feedPage', { cursor });
    assert.equal(result.ok, true);
    const page = result.data;
    assert.ok(page.items.length <= 20);
    all.push(...page.items);
    cursor = page.cursor;
    assert.equal(Boolean(cursor), page.hasMore);
  } while (cursor);
  assert.equal(all.length, 55);
  assert.equal(new Set(all.map((item) => item.id)).size, 55);
  assert.deepEqual(all.map((item) => item.id), rows.filter((row) => row.recordType === 'post' && row.expiresAt > Date.now()).sort((a,b) => b.createdAt - a.createdAt || b._id.localeCompare(a._id)).map((row) => row._id));
  assert.equal(all[0].author.name, '王同学');
  for (const item of all) for (const field of ['owner', 'description', 'facts', 'highlights']) assert.equal(item[field], undefined);
  assert.ok(api.queries.filter((query) => query.sorts.length === 2).every((query) => query.size === 21));
});

test('filters apply before pagination, regex is literal, cursor is bound to filters', async () => {
  const rows = Array.from({ length: 70 }, (_, i) => post(i + 1));
  rows.push(post(200, { title: 'C++ [招聘]', summary: '专业岗位' }));
  const api = backend(rows);
  const first = await api.call('feedPage', { kind: 'request', query: 'Java' });
  assert.equal(first.ok, true);
  assert.equal(first.data.items.length, 20);
  assert.ok(first.data.items.every((post) => post.kind === 'request'));
  const second = await api.call('feedPage', { kind: 'request', query: 'Java', cursor: first.data.cursor });
  assert.equal(second.data.items.length, 15);
  assert.equal((await api.call('feedPage', { query: '[招聘]' })).data.items.length, 1);
  assert.equal((await api.call('feedPage', { query: 'no-such-term' })).data.items.length, 0);
  assert.equal((await api.call('feedPage', { kind: 'opportunity', cursor: first.data.cursor })).ok, false);
});

test('current profile propagates to old posts and applications without revealing private verification or pending WeChat IDs', async () => {
  const contact = { _id: key('contact', 'viewer', id(1)), recordType: 'contact', owner: 'viewer', recipient: 'publisher', postId: id(1), status: 'pending', wechatId: 'private-viewer', recipientWechatId: 'private-publisher', createdAt: 1000, message: '申请内推' };
  const rows = [post(1), contact, account('publisher', '新昵称'), account('viewer', '申请同学'),
    { _id: key('verification', 'publisher'), recordType: 'verification', owner: 'publisher', status: 'approved', name: '私密实名', college: '私密学院' }];
  const api = backend(rows);
  const detail = (await api.call('detail', { id: id(1) })).data;
  assert.equal(detail.post.author.name, '新昵称');
  assert.equal(detail.post.author.avatar.data, avatar.data);
  assert.equal(detail.post.authorVerified, true);
  assert.ok(!JSON.stringify(detail.post).includes('私密'));
  const incoming = (await api.call('messagesPage', { tab: 'incoming' }, 'publisher')).data;
  assert.equal(incoming.pendingCount, 1);
  assert.equal(incoming.items[0].name, '申请同学');
  assert.equal(incoming.items[0].avatar.data, avatar.data);
  assert.equal(incoming.items[0].wechatId, '');
  assert.ok(!JSON.stringify(incoming).includes('private-viewer'));
  assert.equal((await api.call('messagesPage', { tab: 'incoming' }, 'stranger')).data.items.length, 0);
  contact.status = 'accepted';
  assert.equal((await api.call('messagesPage', { tab: 'incoming' }, 'publisher')).data.items[0].wechatId, 'private-viewer');
  assert.equal((await api.call('messagesPage', { tab: 'outgoing' }, 'viewer')).data.items[0].wechatId, 'private-publisher');
  rows.find((row) => row.recordType === 'accountProfile' && row.owner === 'publisher').nickname = '再次改名';
  assert.equal((await api.call('detail', { id: id(1) })).data.post.author.name, '再次改名');
  assert.equal((await api.call('feed')).data[0].author.name, '再次改名');
});

test('profile, favorites and messages paginate independently and notices retain verification across page boundary', async () => {
  const rows = Array.from({ length: 45 }, (_, i) => post(i + 1, { owner: 'viewer' }));
  rows.push(...Array.from({ length: 45 }, (_, i) => ({ _id: id(100 + i), recordType: 'favorite', owner: 'viewer', postId: id(i + 1), createdAt: 2000 + i })));
  rows.push({ _id: key('verification', 'viewer'), recordType: 'verification', owner: 'viewer', status: 'approved', createdAt: 1, reviewedAt: 1009 });
  const api = backend(rows);
  const profile = (await api.call('profilePage')).data;
  assert.equal(profile.publications.items.length, 20);
  assert.equal(profile.favorites.items.length, 20);
  assert.equal((await api.call('profileList', { kind: 'publications', cursor: profile.publications.cursor })).data.items.length, 20);
  assert.equal((await api.call('profileList', { kind: 'favorites', cursor: profile.favorites.cursor })).data.items.length, 20);
  assert.equal((await api.call('profileList', { kind: 'favorites', cursor: profile.publications.cursor })).ok, false);
  const all = [];
  let cursor = '';
  do {
    const result = await api.call('messagesPage', { tab: 'notices', cursor });
    assert.equal(result.ok, true);
    all.push(...result.data.items); cursor = result.data.cursor;
  } while (cursor);
  assert.equal(all.length, 46);
  assert.equal(new Set(all.map((row) => row.id)).size, 46);
  assert.equal(all.filter((row) => row.title === '校友认证已通过').length, 1);
});

async function frontend(entry, globals = {}) {
  const context = vm.createContext({ console, setTimeout, clearTimeout, ...globals });
  const modules = new Map();
  function create(filename) {
    if (modules.has(filename)) return modules.get(filename);
    const module = new vm.SourceTextModule(fs.readFileSync(filename, 'utf8'), { context, identifier: filename });
    modules.set(filename, module); return module;
  }
  const module = create(path.join(root, entry));
  await module.link((specifier, parent) => create(path.resolve(path.dirname(parent.identifier), specifier + '.js')));
  await module.evaluate();
  return { exports: module.namespace, context };
}

test('cache coalesces calls, refreshes on force/expiry, never caches errors or stale in-flight results after mutations', async () => {
  const { exports: cache } = await frontend('services/alumni/request-cache.js');
  let count = 0;
  const fetch = () => ++count;
  assert.deepEqual(await Promise.all([cache.readCached('a', fetch), cache.readCached('a', fetch)]), [1, 1]);
  assert.equal(await cache.readCached('a', fetch), 1);
  assert.equal(await cache.readCached('a', fetch, { force: true }), 2);
  await cache.readCached('expired', fetch, { ttl: -1 });
  assert.equal(await cache.readCached('expired', fetch), 4);
  await assert.rejects(cache.readCached('error', () => { throw Error('network'); }));
  assert.equal(await cache.readCached('error', fetch), 5);
  let resolve;
  const old = cache.readCached('pending', () => new Promise((done) => { resolve = done; }));
  await Promise.resolve();
  cache.invalidateCache(); resolve('old'); await old;
  assert.equal(await cache.readCached('pending', fetch), 6);
});

function wxStorage() {
  const values = new Map();
  return { values, getStorageSync: (key) => values.get(key), setStorageSync: (key, value) => values.set(key, plain(value)), removeStorageSync: (key) => values.delete(key) };
}

test('drafts isolate post/type keys, expire and remove cleanly', async () => {
  const wx = wxStorage();
  const { exports: drafts } = await frontend('services/alumni/drafts.js', { wx });
  drafts.writeDraft('new:request', { title: '找工作', description: 'Java', submissionId: 'same-request-id' });
  assert.equal(drafts.readDraft('new:request').title, '找工作');
  assert.equal(drafts.readDraft('new:opportunity'), null);
  assert.equal(drafts.readDraft('edit:post'), null);
  drafts.removeDraft('new:request');
  assert.equal(drafts.readDraft('new:request'), null);
  drafts.writeDraft('old', { title: '', description: '', submissionId: '' });
  wx.values.get('wulihulian:draft:v1:old').savedAt = 1;
  assert.equal(drafts.readDraft('old'), null);
});

test('form restores all draft fields, keeps submission identity and clears draft only after successful publish', async () => {
  const wx = { ...wxStorage(), showModal: async () => ({ confirm: true }), setNavigationBarTitle() {}, enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {}, showToast() {}, redirectTo() {}, switchTab() {} };
  let definition;
  const loaded = await frontend('pages/post-form/index.js', { wx, Page: (page) => { definition = page; } });
  const page = { ...definition, data: plain(definition.data), setData(values) { Object.assign(this.data, values); } };
  const draft = { version: 1, savedAt: Date.now(), title: '测试创业项目', description: '寻找技术合伙人', submissionId: 'retained-submission', categoryIndex: 1, industryIndex: 2, districtIndex: 3, validityIndex: 1, highlightDrafts: { '创业合作': { stage: '已验证', role: '技术合伙人' } } };
  wx.setStorageSync('wulihulian:draft:v1:cloud:new:opportunity', draft);
  await page.onLoad({ kind: 'opportunity' });
  assert.equal(page.data.title, draft.title);
  assert.equal(page.data.highlightValues.stage, '已验证');
  assert.equal(page.submissionId, 'retained-submission');
  assert.equal(page.data.validityIndex, 1);
  page.onTitleInput({ detail: { value: '修改后的标题' } });
  page.onHide(); clearTimeout(page.draftTimer);
  assert.equal(wx.getStorageSync('wulihulian:draft:v1:cloud:new:opportunity').title, '修改后的标题');
  wx.login = async () => ({ code: 'test-login' });
  wx.request = ({ success }) => success({ statusCode: 200, data: { ok: false, message: 'network failed' } });
  await page.submit({ detail: { value: { title: '修改后的标题', description: draft.description, stage: '已验证', role: '技术合伙人' } } });
  assert.ok(wx.getStorageSync('wulihulian:draft:v1:cloud:new:opportunity'));
  wx.request = ({ success }) => success({ statusCode: 200, data: { ok: true, data: { id: id(1) } } });
  await page.submit({ detail: { value: { title: '修改后的标题', description: draft.description } } });
  assert.equal(wx.getStorageSync('wulihulian:draft:v1:cloud:new:opportunity'), undefined);
  page.onHide();
  assert.equal(wx.getStorageSync('wulihulian:draft:v1:cloud:new:opportunity'), undefined);
});

test('post share opens exact detail and unavailable content falls back to home', async () => {
  let definition;
  await frontend('pages/detail/index.js', { wx: {}, Page: (page) => { definition = page; } });
  const page = { ...definition, data: { post: { id: id(10), title: '招聘工程师' } } };
  assert.equal(page.onShareAppMessage().path, '/pages/detail/index?id=' + id(10));
  page.data.post.withdrawn = true;
  assert.equal(page.onShareAppMessage().path, '/pages/index/index');
});

test('messages paginate all incoming requests, report total pending and retain each avatar', async () => {
  const rows = [account('viewer', '发布者'), account('applicant', '申请者')];
  for (let n = 1; n <= 43; n++) {
    rows.push(post(n, { owner: 'viewer' }), { _id: id(1000 + n), recordType: 'contact', owner: 'applicant', recipient: 'viewer', postId: id(n), status: 'pending', createdAt: 5000 + n, message: '介绍' });
  }
  const api = backend(rows);
  let cursor = ''; const incoming = [];
  do {
    const result = await api.call('messagesPage', { tab: 'incoming', cursor });
    assert.equal(result.ok, true);
    assert.equal(result.data.pendingCount, 43);
    incoming.push(...result.data.items); cursor = result.data.cursor;
  } while (cursor);
  assert.equal(incoming.length, 43);
  const outgoing = (await api.call('messagesPage', { tab: 'outgoing' }, 'applicant')).data.items;
  assert.equal(outgoing.length, 20);
  assert.ok(outgoing.every((row) => row.avatar.data === avatar.data && row.post.author.name === '发布者'));
});

test('home reuses loaded pages on return, applies filters remotely and refreshes after writes', async () => {
  const calls = [];
  const wx = { ...wxStorage(), login: async () => ({ code: 'login' }), request({ data, success }) {
    calls.push(data);
    success({ statusCode: 200, data: { ok: true, data: data.action === 'feedPage' ? {
      items: [{ id: data.payload.cursor ? id(2) : id(1), title: data.payload.query || '岗位' }], cursor: data.payload.cursor ? '' : 'next-page', hasMore: !data.payload.cursor, pendingCount: 0,
    } : false } });
  }, stopPullDownRefresh() {} };
  let definition;
  const { context } = await frontend('pages/index/index.js', { wx, setInterval: () => 0, clearInterval: () => {}, Page: (page) => { definition = page; } });
  const page = { ...definition, data: plain(definition.data), setData(values) { Object.assign(this.data, values); } };
  await page.syncFeed(); await page.loadMore();
  assert.equal(page.data.posts.length, 2);
  page.onShow(); await new Promise(setImmediate);
  assert.equal(calls.filter((item) => item.action === 'feedPage').length, 2);
  assert.equal(page.data.posts.length, 2);
  page.onSearchInput({ detail: { value: 'Java' } });
  page.confirmSearch(); await new Promise(setImmediate);
  assert.equal(calls.at(-1).payload.query, 'Java');
  assert.equal(calls.at(-1).payload.cursor, '');
  assert.equal(page.data.posts.length, 1);
  await page.onPullDownRefresh();
  assert.equal(calls.filter((item) => item.action === 'feedPage').length, 4);
});

test('all page scripts parse in the mini program module environment', () => {
  for (const folder of fs.readdirSync(path.join(root, 'pages'))) {
    const filename = path.join(root, 'pages', folder, 'index.js');
    if (fs.existsSync(filename)) new vm.SourceTextModule(fs.readFileSync(filename, 'utf8'));
  }
});

test('company directory and detail expose only currently certified public records', async () => {
  const approved = {
    _id: id(1), recordType: 'company', createdAt: 1000, status: 'approved',
    certificationExpiresAt: Date.now() + 86400000,
    name: '物流 [上海]', industry: '物流', district: '浦东', jobCount: 2,
    owner: 'private-owner', license: 'private-license',
    offers: [{ title: '仓配', description: '公开说明', internalNote: 'private-note' }],
  };
  const api = backend([
    approved,
    { ...approved, _id: id(2), certificationExpiresAt: 0 },
    { ...approved, _id: id(3), status: 'pending' },
    { ...approved, _id: id(4), jobCount: 0 },
  ]);
  const list = await api.call('companies', { query: '[上海]', industry: '物流', district: '浦东', hiring: true });
  assert.deepEqual(list.data.items.map((company) => company.id), [id(1)]);
  assert.equal(list.data.total, 1);
  assert.equal((await api.call('companies')).data.total, 2);
  assert.equal((await api.call('company', { id: id(2) })).data, null);
  assert.equal((await api.call('company', { id: id(3) })).data, null);
  const detail = (await api.call('company', { id: id(1) })).data;
  assert.equal(detail.offers[0].title, '仓配');
  assert.ok(!JSON.stringify([list, detail]).includes('private-'));
});

test('company certification and identity publication require the correct actor and manual review', async () => {
  const photo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/o1sAAAAASUVORK5CYII=';
  const api = backend([]);
  const form = {
    name: '试验企业', licenseNumber: '913100000000000001', alumniRelation: '校友创办',
    industry: '科技', district: '浦东', tagline: '企业软件', licenseImage: photo, alumniProof: photo,
  };
  const companyPost = {
    authorType: 'company', type: '业务推广', days: 30, submissionId: 'company-entry-1',
    industry: '互联网', district: '浦东', title: '企业软件', description: '提供企业软件服务', images: [photo],
  };
  assert.equal((await api.call('publishAs', companyPost, 'owner')).ok, false);
  const application = await api.call('applyCompany', form, 'owner');
  assert.equal(application.ok, true);
  assert.equal(application.data.status, 'pending');
  assert.equal(application.data.licenseImage, undefined);
  const id = application.data.id;
  assert.equal((await api.call('readCompanyEvidence', { id }, 'other')).ok, false);
  assert.equal((await api.call('readCompanyEvidence', { id }, 'admin')).data.licenseImage.data, photo);
  assert.equal((await api.call('reviewCompany', { id, status: 'approved' }, 'owner')).ok, false);
  assert.equal((await api.call('reviewCompany', { id, status: 'supplement', note: '请补充清晰执照' }, 'admin')).ok, true);
  assert.equal((await api.call('myCompany', {}, 'owner')).data.status, 'supplement');
  assert.equal((await api.call('applyCompany', form, 'owner')).data.status, 'pending');
  assert.equal((await api.call('reviewCompany', { id, status: 'approved', days: 365 }, 'admin')).ok, true);
  assert.equal((await api.call('company', { id }, 'other')).data.licenseNumber, undefined);
  assert.equal((await api.call('publishAs', companyPost, 'other')).ok, false);
  const queued = (await api.call('publishAs', companyPost, 'owner')).data;
  assert.equal(queued.reviewStatus, 'pending');
  assert.equal((await api.call('publishAs', companyPost, 'owner')).data.id, queued.id);
  assert.equal((await api.call('detail', { id: queued.id }, 'other')).data.post, null);
  assert.deepEqual((await api.call('feedPage', {}, 'other')).data.items, []);
  assert.equal((await api.call('reviewIdentityPost', { id: queued.id, status: 'approved' }, 'admin')).ok, true);
  const feed = (await api.call('feedPage', {}, 'other')).data.items;
  assert.equal(feed[0].author.name, '试验企业');
  assert.equal(feed[0].images, undefined);
  assert.equal((await api.call('detail', { id: queued.id }, 'other')).data.post.images[0].data, photo);
  for (const type of ['求职', '招聘内推']) {
    assert.equal((await api.call('publishAs', { ...companyPost, authorType: 'personal', type, images: [] }, 'owner')).data.label, type);
  }
  assert.equal((await api.call('profileList', { kind: 'publications' }, 'owner')).data.items.length, 2);
  assert.deepEqual((await api.call('companyPublications', {}, 'owner')).data.items.map((post) => post.id), [queued.id]);
});

test('experience fixtures are persisted once by an admin and excluded from the regular feed', async () => {
  const rows = [post(1)];
  const api = backend(rows, { env: { ALUMNI_ENABLE_EXAMPLES: 'true' } });
  assert.equal((await api.call('experiencePreview', { channel: 'trial' })).data, null);
  assert.equal((await api.call('seedExperiencePreview')).ok, false);
  const result = await api.call('seedExperiencePreview', {}, 'admin');
  assert.deepEqual(result.data, { revision: 'prototype-v2', companies: 4, posts: 4 });
  assert.equal((await api.call('seedExperiencePreview', {}, 'admin')).ok, true);
  assert.equal(rows.filter((record) => record.recordType === 'experiencePreview').length, 1);
  const preview = (await api.call('experiencePreview', { channel: 'trial' })).data;
  assert.equal(preview.banner.companyId, preview.companies[0].id);
  assert.equal(preview.companyDashboard.views, 426);
  const normal = backend(rows);
  for (const channel of ['trial', 'develop', 'release']) {
    assert.equal((await normal.call('experiencePreview', { channel })).data, null);
    const { exports: client } = await frontend('services/alumni/data.js', {
      wx: { ...wxStorage(), getAccountInfoSync: () => ({ miniProgram: { envVersion: channel } }) },
    });
    assert.equal(await client.loadExperiencePreview(), null);
  }
  assert.equal((await normal.call('seedExperiencePreview', {}, 'admin')).ok, false);
  assert.equal((await api.call('experiencePreview', { channel: 'release' })).data, null);
  assert.deepEqual((await api.call('feedPage')).data.items.map((entry) => entry.id), [id(1)]);
  const publicDirectory = (await api.call('companies')).data;
  assert.deepEqual(publicDirectory.items, []);
  assert.equal(publicDirectory.total, 0);
});

test('direct messages preserve the business and job context and track unread for each participant', async () => {
  const employer = 'company-owner';
  const applicant = 'alumnus';
  const company = {
    _id: id(800), recordType: 'company', owner: employer, status: 'approved',
    certificationExpiresAt: Date.now() + 86400000, createdAt: 1000, name: '沪联物流',
    offers: [{ title: '跨境仓配', description: '华东区' }], needs: [{ title: '报关合作', description: '上海' }],
  };
  const job = post(801, { owner: employer, companyId: company._id, authorType: 'company', kind: 'opportunity',
    title: '跨境物流经理', reviewStatus: 'approved' });
  const hidden = post(802, { owner: employer, reviewStatus: 'pending' });
  const api = backend([company, job, hidden, account(applicant, '林同学')]);
  const companyTarget = { targetType: 'company', targetId: company._id };
  const jobTarget = { targetType: 'post', targetId: job._id };
  const directory = (await api.call('company', { id: company._id }, applicant)).data;
  const business = { ...companyTarget, activityId: directory.needs[0].id };
  assert.equal((await api.call('directContext', business, applicant)).data.thread.context.title, '报关合作');
  assert.equal((await api.call('directContext', jobTarget, applicant)).data.thread.context.label, '岗位');
  assert.equal((await api.call('directContext', jobTarget, applicant)).data.thread.name, '沪联物流');
  assert.equal((await api.call('directInbox', {}, applicant)).data.items.length, 0);
  assert.equal((await api.call('startDirectMessage', { ...business, text: '  ', submissionId: 'request-00' }, applicant)).ok, false);
  assert.equal((await api.call('directContext', { ...companyTarget, activityId: id(999) }, applicant)).ok, false);
  assert.equal((await api.call('directContext', { targetType: 'post', targetId: hidden._id }, applicant)).ok, false);
  assert.equal((await api.call('directContext', companyTarget, employer)).ok, false);

  const request = { ...jobTarget, text: '岗位还在招吗？', submissionId: 'request-01' };
  const first = (await api.call('startDirectMessage', request, applicant)).data;
  assert.equal((await api.call('startDirectMessage', request, applicant)).data.message.id, first.message.id);
  const { threadId } = first;
  const businessMessage = (await api.call('startDirectMessage', { ...business, text: '想了解报关合作', submissionId: 'request-02' }, applicant)).data;
  const general = (await api.call('startDirectMessage', { ...companyTarget, text: '想了解贵企业', submissionId: 'request-03' }, applicant)).data;
  assert.notEqual(businessMessage.threadId, threadId);
  assert.notEqual(general.threadId, businessMessage.threadId);

  const outsider = 'unrelated-account';
  assert.equal((await api.call('directThread', { id: threadId }, outsider)).ok, false);
  assert.equal((await api.call('sendDirectMessage', { id: threadId, text: '越权回复', submissionId: 'request-04' }, outsider)).ok, false);
  assert.equal((await api.call('readDirectMessages', { id: threadId, ids: [first.message.id] }, outsider)).ok, false);
  assert.deepEqual((await api.call('directInbox', {}, outsider)).data.items, []);

  const inbox = (await api.call('directInbox', {}, employer)).data;
  assert.equal(inbox.unreadCount, 3);
  assert.equal(inbox.items.find((thread) => thread.id === threadId).name, '林同学');
  assert.equal(inbox.items.find((thread) => thread.id === threadId).unread, 1);
  assert.equal((await api.call('readDirectMessages', { id: threadId, ids: [first.message.id, businessMessage.message.id] }, employer)).data, 2);
  assert.equal((await api.call('readDirectMessages', { id: threadId, ids: [first.message.id] }, employer)).data, 2);

  const reply = (await api.call('sendDirectMessage', { id: threadId, text: '在招，可以发简历。', submissionId: 'request-05' }, employer)).data;
  assert.equal((await api.call('unreadDirectCount', {}, applicant)).data, 1);
  assert.equal((await api.call('unreadDirectCount', {}, employer)).data, 2);
  assert.equal((await api.call('saveAccountProfile', { nickname: '周同学' }, employer)).ok, true);
  const conversation = (await api.call('directThread', { id: threadId }, applicant)).data;
  assert.equal(conversation.thread.context.title, '跨境物流经理');
  assert.equal(conversation.thread.name, '周同学');
  assert.equal(conversation.thread.companyName, '沪联物流');
  assert.equal(conversation.items.length, 2);
  assert.equal(conversation.items.find((message) => message.id === reply.message.id).unread, true);
  assert.ok(!JSON.stringify(conversation).includes(employer));
  assert.equal((await api.call('readDirectMessages', { id: threadId, ids: [reply.message.id] }, applicant)).data, 0);
  assert.equal((await api.call('directInbox', {}, applicant)).data.items.find((thread) => thread.id === threadId).lastText, '在招，可以发简历。');
});

test('direct thread history paginates and only marks the selected incoming messages read', async () => {
  const rows = [post(1, { kind: 'opportunity' })];
  const api = backend(rows);
  const first = (await api.call('startDirectMessage', {
    targetType: 'post', targetId: id(1), text: '第一条', submissionId: 'intro-01',
  }, 'visitor')).data;
  for (let i = 0; i < 23; i++) {
    const sent = await api.call('sendDirectMessage', { id: first.threadId, text: '消息 ' + i, submissionId: 'message-' + i }, 'visitor');
    assert.equal(sent.ok, true);
  }
  const newest = (await api.call('directThread', { id: first.threadId }, 'publisher')).data;
  const older = (await api.call('directThread', { id: first.threadId, cursor: newest.cursor }, 'publisher')).data;
  assert.equal(newest.items.length, 20);
  assert.equal(older.items.length, 4);
  assert.equal(new Set([...newest.items, ...older.items].map((message) => message.id)).size, 24);
  assert.equal((await api.call('directThread', { id: first.threadId, cursor: newest.cursor }, 'visitor')).ok, false);
  const remaining = await api.call('readDirectMessages', { id: first.threadId, ids: newest.items.map((message) => message.id) }, 'publisher');
  assert.equal(remaining.data, 4);
  assert.equal((await api.call('readDirectMessages', { id: first.threadId, ids: older.items.map((message) => message.id) }, 'publisher')).data, 0);
});

test('direct thread page retries unconfirmed sends and shows a reply while clearing its unread count', async () => {
  const api = backend([post(1, { kind: 'opportunity', title: '前端工程师' })]);
  const sentIds = [];
  let simulateTimeout = true;
  const wx = {
    login: async () => ({ code: 'visitor' }),
    request({ data, success, fail }) {
      api.call(data.action, data.payload, data.code).then((result) => {
        if (data.action === 'startDirectMessage') {
          sentIds.push(data.payload.submissionId);
          if (simulateTimeout) {
            simulateTimeout = false;
            fail({ errMsg: 'request:fail timeout' });
            return;
          }
        }
        success({ statusCode: 200, data: result });
      });
    },
  };
  let definition;
  await frontend('pages/direct-thread/index.js', { wx, Page: (page) => { definition = page; } });
  const page = { ...definition, data: plain(definition.data), setData(values) { Object.assign(this.data, values); } };
  page.onLoad({ targetType: 'post', targetId: id(1) });
  page.visible = true;
  await page.refresh();
  assert.equal(page.data.thread.context.title, '前端工程师');
  assert.equal(page.data.messages.length, 0);

  page.input({ detail: { value: '可以了解一下岗位吗？' } });
  await page.send();
  assert.match(page.data.error, /无法连接云端/);
  assert.equal(page.data.text, '可以了解一下岗位吗？');
  await page.send();
  assert.equal(sentIds[0], sentIds[1]);
  assert.equal(page.data.messages.length, 1);
  assert.equal(page.data.text, '');

  await api.call('sendDirectMessage', { id: page.threadId, text: '可以，想了解哪方面？', submissionId: 'publisher-01' }, 'publisher');
  assert.equal((await api.call('unreadDirectCount', {}, 'visitor')).data, 1);
  await page.refresh({ quiet: true });
  assert.equal(page.data.messages.length, 2);
  assert.equal(page.data.messages[1].text, '可以，想了解哪方面？');
  assert.equal(page.data.messages[1].own, false);
  assert.equal((await api.call('unreadDirectCount', {}, 'visitor')).data, 0);
});

test('cloud profile waits for the current account and never substitutes the prototype personal profile', async () => {
  const requests = new Map();
  const wx = {
    ...wxStorage(),
    login: async () => ({ code: 'login' }),
    request(request) { requests.set(request.data.action, request); },
  };
  let definition;
  await frontend('pages/profile/index.js', { wx, Page: (page) => { definition = page; } });
  const updates = [];
  const page = { ...definition, data: plain(definition.data), setData(values) {
    updates.push(plain(values));
    Object.assign(this.data, values);
  } };
  const loading = page.onShow();
  await new Promise(setImmediate);
  assert.equal(requests.has('experiencePreview'), false);
  assert.ok(requests.has('profilePage'));
  const respond = (action, data) => requests.get(action).success({ statusCode: 200, data: { ok: true, data } });
  await new Promise(setImmediate);
  assert.equal(page.data.author, null);
  assert.equal(page.data.profileReady, false);

  respond('profilePage', {
    author: { name: '真实账号', initial: '真', profile: '武理沪联' },
    publications: { items: [] }, favorites: { items: [] }, verification: null, requestCount: 0,
  });
  await loading;
  assert.equal(page.data.author.name, '真实账号');
  assert.equal(page.data.profileReady, true);
  assert.deepEqual(plain(page.data.publications), []);
  assert.ok(!JSON.stringify(updates).includes('陈明'));
});

test('only the configured owner can grant or revoke an exact account’s admin access', async () => {
  const code = key('accountProfile', 'operator');
  const api = backend([account('operator', '值班运营')]);
  assert.equal((await api.call('profilePage', {}, 'operator')).data.adminAccountCode, code);
  assert.equal((await api.call('profilePage', {}, 'operator')).data.isAdmin, false);
  assert.equal((await api.call('previewAdminGrant', { code }, 'operator')).ok, false);
  assert.deepEqual((await api.call('previewAdminGrant', { code }, 'admin')).data, { name: '值班运营', alreadyAdmin: false });
  assert.equal((await api.call('grantAdmin', { code }, 'operator')).ok, false);
  assert.equal((await api.call('grantAdmin', { code }, 'admin')).ok, true);
  assert.equal((await api.call('grantAdmin', { code }, 'admin')).ok, true);

  const roster = (await api.call('moderation', {}, 'admin')).data;
  assert.equal(roster.canManageAdmins, true);
  assert.equal(roster.managedAdmins.length, 1);
  assert.equal((await api.call('profilePage', {}, 'operator')).data.isAdmin, true);
  assert.equal((await api.call('moderation', {}, 'operator')).data.canManageAdmins, false);
  const { id } = roster.managedAdmins[0];
  assert.equal((await api.call('revokeAdmin', { id }, 'operator')).ok, false);
  assert.equal((await api.call('revokeAdmin', { id }, 'admin')).ok, true);
  assert.equal((await api.call('moderation', {}, 'operator')).ok, false);
  assert.equal((await api.call('grantAdmin', { code }, 'admin')).ok, true);
  assert.equal((await api.call('moderation', {}, 'operator')).ok, true);
});

test('operations batch review validates access and returns partial results for stale selections', async () => {
  const pending = post(601, { expiresAt: 0, days: 7, reviewStatus: 'pending' });
  const another = post(602, { expiresAt: 0, days: 7, reviewStatus: 'pending' });
  const api = backend([pending, another, post(603)]);
  const approval = { ids: [pending._id, id(603)], status: 'approved' };
  assert.equal((await api.call('reviewIdentityPosts', approval, 'visitor')).ok, false);
  const result = (await api.call('reviewIdentityPosts', approval, 'admin')).data;
  assert.equal(result.updated, 1);
  assert.deepEqual(result.failed.map(({ id }) => id), [id(603)]);
  assert.equal((await api.call('reviewIdentityPosts', {
    ids: [another._id], status: 'rejected', note: '请明确岗位职责',
  }, 'admin')).data.updated, 1);
  assert.equal((await api.call('moderation', {}, 'admin')).data.pendingPosts.length, 0);
  assert.equal((await api.call('moderationStats', {}, 'visitor')).ok, false);
  assert.deepEqual((await api.call('moderationStats', {}, 'admin')).data, {
    accounts: 0, companies: 0, posts: 2, conversations: 0,
    recommendations: 0, recommendationClicks: 0, recommendationContacts: 0,
  });
});

test('report receipts are private and remain available when the reported post is withdrawn', async () => {
  const original = post(604);
  const api = backend([original]);
  assert.equal((await api.call('reportPost', { id: original._id, reason: '描述与岗位不符' }, 'reporter')).ok, true);
  const before = (await api.call('myReports', {}, 'reporter')).data.items[0];
  assert.equal(before.status, 'pending');
  assert.deepEqual((await api.call('myReports', {}, 'another')).data.items, []);
  assert.equal((await api.call('resolveReport', { id: before.id, status: 'withdrawn' }, 'admin')).ok, true);
  const receipt = (await api.call('myReports', {}, 'reporter')).data.items[0];
  assert.equal(receipt.status, 'withdrawn');
  assert.equal(receipt.title, original.title);
  assert.ok(receipt.reviewedAt);
});

test('handled promotion inquiries keep the follow-up note in the operations workbench', async () => {
  const inquiry = { _id: id(605), recordType: 'promotionInquiry', status: 'pending', companyId: id(606), createdAt: 1000, placement: 'Banner', note: '咨询排期' };
  const api = backend([inquiry]);
  const payload = { id: inquiry._id, note: '已电话确认需求' };
  assert.equal((await api.call('reviewPromotionInquiry', payload, 'visitor')).ok, false);
  assert.equal((await api.call('reviewPromotionInquiry', payload, 'admin')).ok, true);
  const queues = (await api.call('moderation', {}, 'admin')).data;
  assert.equal(queues.promotionInquiries.length, 0);
  assert.equal(queues.promotionHistory[0].followUpNote, payload.note);
});

test('personalized recommendations honor opt-out, public eligibility, and private click-to-contact attribution', async () => {
  const eligible = post(700, { title: '跨境物流工程师', industry: '物流' });
  const expired = post(701, { title: '跨境物流岗位', expiresAt: 0 });
  const pending = post(702, { title: '跨境物流采购', reviewStatus: 'pending' });
  const unverified = post(703, { title: '跨境物流合作', companyId: id(705) });
  const own = post(704, { title: '跨境物流主管', owner: 'applicant' });
  const api = backend([eligible, expired, pending, unverified, own]);
  assert.equal((await api.call('recommendations', {}, 'applicant')).data.state, 'setup');
  assert.equal((await api.call('saveMatchProfile', { enabled: true, tags: ['物流'] }, 'applicant')).ok, false);
  const profile = { enabled: true, tags: ['跨境物流', '金融', '制造业'], city: '上海' };
  assert.equal((await api.call('saveMatchProfile', profile, 'applicant')).ok, true);
  const result = (await api.call('recommendations', {}, 'applicant')).data;
  assert.deepEqual(result.items.map(({ id }) => id), [eligible._id]);
  assert.match(result.items[0].reason, /跨境物流/);
  assert.equal((await api.call('matchProfile', {}, 'publisher')).data.tags.length, 0);
  await api.call('recordMatchBrowse', { id: eligible._id, recommended: true }, 'applicant');
  assert.equal((await api.call('startDirectMessage', {
    targetType: 'post', targetId: eligible._id, text: '我想了解这个机会', submissionId: 'match-001',
  }, 'applicant')).ok, true);
  const stats = (await api.call('moderationStats', {}, 'admin')).data;
  assert.equal(stats.recommendations, 1);
  assert.equal(stats.recommendationClicks, 1);
  assert.equal(stats.recommendationContacts, 1);
  assert.equal((await api.call('saveMatchProfile', { ...profile, enabled: false }, 'applicant')).ok, true);
  assert.deepEqual((await api.call('recommendations', {}, 'applicant')).data, { state: 'disabled', items: [] });
});

test('scheduled placements enforce capacity, first-frame succession and conflicting promotions', async () => {
  const now = Date.now();
  const company = (n, industry) => ({
    _id: id(n), recordType: 'company', name: '企业 ' + n, industry, status: 'approved', owner: 'owner-' + n,
    certificationExpiresAt: now + 3 * 86400000, createdAt: now - n,
  });
  const companies = [company(801, '物流'), company(802, '科技'), company(803, '医药'),
    company(804, '金融'), company(805, '金融'), company(806, '制造')];
  const feedPost = post(809, { companyId: id(804), owner: 'owner-804', reviewStatus: 'approved' });
  const api = backend([...companies, feedPost]);
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  const banner = (n, extra = {}) => ({
    type: 'banner', companyId: id(n), title: '推广 ' + n, image, startAt: now - 1000, endAt: now + 100000, ...extra,
  });
  assert.equal((await api.call('addPlacement', banner(801), 'viewer')).ok, false);
  const first = await api.call('addPlacement', banner(801, { firstFrame: true }), 'admin');
  assert.equal(first.ok, true);
  assert.equal((await api.call('addPlacement', banner(801, {
    startAt: now + 100000, endAt: now + 200000, firstFrame: true,
  }), 'admin')).ok, false);
  assert.equal((await api.call('addPlacement', banner(802), 'admin')).ok, true);
  assert.equal((await api.call('addPlacement', banner(803), 'admin')).ok, true);
  assert.equal((await api.call('addPlacement', banner(805), 'admin')).ok, false);
  assert.equal((await api.call('addPlacement', { ...banner(801), type: 'company' }, 'admin')).ok, false);
  assert.equal((await api.call('addPlacement', { ...banner(804), type: 'company' }, 'admin')).ok, true);
  assert.equal((await api.call('addPlacement', { ...banner(805), type: 'company' }, 'admin')).ok, false);
  assert.equal((await api.call('addPlacement', { ...banner(804), type: 'feed', targetId: feedPost._id }, 'admin')).ok, true);
  assert.equal((await api.call('addPlacement', banner(806, { startAt: now + 200000, endAt: now + 300000 }), 'admin')).ok, true);
  const before = (await api.call('homeBanners')).data;
  assert.equal(before.length, 3);
  assert.equal(before[0].id, first.data);
  const pins = (await api.call('homePins')).data;
  assert.deepEqual(pins.posts.map(({ id }) => id), [feedPost._id]);
  assert.equal((await api.call('companies', { industry: '金融' })).data.items[0].id, id(804));
  await api.call('recordPlacement', { id: first.data, event: 'impression' });
  await api.call('recordPlacement', { id: first.data, event: 'impression' });
  await api.call('recordPlacement', { id: first.data, event: 'click' });
  const ops = (await api.call('listPlacements', {}, 'admin')).data.find(({ id }) => id === first.data);
  assert.equal(ops.impressions, 1);
  assert.equal(ops.clicks, 1);
  assert.equal((await api.call('setPlacementEnabled', { id: first.data, enabled: false }, 'admin')).ok, true);
  assert.equal((await api.call('homeBanners')).data.length, 2);
});

test('placement form looks up typed company names and saves only a selected cloud record', async () => {
  const company = { id: id(920), name: '物语千年文化有限公司' };
  const calls = [];
  const wx = { ...wxStorage(), login: async () => ({ code: 'login' }), pageScrollTo() {}, showToast() {},
    request({ data, success }) {
      calls.push(data);
      const result = { companies: { items: [company] }, company: { recentPosts: [] }, listPlacements: [], addPlacement: id(921) };
      success({ statusCode: 200, data: { ok: true, data: result[data.action] } });
    },
  };
  let definition;
  await frontend('pages/placements/index.js', { wx, Page: (page) => { definition = page; } });
  const page = { ...definition, data: plain(definition.data), setData(values) { Object.assign(this.data, values); } };
  page.openForm();
  page.changeType({ detail: { value: '1' } });
  page.onCompanyInput({ detail: { value: '物语千年' } });
  await page.searchCompanies();
  assert.equal(calls.find(({ action }) => action === 'companies').payload.query, '物语千年');
  assert.equal(page.data.companies[0].id, company.id);
  await page.save({ detail: { value: {} } });
  assert.match(page.data.formError, /搜索结果/);
  assert.equal(calls.some(({ action }) => action === 'addPlacement'), false);
  await page.selectCompany({ currentTarget: { dataset: company } });
  await page.save({ detail: { value: {} } });
  assert.equal(calls.find(({ action }) => action === 'addPlacement').payload.companyId, company.id);
  assert.equal(page.data.editing, false);
});

function aiFixture(rows) {
  const calls = [];
  const env = {
    ALUMNI_AI_ENABLED: 'true', ALUMNI_AI_BASE_URL: 'https://models.example.test/v1',
    ALUMNI_AI_API_KEY: 'unit-test-key', ALUMNI_AI_EMBEDDING_MODEL: 'embedding-test', ALUMNI_AI_CHAT_MODEL: 'chat-test',
  };
  const api = backend(rows, { env, async fetch(url, options) {
    const payload = JSON.parse(options.body);
    calls.push({ url, payload });
    let result;
    if (url.endsWith('/embeddings')) {
      result = { data: payload.input.map((text, index) => ({
        index, embedding: /报关|船务|前端|React/.test(text) ? [1, 0] : [0, 1],
      })) };
    } else {
      const data = JSON.parse(payload.messages[1].content);
      const content = data.candidates ? { items: data.candidates.map(({ id }) => ({ id, reason: '岗位内容与技能匹配' })) } :
        data.brief ? { title: '招募前端工程师', description: '维护 React 页面。' } : { kind: 'job', district: '浦东', industry: '互联网' };
      result = { choices: [{ message: { content: JSON.stringify(content) } }] };
    }
    return { ok: true, json: async () => result };
  } });
  return { ...api, calls };
}

test('natural-language search uses structured filters and cached embeddings; a draft requires explicit confirmation and review', async () => {
  const visible = post(930, { title: 'React 工程师', district: '浦东', kind: 'opportunity' });
  const elsewhere = post(931, { title: 'React 工程师', district: '虹口', kind: 'opportunity' });
  const hidden = post(932, { title: 'React 工程师', kind: 'opportunity', reviewStatus: 'pending' });
  const disabled = backend([visible]);
  assert.equal((await disabled.call('aiAvailability')).data.enabled, false);
  assert.equal((await disabled.call('aiSearch', { query: '前端岗位' })).ok, false);
  assert.equal((await disabled.call('aiRecommendations')).data.source, 'rules');

  const api = aiFixture([visible, elsewhere, hidden]);
  const search = { query: '帮我找浦东前端岗位，电话：13800138000' };
  const result = await api.call('aiSearch', search, 'applicant');
  assert.equal(result.ok, true);
  assert.equal(result.data.filters.district, '浦东');
  assert.deepEqual(result.data.items.map(({ id }) => id), [visible._id]);
  assert.equal(result.data.items[0].reasonSource, 'model');
  assert.ok(!JSON.stringify(api.calls).includes('13800138000'));
  const count = api.calls.filter(({ url }) => url.endsWith('/embeddings')).length;
  assert.equal((await api.call('aiSearch', search, 'applicant')).ok, true);
  assert.equal(api.calls.filter(({ url }) => url.endsWith('/embeddings')).length, count + 1);

  const draft = (await api.call('aiCreateDraft', { authorType: 'personal', type: '招聘内推', brief: 'React 页面开发' }, 'applicant')).data;
  const submission = { draftId: draft.id, confirmed: true, district: '浦东', industry: '互联网', days: 7, title: '前端 React 内推' };
  assert.equal((await api.call('aiConfirmDraft', { ...submission, confirmed: false }, 'applicant')).ok, false);
  assert.equal((await api.call('aiConfirmDraft', submission, 'stranger')).ok, false);
  const first = (await api.call('aiConfirmDraft', submission, 'applicant')).data;
  assert.equal(first.reviewStatus, 'pending');
  assert.equal(first.contentSource, 'aiDraft');
  assert.equal(first.expiresAt, 0);
  assert.equal((await api.call('aiConfirmDraft', { ...submission, title: '重复提交' }, 'applicant')).data.id, first.id);
  assert.equal((await api.call('feedPage', {}, 'stranger')).data.items.some((item) => item.id === first.id), false);
  assert.equal((await api.call('reviewIdentityPost', { id: first.id, status: 'approved' }, 'admin')).ok, true);
  assert.equal((await api.call('feedPage', {}, 'stranger')).data.items.some((item) => item.id === first.id), true);
});

test('enterprise lead views omit identity; only the invited user can unlock messaging and later revoke it', async () => {
  const company = { _id: id(940), recordType: 'company', name: '校友企业', owner: 'employer', status: 'approved',
    certificationExpiresAt: Date.now() + 86400000 };
  const job = post(942, { title: 'React 工程师', owner: 'employer', companyId: company._id, authorType: 'company', kind: 'opportunity' });
  const api = aiFixture([company, job, account('candidate', '私有昵称')]);
  const profile = { enabled: true, role: 'React 前端', industry: '互联网', city: '上海', tags: ['前端', 'React', '互联网'], intent: '私人意向备注' };
  await api.call('saveMatchProfile', profile, 'candidate');
  await api.call('saveMatchProfile', profile, 'other-user');
  assert.equal((await api.call('aiDiscoverLeads', { postId: job._id }, 'stranger')).ok, false);
  assert.deepEqual((await api.call('aiDiscoverLeads', { postId: job._id }, 'employer')).data.items, []);
  assert.equal((await api.call('aiSetLeadSharing', { enabled: true }, 'candidate')).ok, true);

  const result = (await api.call('aiDiscoverLeads', { postId: job._id }, 'employer')).data;
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].profile.role, 'React 前端');
  assert.ok(!JSON.stringify(result).match(/candidate|私有昵称|私人意向备注/));
  assert.ok(!JSON.stringify(api.calls).includes('私人意向备注'));
  const leadId = result.items[0].id;
  const target = { targetType: 'aiLead', targetId: leadId };
  const message = { ...target, text: '你好，想了解岗位意向', submissionId: 'lead-test-01' };
  assert.equal((await api.call('startDirectMessage', message, 'employer')).ok, false);
  assert.equal((await api.call('aiRequestLead', { id: leadId }, 'stranger')).ok, false);
  assert.equal((await api.call('aiRequestLead', { id: leadId }, 'employer')).ok, true);
  assert.equal((await api.call('aiLeadInbox', {}, 'candidate')).data.items[0].status, 'pending');
  assert.equal((await api.call('aiRespondLead', { id: leadId, decision: 'accepted' }, 'employer')).ok, false);
  assert.equal((await api.call('aiRespondLead', { id: leadId, decision: 'accepted' }, 'candidate')).ok, true);
  assert.equal((await api.call('aiLeadStatus', { id: leadId }, 'employer')).data.canMessage, true);
  const started = await api.call('startDirectMessage', message, 'employer');
  assert.equal(started.ok, true);
  const reply = await api.call('sendDirectMessage', { id: started.data.threadId, text: '可以进一步沟通', submissionId: 'lead-test-02' }, 'candidate');
  assert.equal(reply.ok, true);
  assert.equal((await api.call('aiRespondLead', { id: leadId, decision: 'revoked' }, 'candidate')).ok, true);
  assert.equal((await api.call('sendDirectMessage', { id: started.data.threadId, text: '下一条消息', submissionId: 'lead-test-03' }, 'employer')).ok, false);
});

test('admin import, competing claims, contact permissions, original links and hiring draft isolation', async () => {
  const rows = [];
  const api = backend(rows);
  const logo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/o1sAAAAASUVORK5CYII=';
  const pkg = {
    company: { full_name: '示例建筑有限公司', unified_social_credit_code: '913100000000000009',
      primary_industry: '建筑工程（施工）', district: '杨浦区', tagline: '改造', display_name: '示例建筑' },
    contact: { phone: '13300000001', email: 'internal@example.com', wechat: 'do-not-show' },
    logo, related_entities: [{ full_name: '另一个主体' }],
    qualifications: [{ holder: '另一个主体', name: '设计资质', certificate_no: 'ABC' }],
    jobs: [{ title: '草稿岗位', summary: '测试岗位' }], news: [{ title: '动态' }],
  };
  assert.equal((await api.call('importCompany', pkg)).ok, false);
  const res = await api.call('importCompany', pkg, 'admin');
  assert.equal(res.data.duplicate, false);
  const importId = res.data.id;
  assert.equal((await api.call('importCompany', pkg, 'admin')).data.duplicate, true);
  assert.equal((await api.call('companyImports', {}, 'admin')).data.items.length, 1);
  assert.equal((await api.call('companyImports')).ok, false);
  assert.equal((await api.call('companyContact', { id: importId })).ok, false);
  assert.equal((await api.call('companyContact', { id: importId }, 'admin')).data.phone, pkg.contact.phone);
  const opts = { includeUnclaimed: true, industry: '建筑工程', query: '示例建筑' };
  const directory = (await api.call('companies', opts)).data;
  assert.equal(directory.items[0].verified, false);
  assert.equal((await api.call('companies')).data.total, 0);
  const page = (await api.call('company', { id: importId })).data;
  assert.equal(page.qualifications[0].holder, '另一个主体');
  assert.equal(page.logoImage.data, logo);
  assert.doesNotMatch(JSON.stringify([page,directory]), /13300000001|internal@|do-not-show|草稿岗位|913100/);
  const form = { importId, name: pkg.company.full_name, licenseNumber: pkg.company.unified_social_credit_code,
    industry: '建筑工程', district: '杨浦', tagline: '改造', alumniRelation: '校友', licenseImage: logo, alumniProof: logo };
  assert.equal((await api.call('applyCompany', { ...form, importId: id(50) }, 'a')).ok, false);
  const a = (await api.call('applyCompany', form, 'a')).data;
  const b = (await api.call('applyCompany', form, 'b')).data;
  assert.equal((await api.call('myCompany', {}, 'a')).data.privateContact, undefined);
  const approve = id => api.call('reviewCompany', { id, status: 'approved' }, 'admin');
  assert.equal((await approve(a.id)).ok, true);
  assert.equal((await approve(b.id)).ok, false);
  assert.equal((await api.call('companies', opts)).data.total, 1);
  const mine = (await api.call('myCompany', {}, 'a')).data;
  assert.equal(mine.jobDrafts[0].title, '草稿岗位');
  assert.equal(mine.privateContact.phone, pkg.contact.phone);
  const view = async () => (await api.call('company', { id: importId })).data;
  assert.equal((await view()).id, a.id);
  assert.deepEqual((await view()).contact, {});
  const change = (contactVisibility, user) => api.call('updateCompany', { tagline: '改造', contactVisibility }, user);
  assert.equal((await change(['phone'], 'b')).ok, false);
  await change(['phone', 'organization'], 'a');
  assert.deepEqual((await view()).contact, { phone: pkg.contact.phone });
  await change([], 'a');
  assert.deepEqual((await view()).contact, {});
  assert.equal(rows.filter(r => r.recordType === 'post').length, 0);
});

test('batch import isolates invalid files, skips duplicates and keeps private fields off the admin list', async () => {
  const api = backend([]);
  const wx = { ...wxStorage(), login: async () => ({ code: 'test' }),
    chooseMessageFile: async () => ({ tempFiles: ['bad','one','one','two'].map(path => ({ path, name: path + '.json', size: 100 })) }),
    showModal: async () => ({ confirm: true }),
    getFileSystemManager: () => ({ readFileSync: path => path === 'bad' ? '{' : JSON.stringify({
      company: { full_name: path, unified_social_credit_code: path === 'one' ? '913100000000000001' : '913100000000000002',
        district: '杨浦区', primary_industry: '养老服务', tagline: '服务' },
      contact: { email: 'test@example.com' },
    }) }),
    async request({ data, success }) { success({ statusCode: 200, data: await api.call(data.action, data.payload, 'admin') }); },
  };
  let definition;
  await frontend('pages/company-import/index.js', { wx, Page: value => { definition = value; } });
  const page = { ...definition, data: plain(definition.data), setData(values) { Object.assign(this.data, values); } };
  await page.choose();
  assert.equal(page.data.results[0].failed, true);
  assert.equal(page.data.results[2].label, '已存在，已跳过');
  assert.equal(page.data.rows.length, 2);
  assert.equal(page.data.busy, false);
  assert.doesNotMatch(JSON.stringify(page.data), /test@example/);
});

test('approved claimant receives company and reviewed job messages, independently clearing unread on both sides', async () => {
  const api = backend([]);
  async function call(actor, action, payload = {}) {
    const result = await api.call(action, payload, actor);
    assert.equal(result.ok, true, action + ' ' + (result.message || ''));
    return result.data;
  }
  const name = '认领流程测试企业';
  const licenseNumber = '913100000000000008';
  const { id: importId } = await call('admin', 'importCompany', {
    company: { full_name: name, unified_social_credit_code: licenseNumber, district: '杨浦区',
      primary_industry: '建筑工程', tagline: '设计施工' },
    jobs: [{ title: '测试工程师', summary: '项目协作' }],
  });
  const photo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/o1sAAAAASUVORK5CYII=';
  const form = { importId, name, licenseNumber, industry: '建筑工程', district: '杨浦', tagline: '设计施工',
    alumniRelation: '测试负责人', licenseImage: photo, alumniProof: photo };
  const { id } = await call('manager', 'applyCompany', form);
  const company = { targetType: 'company', targetId: id };
  assert.equal((await api.call('directContext', company, 'guest')).ok, false);
  const queue = await call('admin', 'moderation');
  assert.equal(queue.companyApplications[0].importId, importId);
  await call('admin', 'reviewCompany', { id, status: 'approved' });
  assert.equal((await call('guest', 'company', { id: importId })).id, id);
  const [draft] = (await call('manager', 'myCompany')).jobDrafts;
  const job = await call('manager', 'publishAs', { authorType: 'company', type: '招聘', days: 30,
    title: draft.title, description: draft.description, industry: '建筑工程', district: '全上海', submissionId: 'claim-job-001' });
  const position = { targetType: 'post', targetId: job.id };
  assert.equal((await api.call('directContext', position, 'guest')).ok, false);
  await call('admin', 'reviewIdentityPost', { id: job.id, status: 'approved' });
  const threads = new Set();
  for (const [target, title] of [[company, name], [position, draft.title]]) {
    const { threadId, message } = await call('guest', 'startDirectMessage', { ...target, text: '咨询', submissionId: 'hello-' + target.targetType });
    threads.add(threadId);
    assert.equal((await call('manager', 'directThread', { id: threadId })).thread.context.title, title);
    assert.equal(await call('manager', 'unreadDirectCount'), 1);
    assert.equal(await call('admin', 'unreadDirectCount'), 0);
    assert.equal(await call('manager', 'readDirectMessages', { id: threadId, ids: [message.id] }), 0);
    const reply = await call('manager', 'sendDirectMessage', { id: threadId, text: '收到', submissionId: 'reply-' + target.targetType });
    assert.equal(await call('guest', 'unreadDirectCount'), 1);
    assert.equal(await call('guest', 'readDirectMessages', { id: threadId, ids: [reply.message.id] }), 0);
  }
  assert.equal(threads.size, 2);
});

test('managed company hands over listings atomically; private conversations stay with original participants', async () => {
  const rows = [];
  const api = backend(rows, { env: { ALUMNI_ADMIN_OPENIDS: 'admin,otheradmin' } });
  async function ok(actor, action, payload = {}) {
    const r = await api.call(action, payload, actor);
    assert.ok(r.ok, action + ' ' + r.message);
    return r.data;
  }
  const name = '代运营测试';
  const licenseNumber = '913100000000000007';
  const { id } = await ok('admin', 'importCompany', { company: { full_name: name, unified_social_credit_code: licenseNumber,
    primary_industry: '建筑工程', district: '杨浦区', tagline: '建筑设计' },
    jobs: [{ title: '运营实习', summary: '招聘' }], contact: { email: 'private@example.com' } });
  assert.equal((await api.call('startManagement', { id }, 'guest')).ok, false);
  await ok('admin', 'startManagement', { id });
  assert.equal((await api.call('startManagement', { id }, 'otheradmin')).ok, false);
  assert.equal(await ok('admin','myCompany'), null);
  for (const actor of ['guest','otheradmin','admin']) {
    const card = (await ok(actor,'companies',{ includeUnclaimed:true })).items[0];
    assert.equal(card.operating, actor === 'admin');
    assert.equal(card.managedBy, undefined);
  }
  assert.equal((await ok('admin','companyImports',{id})).items[0].claimPending,false);
  const original = await ok('guest', 'company', { id });
  assert.equal(original.verified, false);
  assert.equal(original.managed, true);
  assert.doesNotMatch(JSON.stringify(original), /private@example|managedBy/);
  await ok('admin', 'updateCompany', { managedId: id, description: '主页更新', tagline: '建筑设计', contactVisibility: ['email'] });
  const form = { authorType: 'company', type: '招聘', managedId: id, draftIndex: 0, submissionId: 'managed-001',
    title: '运营实习', description: '招聘', days: 30, industry: '建筑工程', district: '全上海' };
  assert.equal((await api.call('publishAs', form, 'otheradmin')).ok, false);
  const job = await ok('admin','publishAs',form);
  assert.equal(job.reviewStatus, 'pending');
  assert.equal((await api.call('publishAs', { ...form, submissionId: 'managed-002' }, 'admin')).ok, false);
  await ok('admin','reviewIdentityPost',{ id: job.id, status: 'approved' });
  assert.equal((await ok('guest','companies',{ includeUnclaimed:true, hiring:true })).items[0].jobCount,1);
  assert.equal((await ok('guest','detail',{ id:job.id })).post.authorVerified,false);
  const send = (targetType, targetId) => ok('guest','startDirectMessage',{ targetType,targetId, text:'你好',submissionId:'managed-' + targetType });
  const first = await send('post', job.id);
  await send('company', id);
  assert.equal(await ok('admin','unreadDirectCount'),2);
  const photo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/o1sAAAAASUVORK5CYII=';
  const owner = await ok('owner','applyCompany',{ name, licenseNumber, importId:id, industry:'建筑工程',
    district:'杨浦',tagline:'建筑设计',alumniRelation:'证明',licenseImage:photo,alumniProof:photo });
  assert.equal((await ok('admin','companyImports',{id})).items[0].claimPending,true);
  assert.equal((await ok('admin','companyPublications')).items.length,0);
  await ok('admin','reviewCompany',{ id:owner.id, status:'approved' });
  assert.equal((await ok('admin','companyImports',{id})).items[0].claimPending,false);
  const newPage = await ok('guest','company',{ id });
  assert.equal(newPage.id,owner.id);
  assert.equal(newPage.description,'主页更新');
  assert.equal(newPage.jobCount,1);
  assert.deepEqual(newPage.contact,{});
  assert.equal((await ok('owner','companyPublications')).items[0].id,job.id);
  assert.equal((await api.call('managedCompany',{id},'admin')).ok,false);
  assert.equal((await api.call('withdrawPost',{id:job.id},'admin')).ok,false);
  assert.equal((await api.call('directThread',{id:first.threadId},'owner')).ok,false);
  assert.equal((await api.call('sendDirectMessage',{id:first.threadId,text:'旧会话',submissionId:'old-thread'},'admin')).ok,false);
  const renewed = await send('post',job.id);
  assert.notEqual(first.threadId,renewed.threadId);
  await send('company',owner.id);
  assert.equal(await ok('owner','unreadDirectCount'),2);
  assert.equal(await ok('admin','unreadDirectCount'),2);
});

test('archive only the expired integration company and its test job, preserving delegated records', async () => {
  const companyId = key('company','admin');
  const rows = [{ _id: companyId, owner:'admin', recordType:'company', name:'【测试】武理沪联联调企业',
    status:'approved', certificationExpiresAt:Date.now()+86400000 },
    post(1,{ owner:'admin',companyId,title:'【测试】前端工程师',expiresAt:1 }),
    post(2,{ owner:'admin',companyId:id(55),managed:true })];
  const api = backend(rows);
  const archive = () => api.call('archiveTestCompany',{},'admin');
  assert.equal((await archive()).ok,false);
  rows[0].certificationExpiresAt = 1;
  assert.equal((await api.call('archiveTestCompany')).ok,false);
  assert.equal((await archive()).data.archivedPosts,1);
  assert.equal((await api.call('myCompany',{},'admin')).data,null);
  assert.deepEqual(rows.map(r=>r.recordType),['archivedPost','post','archivedCompany']);
});

test('company evidence shares the gateway budget and recompresses only the larger image', async () => {
  const calls = [];
  const wx = {
    getImageInfo: async () => ({ width: 1600, height: 900 }),
    compressImage: async ({ src, quality }) => {
      calls.push(src);
      return { tempFilePath: src === 'proof' ? 15000 : quality === 78 ? 110000 : 50000 };
    },
    getFileSystemManager: () => ({
      statSync: size => ({ size }),
      readFileSync: size => Buffer.alloc(size).toString('base64'),
    }),
  };
  const { exports: client } = await frontend('services/alumni/company-images.js', { wx });
  const paths = { licenseImage: 'license', alumniProof: 'proof' };
  const payload = await client.encodeCompanyImages(paths);
  assert.deepEqual(calls, ['license', 'proof', 'license']);
  assert.equal(payload.licenseImage.length, 66668);
  assert.equal(payload.alumniProof.length, 20000);
  payload.alumniRelation = '校'.repeat(400);
  assert.ok(Buffer.byteLength(JSON.stringify({ action: 'applyCompany', code: 'x'.repeat(256), payload })) < 96000);
  wx.compressImage = async () => ({ tempFilePath: 80000 });
  await assert.rejects(client.encodeCompanyImages(paths), /压缩后仍过大/);
});

test('company submission explains gateway rejection without exposing document data', async () => {
  const wx = { login: async () => ({ code: 'test' }), request: ({ success }) =>
    success({ statusCode: 413, data: { code: 'EXCEED_MAX_PAYLOAD_SIZE' } }) };
  const { exports: client } = await frontend('services/alumni/data.js', { wx });
  await assert.rejects(client.submitCompany({}), /提交内容过大/);
});

function draftDevice() {
  const wx = { ...wxStorage(), login: async () => ({ code: 'test' }), setNavigationBarTitle() {},
    showToast() {}, redirectTo() {}, pageScrollTo() {}, showModal: async () => ({ confirm: true }),
    getFileSystemManager: () => ({ statSync: () => ({ size: 12 }), readFileSync: () => new Uint8Array([255,216,255,217]).buffer }),
    getImageInfo: async () => ({ width: 100, height: 100 }), compressImage: async () => ({tempFilePath: 'private-path'}),
    request({ success, data }) {
      if (data.action === 'prepareImage') return success({statusCode:200,data:{ok:true,data:{id:id(1),url:'https://example.org',contentType:'image/jpeg'}}});
      if (data.action === 'finishImage') return success({statusCode:200,data:{ok:true,data:{uploadId:data.payload.id}}});
      const response = wx.responses[data.action];
      success({ statusCode: 200, data: response === false ? { ok: false, message: 'failed' } : { ok: true, data: response ?? null } });
    }, responses: {},
  };
  wx.open = async (name, options = {}) => {
    let page;
    await frontend('pages/' + name + '/index.js', { wx, Page: def => { page = def; } });
    page.setData = values => {
      for (const [key, value] of Object.entries(values)) {
        if (key.startsWith('fields.')) page.data.fields[key.slice(7)] = value;
        else page.data[key] = value;
      }
    };
    await page.onLoad(options);
    return page;
  };
  return wx;
}

const draftEvent = (value, field) => ({ currentTarget: { dataset: { field } }, detail: { value } });

test('certification saves during input, keeps failed application, restores degree, clears on success', async () => {
  const wx = draftDevice();
  let page = await wx.open('verify');
  page.draftInput(draftEvent('校友甲', 'name'));
  page.selectDegree(draftEvent('2'));
  await new Promise(resolve => setTimeout(resolve, 420));
  assert.equal(wx.values.size, 1);
  wx.responses.verify = false;
  await page.submit(draftEvent({ name: '校友乙', year: '2020' }));
  page.onUnload();
  page = await wx.open('verify');
  assert.equal(page.data.fields.name, '校友乙');
  assert.equal(page.data.degreeIndex, 2);
  wx.responses.verify = { status: 'pending' };
  await page.submit(draftEvent({ name: '校友乙', year: '2020' }));
  page.onHide();
  assert.equal(wx.values.size, 0);
});

test('company drafts survive upload errors without proof files and remain separate from claims', async () => {
  const wx = draftDevice();
  let page = await wx.open('company-verify');
  page.draftInput(draftEvent('企业甲', 'name'));
  page.onUnload();
  wx.responses.company = { name: '乙', unclaimed: true };
  const claim = await wx.open('company-verify', { claim: id(4) });
  assert.equal(claim.data.fields.name, '乙');
  page = await wx.open('company-verify');
  assert.equal(page.data.fields.name, '企业甲');
  const images = { licenseImage: 'private-path', alumniProof: 'private-path' };
  wx.chooseMedia = async () => ({tempFiles:[{size:12,tempFilePath:'private-path'}]});
  for (const field of Object.keys(images)) await page.pickImage({currentTarget:{dataset:{field}}});
  wx.responses.applyCompany = false;
  await page.submit(draftEvent({ name: '企业甲', tagline: '法律服务' }));
  assert.equal(page.data.error, 'failed');
  assert.doesNotMatch(JSON.stringify([...wx.values]), /private-path|secret-content|licenseImage|alumniProof/);
  page = await wx.open('company-verify');
  assert.equal(page.data.fields.tagline, '法律服务');
  wx.chooseMedia = async () => ({tempFiles:[{size:12,tempFilePath:'private-path'}]});
  for (const field of Object.keys(images)) await page.pickImage({currentTarget:{dataset:{field}}});
  wx.responses.applyCompany = { status: 'pending' };
  await page.submit(draftEvent({ name: '企业甲' }));
  page.onUnload();
  assert.equal(wx.values.size, 0);
});

test('editing a company restores choices and discard returns to saved profile', async () => {
  const wx = draftDevice();
  const options = { edit: '1' };
  wx.responses.myCompany = { id: 'a', status: 'approved', tagline: '原文', privateContact: { email: 'hidden@example.org' } };
  let page = await wx.open('company-verify', options);
  page.draftInput(draftEvent('修改', 'tagline'));
  page.changeVisibility(draftEvent(['email']));
  page.onHide();
  assert.doesNotMatch(JSON.stringify([...wx.values]), /hidden@example/);
  page = await wx.open('company-verify', options);
  assert.equal(page.data.fields.tagline, '修改');
  assert.equal(page.data.channels[0].checked, true);
  await page.discardDraft();
  assert.equal(page.data.fields.tagline, '原文');
  assert.equal(page.data.channels[0].checked, false);
  page.draftInput(draftEvent('新资料', 'tagline'));
  wx.responses.updateCompany = { ...wx.responses.myCompany, tagline: '新资料' };
  await page.submit(draftEvent({ tagline: '新资料' }));
  page.onUnload();
  assert.equal(page.data.fields.tagline, '新资料');
  assert.equal(wx.values.size, 0);
});

test('identity post restores phone and submission id, isolates types and clears after retry', async () => {
  const wx = draftDevice();
  const options = { authorType: 'personal', index: 0 };
  let page = await wx.open('identity-post', options);
  const submissionId = page.submissionId;
  page.input(draftEvent('求职', 'title'));
  page.select(draftEvent('1', 'daysIndex'));
  wx.responses.publishAs = false;
  await page.submit(draftEvent({ title: '求职', phone: '123', description: '内容' }));
  page.onUnload();
  assert.equal((await wx.open('identity-post', { ...options, index: 1 })).data.title, '');
  page = await wx.open('identity-post', options);
  assert.equal(page.data.phone, '123');
  assert.equal(page.data.daysIndex, 1);
  assert.equal(page.submissionId, submissionId);
  wx.responses.publishAs = { id: id(3) };
  await page.submit(draftEvent({ title: '求职', description: '内容' }));
  page.onHide();
  assert.equal(wx.values.size, 0);
});

test('direct upload sends raw bytes to storage only, reuses successful uploads, rejects oversized files', async () => {
  const limit = 5 * 1024 * 1024;
  const wx = draftDevice();
  const bytes = new Uint8Array(limit);
  bytes.set([255,216,255]); bytes.set([255,217],limit-2);
  const calls = [];
  wx.getFileSystemManager = () => ({statSync: () => ({ size: limit }), readFileSync: () => bytes.buffer});
  wx.request = ({method,data,success,url,header}) => {
    if (method === 'PUT') {
      calls.push(method);
      assert.equal(url,'https://storage.example.org/signed');
      assert.equal(data.byteLength,limit);
      assert.equal(header['content-type'],'image/jpeg');
      return success({statusCode:200});
    }
    assert.ok(JSON.stringify(data).length < 500);
    calls.push(data.action);
    const result = data.action === 'prepareImage' ?
      {id:id(5),url:'https://storage.example.org/signed',contentType:'image/jpeg',publishableKey:'public'} : {uploadId:data.payload.id};
    success({statusCode:200,data:{ok:true,data:result}});
  };
  const { exports: client } = await frontend('services/alumni/image-upload.js', { wx });
  const page = {setData() {}};
  for (const purpose of ['licenseImage','alumniProof','logo','cover','post','banner']) {
    assert.deepEqual(plain(await client.uploadImage(page,'file',purpose)),{uploadId:id(5)});
    await client.uploadImage(page,'file',purpose);
    assert.deepEqual(calls.splice(0),['prepareImage','PUT','finishImage']);
  }
  await assert.rejects(client.uploadImage(page,new ArrayBuffer(30*1024*1024+1),'post'),/30 MB/);
  assert.equal(calls.length,0);
});

test('cloud images enforce upload owner, purpose, size, approval-only evidence and expiry', async () => {
  const rows = new Map();
  const size=10485760;
  const records = {add:async({data})=>rows.set(data._id,data),where:filter=>({
    count:async()=>({total:0}),update:async({data})=>{Object.assign(rows.get(filter._id),data);return {stats:{updated:1}};},
  })};
  const media = require('../cloudfunctions/alumni/image-storage')({
    db:{command:{gt:x=>x}}, records, find:async id=>rows.get(id),readId:x=>x,
    requireAdmin:async()=>{throw Error('admin');},InputError:Error,readAvatar:()=>null,
    store:()=>({
      createSignedUploadUrl:async path=>({data:{fullSignedURL:'https://'+(process.env.TCB_ENV || process.env.SCF_NAMESPACE)+'.api.tcloudbasegateway.com/v1/storages/object/upload/sign/alumni-images/'+path,token:'mock'}}),
      info:async()=>({data:{size,contentType:'image/jpeg'}}),
      createSignedUrl:async()=>({data:{fullSignedURL:'https://mock.example.org/image'}}),
      createSignedUrls:async paths=>({data:paths.map(path=>({path,fullSignedURL:'https://mock.example.org/image'}))}),
    }),
  });
  const {prepareImage,finishImage} = media.actions;
  const request={purpose:'alumniProof',size,extension:'jpg'};
  await assert.rejects(prepareImage({...request,size:size+1},'a'),/10 MB/);
  await assert.rejects(prepareImage({...request,purpose:'banner'},'a'),/admin/);
  const {id:uploadId}=await prepareImage(request,'a');
  const ref={uploadId};
  await assert.rejects(media.image(ref,'alumniProof','a'),/等待/);
  await assert.rejects(finishImage({id:uploadId,purpose:'alumniProof'},'b'),/账号/);
  const prev=global.fetch;
  try {
    const image=Buffer.alloc(size);image.set([255,216,255]);image.set([255,217],size-2);
    global.fetch=async()=>({ok:true,arrayBuffer:async()=>image.buffer});
    assert.deepEqual(await finishImage({id:uploadId,purpose:'alumniProof'},'a'),ref);
  } finally {global.fetch=prev;}
  await assert.rejects(media.image(ref,'post','a'),/用途/);
  await assert.rejects(media.image(ref,'alumniProof','b'),/账号/);
  const file=await media.image(ref,'alumniProof','a','证明',id(400));
  await assert.rejects(media.present({file},'feed'),/无法读取/);
  const view=await media.present({file},'readCompanyEvidence');
  assert.ok(view.file.url && !view.file.storagePath);
  rows.get(uploadId).createdAt=0;
  await assert.rejects(media.image(ref,'alumniProof','a'),/过期/);
});

test('compatibility parts are scoped, encrypted, retry-safe and assembled in order', async () => {
  const {parts,newKey,hash} = require('../cloudfunctions/alumni/image-parts');
  const secret=newKey(), ticket=id(60);
  const rows=new Map([[ticket,{_id:ticket,createdAt:Date.now(),partHash:hash(secret),size:65537}]]);
  const records={
    add:async({data})=>{if(rows.has(data._id))throw Error('duplicate');rows.set(data._id,data);},
    where:({ticket})=>({
      limit:()=>({get:async()=>({data:[...rows.values()].filter(x=>x.ticket===ticket)})}),
      remove:async()=>{for(const [k,v] of rows)if(v.ticket===ticket)rows.delete(k);},
    }),
  };
  const chunks=parts({records,find:async k=>rows.get(k),readId:x=>x,InputError:Error,db:{command:{in:x=>x}}});
  const end={id:ticket,index:1,secret,data:'YQ=='};
  await assert.rejects(chunks.append({...end,secret:newKey()}),/失效/);
  await assert.rejects(chunks.append({...end,index:2}),/大小/);
  await chunks.append(end);
  await chunks.append(end);
  await assert.rejects(chunks.assemble(rows.get(ticket),secret),/不完整/);
  const data=Buffer.alloc(65536,42).toString('base64');
  await chunks.append({...end,index:0,data});
  const stored=JSON.stringify([...rows.values()]);
  assert.ok(!stored.includes(data) && !stored.includes(secret));
  const file=await chunks.assemble(rows.get(ticket),secret);
  assert.equal(file.length,65537);
  assert.equal(file[0],42);
  assert.equal(file.at(-1),97);
  await chunks.clean(ticket);
  assert.equal(rows.size,1);
});

test('uploaded refs flow through certification, logo, cover, post, banner and authorized read paths', async () => {
  const now = Date.now();
  const rows = ['licenseImage','alumniProof','logo','cover','post','banner'].map((purpose,i) => ({
    _id:id(i+1),recordType:'imageUpload',purpose,createdAt:now,ready:true,owner:purpose==='banner'?'admin':'owner',
    extension:'png',path:purpose+'/'+id(i+1)+'.png',
  }));
  const api=backend(rows,{imageStore:()=>({createSignedUrls:async (paths,ttl)=>({data:paths.map(path=>({
    path,fullSignedURL:'https://images.example.org/'+path+'?ttl='+ttl,
  }))})})});
  async function ok(action,payload,user='owner') {
    const res=await api.call(action,payload,user);
    assert.equal(res.ok,true,action+' '+res.message);
    assert.doesNotMatch(JSON.stringify(res),/storagePath/);
    return res.data;
  }
  const ref=n=>({uploadId:id(n)});
  const company=await ok('applyCompany',{name:'测试',licenseNumber:'913100000000000001',alumniRelation:'校友',
    industry:'互联网',district:'浦东',tagline:'测试',licenseImage:ref(1),alumniProof:ref(2)});
  const query={id:company.id};
  assert.equal(company.licenseImage,undefined);
  assert.equal((await api.call('readCompanyEvidence',query,'viewer')).ok,false);
  assert.match((await ok('readCompanyEvidence',query,'admin')).licenseImage.url,/ttl=300$/);
  await ok('reviewCompany',{...query,status:'approved'},'admin');
  await ok('updateCompany',{tagline:'软件',logo:ref(3),cover:ref(4)});
  const view=await ok('company',query,'viewer');
  assert.match(view.logoImage.url,/logo\//);
  assert.match(view.coverImage.url,/cover\//);
  assert.equal(view.alumniProof,undefined);
  const post=await ok('publishAs',{authorType:'company',type:'业务推广',days:30,submissionId:'company-entry-1',
    industry:'互联网',district:'浦东',title:'软件',description:'企业软件服务',images:[ref(5)]});
  assert.match(post.images[0].url,/post\//);
  await ok('addPlacement',{type:'banner',companyId:company.id,title:'推广',image:ref(6),startAt:now-1000,endAt:now+100000},'admin');
  assert.match((await ok('homeBanners',{},'viewer'))[0].image.url,/banner\//);
});

test('oversized selections notify immediately and a valid replacement clears only its own error', async () => {
  const wx = draftDevice();
  wx.responses.listPlacements = [];
  const notices = [];
  wx.showToast = ({title}) => notices.push(title);
  wx.hideToast = () => notices.push('hidden');
  const limit = 30 * 1024 * 1024;
  let size;
  wx.chooseMedia = async () => {
    if (!size) throw {errMsg:'chooseMedia:fail cancel'};
    return {tempFiles:[{size,tempFilePath:'file-'+size}]};
  };
  const company = await wx.open('company-verify');
  const postPage = await wx.open('identity-post',{authorType:'personal',index:0});
  const banner = await wx.open('placements');
  banner.openForm();
  for (const field of ['licenseImage','alumniProof','logo','cover','post','banner']) {
    const page = field==='post' ? postPage : field==='banner' ? banner : company;
    const pick = () => page===company ? page.pickImage({currentTarget:{dataset:{field}}}) :
      page===banner ? page.chooseImage() : page.pickImages();
    const current = () => page===postPage ? page.data.imagePaths[0] : page===banner ? page.data.imagePath : page.data[field];
    page.setData({imageErrors:{other:'other'},error:'',formError:''});
    size=limit+1;
    await pick();
    assert.match(notices.at(-1),/30 MB/);
    assert.match(page.data.imageErrors[field],/30 MB/);
    assert.ok(!current() && !page.data.error && !page.data.formError);
    size=0;
    await pick();
    assert.match(page.data.imageErrors[field],/30 MB/);
    size=limit;
    await pick();
    assert.equal(current(),'file-'+limit);
    assert.equal((field==='post'?page.data.postUploads[0]:page.data.uploadStates[field]).state,'ready');
    assert.equal(page.data.imageErrors[field],'');
    assert.equal(page.data.imageErrors.other,'other');
    assert.equal(notices.at(-1),'hidden');
  }
});

test('compression uses original bytes up to 5 MiB, high-quality documents above it and a 30 MiB input cap', async () => {
  const mb = 1024 * 1024;
  let size = 5 * mb;
  const calls = [], events = [];
  const wx = {
    getFileSystemManager: () => ({
      statSync: path => ({size:path === 'original' ? size : 4 * mb}),
      readFileSync: path => new ArrayBuffer(path === 'original' ? size : 4 * mb),
    }),
    getImageInfo: async () => ({width:3200,height:2400,type:'jpeg'}),
    compressImage: async opts => { calls.push(opts); return {tempFilePath:'result'}; },
  };
  const {exports:client}=await frontend('services/alumni/image-compression.js',{wx});
  const page={data:{uploadStatus:'上传图片 1/2'},setData:({uploadStatus})=>events.push(uploadStatus)};
  assert.equal((await client.imageBytes(page,'original','licenseImage')).byteLength,size);
  assert.equal(calls.length,0);
  for(const purpose of ['licenseImage','alumniProof']){
    for(size of [5*mb+1,30*mb]){
      assert.equal((await client.imageBytes(page,'original',purpose)).byteLength,4*mb);
      assert.deepEqual(plain(calls.pop()),{src:'original',quality:95,compressedWidth:3200,compressedHeight:2400});
      assert.deepEqual(events.splice(0),['压缩图片 1/2','上传图片 1/2']);
    }
  }
  size=30*mb+1;
  await assert.rejects(client.imageBytes(page,'original','post'),/30 MB/);
  assert.equal(calls.length,0);
});

test('large images are compressed before requesting upload tickets and retries use original files',async()=>{
  const mb=1024*1024;
  for(const [purpose,goal,edge] of [['licenseImage',5*mb,4096],['alumniProof',5*mb,4096],['logo',500*1024,1200],['post',2*mb,2560],['banner',2*mb,2560],['cover',2*mb,2560]]){
    const wx=draftDevice(), compress=[], requests=[];
    const sizes={source:30*mb,first:goal+1,second:goal};
    wx.getImageInfo=async()=>({width:3000,height:6000,type:'jpg'});
    wx.getFileSystemManager=()=>({
      statSync:path=>({size:sizes[path]}),
      readFileSync:path=>{const a=new Uint8Array(sizes[path]);a.set([255,216,255]);return a.buffer;},
    });
    wx.compressImage=async opts=>({tempFilePath:compress.push(opts)===1?'first':'second'});
    const request=wx.request;
    wx.request=opts=>{requests.push(opts);return request(opts);};
    const {exports:client}=await frontend('services/alumni/image-upload.js',{wx});
    await client.uploadImage({setData(){}},'source',purpose);
    assert.deepEqual(compress.map(x=>x.src),['source','source']);
    assert.equal(compress[0].compressedHeight,edge);
    assert.equal(compress[0].compressedWidth,edge/2);
    assert.equal(requests[0].data.payload.size,goal);
    assert.equal(requests[1].data.byteLength,goal);
    assert.equal(requests[2].data.action,'finishImage');
  }
});

test('staged cleanup protects submitted content and ignores legacy, unexpired and other-user tickets',async()=>{
  const deleted=[];
  const ticket=(n,opts={})=>({_id:id(n),purpose:'post',extension:'jpg',path:'post/'+id(n)+'.jpg',recordType:'imageUpload',
    stage:'temporary',gcAt:Date.now()-1000,owner:'owner',ready:true,createdAt:Date.now()-11000000,...opts});
  const rows=[ticket(1),ticket(2,{stage:'reserved',target:id(100)}),ticket(3,{stage:'reserved',target:id(101)}),
    ticket(4,{stage:undefined}),ticket(5,{gcAt:Date.now()+100000}),ticket(6,{owner:'other',gcAt:Date.now()+100000}),
    post(100,{images:[{id:id(2)}]}),ticket(7,{stage:'reserved',target:id(102),purpose:'licenseImage',path:'licenseImage/'+id(7)+'.jpg'}),
    {_id:id(102),recordType:'company',licenseImage:{id:id(7)}},
    ticket(8,{stage:'reserved',target:id(103),purpose:'banner',path:'banner/'+id(8)+'.jpg'}),
    {_id:id(103),recordType:'placementSchedule',items:[{imageId:key('placementImage',id(8))}]}];
  const api=backend(rows,{imageStore:()=>({remove:async paths=>{deleted.push(...paths);return {data:[]};}})});
  assert.deepEqual((await api.call('discardImages',{ids:[id(2),id(5),id(6)]},'owner')).data,{discarded:1});
  assert.deepEqual(deleted.splice(0),[ticket(5).path]);
  assert.deepEqual(plain(await api.timer()),{removed:2,retained:3});
  assert.deepEqual(deleted.sort(),[ticket(1).path,ticket(3).path]);
  assert.equal(rows.find(r=>r._id===id(2)).stage,'attached');
  assert.deepEqual(plain(await api.timer()),{removed:0,retained:0});
});

test('pre-upload retries only the failed photo and publishes in selection order without additional PUTs', async () => {
  const wx = draftDevice();
  const page = await wx.open('identity-post',{authorType:'personal',index:0});
  const request = wx.request, removed = [], published = [];
  let prepares = 0, puts = 0;
  wx.responses.publishAs = {id:id(5)};
  wx.chooseMedia = async () => ({tempFiles:['a','b','c'].map(tempFilePath => ({tempFilePath,size:4}))});
  wx.request = options => {
    const {data,method,success,fail} = options;
    if (data.action === 'prepareImage') return success({statusCode:200,data:{ok:true,data:{id:id(++prepares),url:'https://example.org'}}});
    if (method === 'PUT' && ++puts === 2) return fail({errMsg:'network'});
    if (data.action === 'discardImages') removed.push(...data.payload.ids);
    if (data.action === 'publishAs') published.push(data.payload.images);
    return request(options);
  };
  await page.pickImages();
  assert.equal(puts,3);
  assert.equal(page.data.postUploads[1].state,'failed');
  await page.submit(draftEvent({title:'测试'}));
  assert.equal(published.length,0);
  await page.retryImage({currentTarget:{dataset:{key:page.data.postUploads[1].key}}});
  assert.equal(page.data.uploadStatus,'');
  page.removeImage({currentTarget:{dataset:{index:0}}});
  await page.submit(draftEvent({title:'测试'}));
  page.onUnload();
  assert.equal(puts,4);
  assert.deepEqual(Array.from(published[0],v=>v.uploadId),[id(4),id(3)]);
  assert.deepEqual(removed,[id(2),id(1)]);
});

test('replacing a running upload aborts the old PUT and a closed form discards its unused image', async () => {
  const wx = draftDevice();
  wx.responses.listPlacements = [];
  const page = await wx.open('placements');
  page.openForm();
  const request = wx.request, removed = [];
  let prepares=0, started, aborted=false;
  const sending = new Promise(resolve => {started=resolve;});
  wx.chooseMedia = async () => ({tempFiles:[{tempFilePath:'png'+prepares,size:4}]});
  wx.request = options => {
    const {data,method,success,fail} = options;
    if (data.action === 'prepareImage') return success({statusCode:200,data:{ok:true,data:{id:id(++prepares),url:'https://example.org'}}});
    if (method === 'PUT' && prepares===1) {
      started();
      return {abort(){aborted=true;fail({errMsg:'abort'});}};
    }
    if (data.action === 'discardImages') removed.push(...data.payload.ids);
    return request(options);
  };
  const first=page.chooseImage();
  await sending;
  assert.equal(page.data.uploadStates.banner.step,2);
  await page.chooseImage();
  await first;
  assert.equal(aborted,true);
  assert.equal(page.data.uploadStates.banner.state,'ready');
  assert.equal(page.uploadJobs[0].ref.uploadId,id(2));
  page.closeForm();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(removed,[id(1),id(2)]);
  assert.equal(page.data.uploadStates.banner,undefined);
});

test('photo ring advances during PUT, resets on retry and waits for cloud verification', async () => {
  const wx = draftDevice();
  const page = await wx.open('company-verify');
  wx.chooseMedia = async () => ({tempFiles:[{tempFilePath:'photo',size:4}]});
  const request = wx.request;
  let put, finish;
  wx.request = options => {
    if (options.method === 'PUT') { put = options; return; }
    if (options.data.action === 'finishImage') { finish = () => request(options); return; }
    return request(options);
  };
  const state = () => page.data.uploadStates.logo;
  const next = () => new Promise(resolve => setImmediate(resolve));
  const first = page.pickImage({currentTarget:{dataset:{field:'logo'}}});
  await next();
  assert.equal(state().percent,15);
  await new Promise(resolve => setTimeout(resolve,160));
  assert.ok(state().percent > 15 && state().percent < 90);
  put.fail({errMsg:'offline'});
  await first;
  assert.equal(state().state,'failed');
  const retry = page.retryImage({currentTarget:{dataset:{key:state().key}}});
  assert.equal(state().percent,0);
  await next();
  put.success({statusCode:200});
  await next();
  assert.equal(state().percent,90);
  assert.equal(state().rightAngle,180);
  assert.equal(state().leftAngle,144);
  finish();
  await retry;
  assert.equal(state().percent,100);
  assert.equal(state().state,'ready');
  page.onUnload();
});
