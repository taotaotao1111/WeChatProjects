import { avatarPath } from './account-avatar';
import { alumniApiUrl, alumniCloudEnabled } from '../../config/alumni-cloud';
import { companyExamples, exampleCompanies, examplePosts, examplePost, exampleCompanyProfile,
  exampleCompanyDashboard, exampleCompanyPosts } from './company-examples';
import * as localPosts from './posts';
import * as localContacts from './contacts';
import * as localProfile from './profile';
import { readCached, invalidateCache, cacheRevision } from './request-cache';

export const usingCloud = alumniCloudEnabled && Boolean(alumniApiUrl);

async function call(action, payload = {}) {
  let code;
  try {
    if (action !== 'imagePart') ({ code } = await wx.login());
  } catch {
    throw new Error('微信登录失败，请稍后重试');
  }
  if (!code && action !== 'imagePart') throw new Error('微信登录失败，请稍后重试');

  let response;
  try {
    response = await new Promise((resolve, reject) => wx.request({
      url: alumniApiUrl,
      method: 'POST',
      header: { 'content-type': 'application/json', accept: 'application/json' },
      data: { code, action, payload },
      timeout: action === 'finishImage' ? 30000 : 12000,
      success: resolve,
      fail: reject,
    }));
  } catch (error) {
    if (error.errMsg?.includes('url not in domain list')) {
      throw new Error('云端域名校验未通过，请刷新小程序项目配置');
    }
    throw new Error('无法连接云端，请稍后重试');
  }
  const { statusCode, data } = response;
  if (statusCode === 413 || data?.code === 'EXCEED_MAX_PAYLOAD_SIZE') {
    throw new Error('提交内容过大，请缩小图片或减少附件后重试');
  }
  if (statusCode !== 200 || data?.ok !== true) {
    throw new Error(data?.ok === false && data.message ? data.message : '云端暂时无法处理请求');
  }
  return data.data;
}

export function loadFeed() {
  return usingCloud ? call('feed') : localPosts.listPosts();
}

export async function loadPost(id, { force = false } = {}) {
  if (typeof id === 'string' && id.startsWith('demo-')) {
    const preview = await loadExperiencePreview({ force });
    const post = preview ? examplePost(id, preview.posts, preview.companyPosts) : null;
    return { post, request: null, saved: Boolean(post && wx.getStorageSync?.('prototype:favorite:' + id)) };
  }
  if (usingCloud) return readCached('detail:' + id, () => call('detail', { id }), { force, ttl: 30000 });
  const post = localPosts.getPost(id);
  return {
    post: post ? { ...post, authorVerified: Boolean(post.own && localProfile.getVerification()?.status === 'approved') } : null,
    request: localContacts.getContactRequest(id),
    saved: localPosts.listFavorites().some((post) => post.id === id),
  };
}

export function publish(kind, values, submissionId) {
  return changed(() => usingCloud ? call('publish', { ...values, kind, submissionId }) : localPosts.publishPost(kind, values));
}

export function saveFavorite(id, saved) {
  if (typeof id === 'string' && id.startsWith('demo-')) {
    if (saved) wx.setStorageSync('prototype:favorite:' + id, true);
    else wx.removeStorageSync('prototype:favorite:' + id);
    return saved;
  }
  return changed(() => usingCloud ? call('favorite', { id, saved }) : localPosts.toggleFavorite(id));
}

export function requestContact(id, message, wechatId) {
  return changed(() => usingCloud ? call('contact', { id, message, wechatId }) : localContacts.submitContactRequest(id, message));
}

export function editPost(id, values) {
  return changed(() => usingCloud ? call('editPost', { ...values, id }) : localPosts.editPublication(id, values));
}

export function withdrawPost(id) {
  return changed(() => usingCloud ? call('withdrawPost', { id }) : localPosts.withdrawPublication(id));
}

export function completePost(id) {
  return changed(() => usingCloud ? call('completePost', { id }) : localPosts.completePublication(id));
}

export function renewPost(id, days, expiresAt) {
  return changed(() => usingCloud ? call('renewPost', { id, days, expiresAt }) : localPosts.renewPublication(id, days, expiresAt));
}

export function reportPost(id, reason) {
  return changed(() => call('reportPost', { id, reason }));
}

export function loadModeration() {
  return call('moderation');
}

export function loadModerationStats() {
  return call('moderationStats');
}

export function loadMyReports(cursor = '') {
  return call('myReports', { cursor });
}

export function reviewVerification(id, status, reviewNote) {
  return changed(() => call('reviewVerification', { id, status, reviewNote }));
}

export function resolveReport(id, status) {
  return changed(() => call('resolveReport', { id, status }));
}

export function respondToContact(id, status, wechatId) {
  return changed(() => usingCloud ? call('respond', { id, status, wechatId }) : localContacts.respondToIncoming(status));
}

export function updateContactWechat(id, wechatId) {
  return changed(() => call('updateContactWechat', { id, wechatId }));
}

export function loadPendingContactCount() {
  return usingCloud ? readCached('pending', () => call('pendingContactCount')) : Number(localContacts.getIncomingRequest().status === 'pending');
}

export async function loadProfile({ force = false } = {}) {
  if (usingCloud) {
    const data = await readCached('profile', () => call('profilePage'), { force });
    return { ...data, publicationPage: data.publications, favoritePage: data.favorites, publications: data.publications.items, favorites: data.favorites.items };
  }
  const publications = localPage(localPosts.listPublications());
  const favorites = localPage(localPosts.listFavorites());
  return {
    publicationPage: publications, favoritePage: favorites,
    author: localProfile.demoAuthor,
    verification: localProfile.getVerification(),
    publications: publications.items,
    favorites: favorites.items,
    requestCount: localContacts.listContactRequests().length,
  };
}

export function saveAccountProfile(nickname, avatar) {
  return changed(() => call('saveAccountProfile', { nickname, avatar }));
}

export function loadVerification() {
  return usingCloud ? readCached('verification', () => call('verification')) : localProfile.getVerification();
}

export function verify(values) {
  return changed(() => usingCloud ? call('verify', values) : localProfile.submitVerification(values));
}

export function loadMessages() {
  if (usingCloud) return call('messages');
  const notices = localPosts.listPublications().map((post) => ({
    id: post.id, title: '发布模拟审核通过', description: post.title, createdAt: post.createdAt,
  }));
  const certification = localProfile.getVerification();
  if (certification) {
    notices.push({
      id: 'verification', title: '认证申请已提交', description: '当前为模拟待审核状态。', createdAt: certification.createdAt,
    });
  }
  return {
    incoming: [{ ...localContacts.getIncomingRequest(), id: 'demo-incoming' }],
    outgoing: localContacts.listContactRequests(),
    notices: notices.sort((a, b) => b.createdAt - a.createdAt),
  };
}


export function getDataRevision() { return cacheRevision(); }

async function changed(operation) {
  const result = await operation();
  invalidateCache();
  return result;
}

function localPage(items, cursor = '') {
  const offset = Number(cursor) || 0;
  return { items: items.slice(offset, offset + 20), hasMore: offset + 20 < items.length, cursor: offset + 20 < items.length ? String(offset + 20) : '' };
}

export function loadFeedPage({ cursor = '', kind = 'all', category = '', query = '' } = {}, { force = false } = {}) {
  if (!usingCloud) return localPage(kind === 'company' ? [] : localPosts.listPosts({ kind, category, query }), cursor);
  const payload = { cursor, kind, category, query: query.trim() };
  return readCached('feed:' + JSON.stringify(payload), () => call('feedPage', payload), { force });
}

export function loadProfileList(kind, cursor = '', { force = false } = {}) {
  if (!usingCloud) return localPage(kind === 'publications' ? localPosts.listPublications() : localPosts.listFavorites(), cursor);
  return readCached('profileList:' + kind + ':' + cursor, () => call('profileList', { kind, cursor }), { force });
}

export async function loadMessagesPage(tab, cursor = '', { force = false } = {}) {
  if (!usingCloud) {
    const messages = await loadMessages();
    return { ...localPage(messages[tab], cursor), pendingCount: messages.incoming.filter((item) => item.status === 'pending').length };
  }
  return readCached('messages:' + tab + ':' + cursor, () => call('messagesPage', { tab, cursor }), { force, ttl: 30000 });
}

const localPreview = {
  companies: companyExamples, posts: examplePosts, companyProfile: exampleCompanyProfile,
  companyDashboard: exampleCompanyDashboard, companyPosts: exampleCompanyPosts,
  personal: { name: '陈明', initial: '陈', subtitle: '武汉理工 · 2015 届 · 上海', outgoing: 3, favorites: 5 },
  personalPosts: [
    { ...examplePosts[1], shortTitle: '浦东 React 前端实习内推', previewStatus: '展示中' },
    { ...examplePosts[2], shortTitle: '求推荐虹口儿科医生', previewStatus: '即将到期' },
  ],
  banner: { companyId: companyExamples[0].id, label: '广告', eyebrow: '校友企业 · SPONSOR',
    title: '沪上供应链 · 跨境物流', description: '为企业提供进出口一站式履约服务' },
};

export const experienceExamplesEnabled = false;

export function experienceChannel() {
  return wx.getAccountInfoSync?.()?.miniProgram?.envVersion || 'develop';
}

export async function loadExperiencePreview({ force = false } = {}) {
  const channel = experienceChannel();
  if (!experienceExamplesEnabled || channel === 'release') return null;
  if (!usingCloud) return channel === 'develop' ? localPreview : null;
  return readCached('experiencePreview:' + channel, async () => {
    try {
      return (await call('experiencePreview', { channel })) || (channel === 'develop' ? localPreview : null);
    } catch (error) {
      if (channel === 'develop') return localPreview;
      throw error;
    }
  }, { force, ttl: 60000 });
}

export function seedExperiencePreview() {
  return changed(() => call('seedExperiencePreview'));
}

export async function loadCompanies({ query = '', industry = '', district = '', hiring = false, activeOnly = false, cursor = '', force = false } = {}) {
  const options = { query, industry, district, hiring, activeOnly };
  const payload = { ...options, includeUnclaimed: true, query: query.trim(), district: district === '上海' ? '' : district, cursor };
  const previewPromise = cursor ? Promise.resolve(null) : loadExperiencePreview({ force });
  const pagePromise = usingCloud
    ? readCached('companies:' + JSON.stringify(payload), () => call('companies', payload), { force, ttl: 60000 })
    : Promise.resolve(null);
  const [previewResult, pageResult] = await Promise.allSettled([previewPromise, pagePromise]);
  const demo = previewResult.status === 'fulfilled' && previewResult.value
    ? exampleCompanies(options, previewResult.value.companies) : [];
  if (pageResult.status === 'fulfilled' && pageResult.value) {
    const page = { ...pageResult.value, items: pageResult.value.items.map(({ logoImage, ...row }) => ({
      ...row, logo: avatarPath(logoImage) || row.logo, initials: row.initials || (row.shortName || row.name || '企').slice(0, 2),
    })) };
    return demo.length ? { ...page, items: [...page.items.filter((item) => item.placementId), ...demo,
      ...page.items.filter((item) => !item.placementId)] } : page;
  }
  if (demo.length || !usingCloud) return { items: demo, cursor: '', hasMore: false };
  throw pageResult.reason;
}

export async function loadCompany(id) {
  if (typeof id === 'string' && id.startsWith('demo-')) {
    const preview = await loadExperiencePreview();
    return preview?.companies.find((company) => company.id === id) || null;
  }
  if (!usingCloud) return null;
  return call('company', { id });
}

export const importCompany = payload => changed(() => call('importCompany', payload));
export const startManagement = id => changed(() => call('startManagement', { id }));
export const managedCompany = id => call('managedCompany', { id });
export const companyImports = (cursor, id = '') => call('companyImports', { cursor, id });
export const companyContact = id => call('companyContact', { id });

export function loadMyCompany() {
  return usingCloud ? call('myCompany') : null;
}

export function submitCompany(values) {
  return changed(() => call('applyCompany', values));
}

export function saveCompany(values) {
  return changed(() => call('updateCompany', values));
}

export function loadCompanyPublications(cursor = '') {
  return call('companyPublications', { cursor });
}

export function publishWithIdentity(values) {
  return changed(() => call('publishAs', values));
}

export function reviewCompany(id, status, note, days) {
  return changed(() => call('reviewCompany', { id, status, note, days }));
}

export function reviewIdentityPost(id, status, note) {
  return changed(() => call('reviewIdentityPost', { id, status, note }));
}

export function reviewIdentityPosts(ids, status, note) {
  return changed(() => call('reviewIdentityPosts', { ids, status, note }));
}

export function loadCompanyEvidence(id) {
  return call('readCompanyEvidence', { id });
}

export function loadCompanyDashboard() {
  return call('companyDashboard');
}

export function submitPromotionInquiry(placement, note) {
  return changed(() => call('inquireCompanyPromotion', { placement, note }));
}

export function handlePromotionInquiry(id, note) {
  return changed(() => call('reviewPromotionInquiry', { id, note }));
}

export function loadUnreadDirectCount({ force = false } = {}) {
  return usingCloud ? readCached('unreadDirectCount', () => call('unreadDirectCount'), { force, ttl: 15000 }) : 0;
}

export function loadDirectInbox(cursor = '') {
  return usingCloud ? call('directInbox', { cursor }) : { items: [], hasMore: false, unreadCount: 0 };
}

export function loadDirectContext(target) {
  return call('directContext', target);
}

export function loadDirectThread(id, cursor = '') {
  return call('directThread', { id, cursor });
}

export function sendDirectMessage(id, target, values) {
  return changed(() => id
    ? call('sendDirectMessage', { ...values, id })
    : call('startDirectMessage', { ...target, ...values }));
}

export function markDirectRead(id, ids) {
  return changed(() => call('readDirectMessages', { id, ids }));
}

export function previewAdminGrant(code) {
  return call('previewAdminGrant', { code });
}

export function grantAdmin(code) {
  return changed(() => call('grantAdmin', { code }));
}

export function revokeAdmin(id) {
  return changed(() => call('revokeAdmin', { id }));
}

export const loadMatchProfile = () => call('matchProfile');
export const saveMatchProfile = (profile) => changed(() => call('saveMatchProfile', profile));
export const loadRecommendations = () => call('recommendations');
export const recordMatchBrowse = (id, recommended) => call('recordMatchBrowse', { id, recommended });
export const loadHomeBanners = () => call('homeBanners');
export const loadHomePins = () => call('homePins');
export const loadPlacements = () => call('listPlacements');
export const searchPlacementCompanies = (query) => call('companies', { query });
export const addPlacement = (placement) => changed(() => call('addPlacement', placement));
export const setPlacementEnabled = (id, enabled) => changed(() => call('setPlacementEnabled', { id, enabled }));
export const updatePlacementPayment = (id, payment, note) => call('updatePlacementPayment', { id, payment, note });
export const recordPlacement = (id, event) => call('recordPlacement', { id, event });

export function imageCall(action, payload) {
  return call(action, payload);
}
