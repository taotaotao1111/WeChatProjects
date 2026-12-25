import { loadFeedPage, getDataRevision, loadCompanies, loadExperiencePreview, loadRecommendations, loadHomeBanners, loadHomePins, recordPlacement, usingCloud } from '../../services/alumni/data';
import { selectAlumniTab, setPendingContactCount } from '../../common/alumni-tab';
import { avatarPath } from '../../services/alumni/account-avatar';

Page({
  data: {
    categories: [
      { name: '企业业务', icon: 'company', company: true },
      { name: '求职招聘', icon: 'jobs' }, { name: '创业合作', icon: 'cooperation' },
      { name: '生活互助', icon: 'life' }, { name: '兴趣社交', icon: 'social' },
    ],
    filters: [{ key: 'all', label: '全部' }, { key: 'company', label: '企业业务' },
      { key: 'opportunity', label: '机会' }, { key: 'request', label: '求助' }],
    selectedKind: 'all', category: '', query: '', hasFilters: false,
    banner: null, banners: [], bannerIndex: 0, pinnedCompanies: [], pinnedPosts: [],
    matchState: '', recommendations: [], examplePosts: [], filteredExamples: [],
    companies: [], companyCount: null, companyStatus: 'loading', posts: [], feedLoading: true, feedError: '', hasMore: false,
  },
  onLoad() { this.syncCompanies(); },
  async syncCompanies(force = false) {
    const token = this.companyRequest = {};
    const revision = getDataRevision();
    try {
      const [preview, { items, total }] = await Promise.all([loadExperiencePreview({ force }).catch(() => null), loadCompanies({ force })]);
      if (token !== this.companyRequest) return;
      this.directoryRevision = revision;
      this.directoryTime = Date.now();
      const examplePosts = preview?.posts || [];
      this.setData({ banner: preview?.banner || null, companies: items.slice(0, 8), companyCount: Number.isInteger(total) ? total : null, examplePosts,
        filteredExamples: this.filterExamples(this.data, examplePosts), companyStatus: 'ready' }, () => this.composeHomeLists());
    } catch {
      if (token === this.companyRequest) this.setData({ companyStatus: 'error' });
    }
  },
  onShow() {
    this.visible = true;
    selectAlumniTab(this, false);
    if (this.directoryTime && (Date.now() - this.directoryTime >= 60000 || this.directoryRevision !== getDataRevision())) {
      this.syncCompanies(true);
    }
    if (!this.loadedAt || Date.now() - this.loadedAt >= 60000 || this.dataRevision !== getDataRevision()) this.syncFeed();
    if (usingCloud) {
      this.syncRecommendations();
      this.syncPlacements();
      clearInterval(this.placementTimer);
      this.placementTimer = setInterval(() => this.syncPlacements(), 60000);
    }
  },
  onHide() {
    this.visible = false;
    clearInterval(this.placementTimer);
    this.placementObserver?.disconnect();
  },
  onUnload() {
    this.onHide();
    clearTimeout(this.searchTimer);
  },
  async syncRecommendations() {
    if (!usingCloud) return;
    const token = this.matchToken = {};
    try {
      const { items, state } = await loadRecommendations();
      if (this.visible && this.matchToken === token) this.setData({ recommendations: items, matchState: state });
    } catch {
      if (this.visible && this.matchToken === token) this.setData({ recommendations: [], matchState: '' });
    }
  },
  async syncPlacements() {
    if (!usingCloud) return;
    const token = this.placementToken = {};
    const [bannersResult, pinsResult] = await Promise.allSettled([loadHomeBanners(), loadHomePins()]);
    if (!this.visible || this.placementToken !== token) return;
    const banners = (bannersResult.value || []).map(({ image, ...banner }) => ({ ...banner, src: avatarPath(image) })).filter((banner) => banner.src);
    const pins = pinsResult.value || {};
    const currentId = this.data.banners[this.data.bannerIndex]?.id;
    const bannerIndex = Math.max(0, banners.findIndex((item) => item.id === currentId));
    this.setData({ banners, bannerIndex, pinnedCompanies: pins.companies || [], pinnedPosts: pins.posts || [] }, () => {
      this.composeHomeLists();
    });
  },
  composeHomeLists() {
    const { companies, pinnedCompanies, pinnedPosts, posts, hasFilters } = this.data;
    const companyIds = new Set(pinnedCompanies.map((item) => item.id));
    const postIds = new Set(pinnedPosts.map((item) => item.id));
    this.setData({
      shownCompanies: [...pinnedCompanies, ...companies.filter((item) => !companyIds.has(item.id))].slice(0, Math.max(8, pinnedCompanies.length)),
      shownPosts: hasFilters ? posts : posts.filter((item) => !postIds.has(item.id)),
    }, () => this.observePlacements());
  },
  bannerChanged(event) {
    this.setData({ bannerIndex: event.detail.current }, () => this.observePlacements());
  },
  observePlacements() {
    this.placementObserver?.disconnect();
    if (!this.visible || this.data.hasFilters) return;
    const { banners, pinnedCompanies, pinnedPosts, bannerIndex } = this.data;
    const ids = [banners[bannerIndex]?.id, ...pinnedCompanies.map((item) => item.placementId),
      ...pinnedPosts.map((item) => item.placementId)].filter(Boolean);
    if (!ids.length) return;
    const observer = this.createIntersectionObserver({ thresholds: [0.5], observeAll: true });
    this.placementObserver = observer;
    observer.relativeToViewport().observe('.tracked-placement', (entry) => {
      const id = entry.dataset?.placementId;
      if (entry.intersectionRatio >= 0.5 && ids.includes(id)) this.trackPlacement(id, 'impression');
    });
  },
  trackPlacement(id, event) {
    if (!id) return;
    const tracked = this.trackedPlacements || (this.trackedPlacements = new Set());
    const key = id + ':' + event;
    if (tracked.has(key)) return;
    tracked.add(key);
    recordPlacement(id, event).catch(() => tracked.delete(key));
  },
  placementTap(event) {
    this.trackPlacement(event.currentTarget.dataset.placementId, 'click');
  },
  async syncFeed({ append = false, force = false } = {}) {
    if (append && (this.data.feedLoading || !this.data.hasMore)) return;
    const revision = this.feedRevision = (this.feedRevision || 0) + 1;
    const { selectedKind: kind, category, query } = this.data;
    const dataRevision = getDataRevision();
    this.setData({ feedLoading: true, feedError: '' });
    try {
      const page = await loadFeedPage({ kind, category, query, cursor: append ? this.cursor : '' }, { force });
      if (this.feedRevision !== revision) return;
      this.cursor = page.cursor;
      this.loadedAt = Date.now();
      this.dataRevision = dataRevision;
      const posts = append ? [...this.data.posts, ...page.items] : page.items;
      this.setData({ posts: posts.filter((post, index) => posts.findIndex((item) => item.id === post.id) === index), hasMore: page.hasMore }, () => this.composeHomeLists());
      if (page.pendingCount !== undefined) setPendingContactCount(this, page.pendingCount);
    } catch (error) {
      if (this.feedRevision === revision) this.setData({ feedError: error.message || '暂时无法读取信息' });
    } finally {
      if (this.feedRevision === revision) this.setData({ feedLoading: false });
    }
  },
  applyFilters(changes) {
    clearTimeout(this.searchTimer);
    this.feedRevision = (this.feedRevision || 0) + 1;
    const values = { ...this.data, ...changes };
    this.cursor = '';
    const filteredExamples = this.filterExamples(values, this.data.examplePosts);
    this.setData({ ...changes, filteredExamples, posts: [], shownPosts: [], hasMore: false, hasFilters: values.selectedKind !== 'all' || Boolean(values.category || values.query.trim()) }, () => this.observePlacements());
  },
  filterExamples(values, examplePosts) {
    return examplePosts.filter((post) =>
      (values.selectedKind === 'all' || (values.selectedKind === 'company' ? post.authorType === 'company' : post.kind === values.selectedKind && !post.authorType)) &&
      (!values.category || post.category === values.category) &&
      (!values.query.trim() || [post.title, post.summary, post.author?.name, post.industry, post.district].join(' ').toLowerCase().includes(values.query.trim().toLowerCase())));
  },
  onSearchInput(event) {
    this.applyFilters({ query: event.detail.value });
    this.setData({ feedLoading: true });
    this.searchTimer = setTimeout(() => this.syncFeed(), 400);
  },
  confirmSearch() { clearTimeout(this.searchTimer); this.syncFeed(); },
  clearSearch() { this.applyFilters({ query: '' }); this.syncFeed(); },
  selectCategory(event) { this.applyFilters({ category: this.data.category === event.currentTarget.dataset.category ? '' : event.currentTarget.dataset.category }); this.syncFeed(); },
  selectFilter(event) { this.applyFilters({ selectedKind: event.currentTarget.dataset.kind }); this.syncFeed(); },
  resetFilters() { this.applyFilters({ category: '', query: '', selectedKind: 'all' }); this.syncFeed(); },
  loadMore() { return this.syncFeed({ append: true }); },
  retryFeed() { return this.syncFeed({ force: true }); },
  onReachBottom() { this.loadMore(); },
  async onPullDownRefresh() {
    clearTimeout(this.searchTimer);
    try { await Promise.all([this.syncFeed({ force: true }), this.syncCompanies(true), this.syncPlacements(), this.syncRecommendations()]); } finally { wx.stopPullDownRefresh(); }
  },
  openFilters() {
    wx.showActionSheet({
      itemList: this.data.categories.slice(1).map(({ name }) => name),
      success: ({ tapIndex }) => {
        this.applyFilters({ category: this.data.categories[tapIndex + 1].name });
        this.syncFeed();
      },
    });
  },
  onShareAppMessage() { return { title: '武理沪联｜在上海，和校友搭把手', path: '/pages/index/index', imageUrl: '/images/shanghai-hero.jpg' }; },
});
