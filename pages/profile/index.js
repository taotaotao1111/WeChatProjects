import { openOutgoingRequests, selectAlumniTab, setPendingContactCount } from '../../common/alumni-tab';

import { completePost, loadMyCompany, loadCompanyPublications, loadCompanyDashboard, loadExperiencePreview, submitPromotionInquiry, getDataRevision, loadProfile, loadProfileList, renewPost, saveAccountProfile, usingCloud, withdrawPost } from '../../services/alumni/data';
import { avatarPath, encodeAvatar } from '../../services/alumni/account-avatar';
import { completionLabel, expiryText } from '../../services/alumni/post-options';
import { validityDays } from '../../services/alumni/posts';
import { demoAuthor } from '../../services/alumni/profile';

Page({
  data: {
    shownCompany: null, shownDashboard: null, shownCompanyPosts: [],
    savedExampleCompanies: [], profileReady: !usingCloud,
    identity: 'personal', companyLoading: false, companyError: '', companyPosts: [], companyHasMore: false,
    author: usingCloud ? null : demoAuthor,
    usingCloud,
    verification: null,
    publications: [],
    favorites: [],
    requestCount: 0,
    isAdmin: false,
    managing: false,
    loadFailed: false,
    editingAccount: false,
    savingAccount: false,
    nicknameDraft: '',
    avatarDraft: '',
    accountError: '',
    publicationsHasMore: false, favoritesHasMore: false, listLoading: '', listError: '',
  },

  async onShow() {
    selectAlumniTab(this, false);
    const needsProfile = !this.loadedAt || Date.now() - this.loadedAt >= 60000 || this.dataRevision !== getDataRevision();
    const profileRequest = needsProfile ? this.reloadProfile() : null;
    try {
      this.preview = await loadExperiencePreview();
    } catch {
      this.preview = null;
    }
    this.setData({
      savedExampleCompanies: (this.preview?.companies || []).filter((company) => wx.getStorageSync?.('prototype:company-favorite:' + company.id)),
    });
    if (this.data.identity === 'company') await this.reloadCompany();
    await profileRequest;
  },

  chooseIdentity(event) {
    const identity = event.currentTarget.dataset.identity;
    this.setData({ identity });
    if (identity === 'company') this.reloadCompany();
  },

  async reloadCompany(append = false) {
    if (append && (!this.data.companyHasMore || this.data.companyLoading)) return;
    const token = this.companyToken = {};
    this.setData({ companyLoading: true, companyError: '' });
    try {
      const company = append ? this.data.company : await Promise.resolve().then(loadMyCompany).catch((error) => {
        if (this.preview?.companyProfile) return null;
        throw error;
      });
      const [page, dashboard] = await Promise.all([
        company ? loadCompanyPublications(append ? this.companyCursor : '') : { items: [], hasMore: false },
        company && !append ? loadCompanyDashboard() : this.data.companyDashboard,
      ]);
      if (token !== this.companyToken) return;
      this.companyCursor = page.cursor;
      const companyPosts = append ? [...this.data.companyPosts, ...page.items] : page.items;
      const shownCompany = company ? { ...company, logo: avatarPath(company.logoImage) || company.logo } : this.preview?.companyProfile || null;
      this.setData({
        shownCompany, shownDashboard: company ? dashboard : this.preview?.companyDashboard || null,
        shownCompanyPosts: company ? companyPosts : this.preview?.companyPosts || [],
        activeCompanyCount: companyPosts.filter((post) => !post.expired && !post.withdrawn).length,
        company: company ? { ...company, logo: avatarPath(company.logoImage) || company.logo } : null, companyExpiry: expiryText(company?.certificationExpiresAt),
        companyDashboard: dashboard, companyPosts, companyHasMore: page.hasMore });
    } catch (error) {
      if (token === this.companyToken) this.setData({ companyError: error.message });
    } finally {
      if (token === this.companyToken) this.setData({ companyLoading: false });
    }
  },

  retryCompany() { return this.reloadCompany(); },
  moreCompany() { return this.reloadCompany(true); },

  scrollToCompanyPosts() { wx.pageScrollTo({ selector: '#company-posts' }); },

  openPromotionCenter() {
    if (this.data.company?.status !== 'approved') {
      wx.navigateTo({ url: '/pages/company-verify/index' });
      return;
    }
    wx.showActionSheet({
      itemList: ['置顶咨询', 'Banner 咨询'],
      success: ({ tapIndex }) => this.inquirePromotion({ currentTarget: { dataset: { placement: tapIndex ? 'Banner' : '置顶' } } }),
    });
  },

  openCompanyPost(event) {
    const { id } = event.currentTarget.dataset;
    const post = this.data.companyPosts.find((entry) => entry.id === id);
    const open = () => wx.navigateTo({ url: '/pages/detail/index?id=' + encodeURIComponent(id) });
    if (!post || post.expired || post.withdrawn) return open();
    wx.showActionSheet({
      itemList: ['查看详情', '下架'],
      success: ({ tapIndex }) => tapIndex ? this.withdrawCompanyPost(event) : open(),
    });
  },

  openPersonalPost(event) {
    const { id } = event.currentTarget.dataset;
    const post = this.data.publications.find((entry) => entry.id === id);
    const open = () => wx.navigateTo({ url: '/pages/detail/index?id=' + encodeURIComponent(id) });
    if (!post || post.withdrawn || post.completionLabel || ['pending', 'rejected'].includes(post.reviewStatus)) return open();
    const editable = !post.expired && !post.authorType;
    wx.showActionSheet({
      itemList: editable ? ['查看详情', '编辑', '管理'] : ['查看详情', '管理'],
      success: ({ tapIndex }) => {
        if (!tapIndex) open();
        else if (editable && tapIndex === 1) wx.navigateTo({ url: '/pages/post-form/index?id=' + encodeURIComponent(id) });
        else this.managePublication(event);
      },
    });
  },

  async inquirePromotion(event) {
    const { placement } = event.currentTarget.dataset;
    const result = await wx.showModal({
      title: placement + '咨询', editable: true, placeholderText: '填写联系方式与咨询说明', confirmText: '提交',
    });
    if (!result.confirm) return;
    try {
      await submitPromotionInquiry(placement, result.content);
      wx.showToast({ title: '已提交咨询', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' });
    }
  },

  async withdrawCompanyPost(event) {
    const { id } = event.currentTarget.dataset;
    const { confirm } = await wx.showModal({ title: '下架这条企业信息？', confirmText: '下架' });
    if (!confirm) return;
    try {
      await withdrawPost(id);
      await this.reloadCompany();
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' });
    }
  },

  async reloadProfile({ force = false } = {}) {
    const token = this.profileToken = {};
    const revision = getDataRevision();
    this.setData({ loadFailed: false });
    try {
      const profile = await loadProfile({ force });
      if (this.profileToken !== token) return;
      this.loadedAt = Date.now();
      this.dataRevision = revision;
      this.publicationCursor = profile.publicationPage?.cursor || '';
      this.favoriteCursor = profile.favoritePage?.cursor || '';
      if (profile.pendingCount !== undefined) setPendingContactCount(this, profile.pendingCount);
      const publications = profile.publications.map((post) => ({
        ...post,
        expiryText: expiryText(post.expiresAt),
      }));
      this.setData({ ...profile, profileReady: true, author: this.displayAuthor(profile.author), publications, loadFailed: false, publicationsHasMore: Boolean(profile.publicationPage?.hasMore), favoritesHasMore: Boolean(profile.favoritePage?.hasMore), listError: '' });
    } catch (error) {
      if (this.profileToken === token) this.setData({ loadFailed: true });
    }
  },

  copyAdminAccountCode() {
    if (!this.data.adminAccountCode) {
      wx.showToast({ title: '请先保存个人昵称', icon: 'none' });
      return;
    }
    wx.setClipboardData({ data: this.data.adminAccountCode });
  },

  retryProfile() { return this.reloadProfile({ force: true }); },

  async loadMore(event) {
    const kind = event?.currentTarget?.dataset.kind || (this.data.favoritesHasMore ? 'favorites' : 'publications');
    if (this.data.listLoading || !this.data[kind + 'HasMore']) return;
    const token = this.profileToken;
    this.setData({ listLoading: kind, listError: '' });
    try {
      const page = await loadProfileList(kind, kind === 'publications' ? this.publicationCursor : this.favoriteCursor);
      if (this.profileToken !== token) return;
      if (kind === 'publications') this.publicationCursor = page.cursor; else this.favoriteCursor = page.cursor;
      const items = [...this.data[kind], ...page.items].filter((post, index, all) => all.findIndex((item) => item.id === post.id) === index).map((post) => ({ ...post, expiryText: expiryText(post.expiresAt) }));
      this.setData({ [kind]: items, [kind + 'HasMore']: page.hasMore });
    } catch { this.setData({ listError: kind }); }
    finally { this.setData({ listLoading: '' }); }
  },

  onReachBottom() { this.loadMore(); },
  async onPullDownRefresh() { try { await (this.data.identity === 'company' ? this.reloadCompany() : this.reloadProfile({ force: true })); } finally { wx.stopPullDownRefresh(); } },

  displayAuthor({ avatar, ...author }) {
    return { ...author, avatarSrc: avatarPath(avatar) };
  },

  openAccount() {
    this.setData({
      editingAccount: true,
      nicknameDraft: this.data.author.personalized ? this.data.author.name : '',
      avatarDraft: '',
      accountError: '',
    });
  },

  chooseAvatar(event) {
    if (!this.data.savingAccount && event.detail.avatarUrl) {
      this.setData({ avatarDraft: event.detail.avatarUrl, accountError: '' });
    }
  },

  closeAccount() {
    if (!this.data.savingAccount) this.setData({ editingAccount: false, avatarDraft: '' });
  },

  async saveAccount(event) {
    if (this.data.savingAccount) return;
    const nickname = (event.detail.value.nickname || '').trim();
    if (!nickname) {
      this.setData({ accountError: '请填写昵称' });
      return;
    }
    this.setData({ savingAccount: true, accountError: '' });
    try {
      const avatar = this.data.avatarDraft ? await encodeAvatar(this.data.avatarDraft) : undefined;
      const author = await saveAccountProfile(nickname, avatar);
      this.setData({ author: this.displayAuthor(author), editingAccount: false, avatarDraft: '' });
      await this.reloadProfile();
      wx.showToast({ title: '资料已保存', icon: 'success' });
    } catch (error) {
      this.setData({ accountError: error.message || '资料暂时无法保存，请重试' });
    } finally {
      this.setData({ savingAccount: false });
    }
  },

  async managePublication(event) {
    if (this.data.managing) return;
    const { id } = event.currentTarget.dataset;
    const post = this.data.publications.find((item) => item.id === id);
    if (!post || post.withdrawn || post.completionLabel) return;
    const label = completionLabel(post.category, post.kind);
    this.setData({ managing: true });
    try {
      const options = post.expired ? ['续期', '标记' + label] : ['续期', '标记' + label, '下架'];
      const { tapIndex } = await wx.showActionSheet({ itemList: options });
      let result;
      if (tapIndex === 0) {
        const options = post.authorType === 'personal' ? [7, 30] : validityDays;
        const { tapIndex: selected } = await wx.showActionSheet({ itemList: options.map((days) => '续期 ' + days + ' 天') });
        await renewPost(id, options[selected], post.expiresAt);
        result = '已续期';
      } else if (tapIndex === 1) {
        const { confirm } = await wx.showModal({
          title: '标记为「' + label + '」？',
          content: '标记后会从校友广场移除，并停止接收新申请。原有联系记录仍可查看。',
          confirmText: '确认标记',
        });
        if (!confirm) return;
        await completePost(id);
        result = label;
      } else {
        const { confirm } = await wx.showModal({ title: '下架这条信息？', content: '下架后，校友广场将不再展示这条信息。', confirmText: '下架' });
        if (!confirm) return;
        await withdrawPost(id);
        result = '已下架';
      }
      await this.reloadProfile();
      wx.showToast({ title: result, icon: 'success' });
    } catch (error) {
      if (!error.errMsg?.includes('cancel')) wx.showToast({ title: error.message || '操作失败，请重试', icon: 'none' });
    } finally {
      this.setData({ managing: false });
    }
  },

  openRequests: openOutgoingRequests,
});
