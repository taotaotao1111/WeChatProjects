import { selectAlumniTab, setPendingContactCount, setDirectUnreadCount, refreshDirectUnread } from '../../common/alumni-tab';
import { getDataRevision, loadDirectInbox, loadMessagesPage, loadRecommendations, respondToContact, updateContactWechat, usingCloud } from '../../services/alumni/data';

import { avatarPath } from '../../services/alumni/account-avatar';

const tabs = [
  { key: 'direct', label: '对接私信' },
  { key: 'incoming', label: '收到的申请' },
  { key: 'outgoing', label: '发出的申请' },
  { key: 'notices', label: '系统通知' },
];

Page({
  data: {
    tabs,
    active: 'direct',
    direct: [],
    directUnread: 0,
    usingCloud,
    incoming: [],
    outgoing: [],
    notices: [],
    pendingCount: 0,
    responding: false,
    loading: true,
    loadFailed: false,
    hasMore: false,
  },

  onShow() {
    selectAlumniTab(this);
    const app = getApp();
    if (app.globalData.messagesTab) {
      this.setData({ active: app.globalData.messagesTab });
      app.globalData.messagesTab = '';
    }
    this.refresh({ force: this.data.active === 'direct' });
    this.updateDirectBadge();
    clearInterval(this.directTimer);
    this.directTimer = setInterval(() => {
      if (this.data.active === 'direct' && !this.data.loading && !this.messageRefresh && !this.messagePages?.direct?.paged && !this.data.loadFailed) {
        this.refresh({ force: true, quiet: true });
      } else {
        this.updateDirectBadge();
      }
    }, 12000);
  },

  onHide() {
    clearInterval(this.directTimer);
    this.messageRefresh = null;
  },

  async updateDirectBadge() {
    this.setData({ directUnread: await refreshDirectUnread(this) });
  },

  async refresh({ append = false, force = false, quiet = false } = {}) {
    const tab = this.data.active;
    if (tab === 'notices' && !append && usingCloud) {
      const token = this.recommendationNotice = {};
      this.setData({ recommendationCount: 0 });
      loadRecommendations().then(({ items }) => {
        if (this.recommendationNotice === token && this.data.active === 'notices') this.setData({ recommendationCount: items.length });
      }).catch(() => {});
    }
    if (append && (this.data.loading || !this.data.hasMore)) return;
    const version = getDataRevision();
    this.messagePages = this.messagePages || {};
    const existing = this.messagePages[tab];
    if (!append && !force && existing?.version === version && Date.now() - existing.loadedAt < 30000) {
      this.setData({ [tab]: existing.items, hasMore: existing.hasMore, loading: false, loadFailed: false });
      this.messageRefresh = null;
      return;
    }
    if (!quiet) this.setData({ loading: true, loadFailed: false });
    const request = this.messageRefresh = {};
    try {
      const cursor = append ? existing?.cursor : '';
      const page = await (tab === 'direct' ? loadDirectInbox(cursor) : loadMessagesPage(tab, cursor, { force }));
      if (this.messageRefresh !== request || this.data.active !== tab) return;
      const rows = append ? [...(existing?.items || []), ...page.items] : page.items;
      const items = rows.filter((row, index) => rows.findIndex((item) => item.id === row.id) === index).map(({ avatar, ...item }) => ({ ...item, avatarSrc: avatar ? avatarPath(avatar) : item.avatarSrc || '' }));
      this.messagePages[tab] = { ...page, items, version, loadedAt: Date.now(), paged: append };
      const counts = {};
      if (page.pendingCount !== undefined) {
        setPendingContactCount(this, page.pendingCount);
        counts.pendingCount = page.pendingCount;
      }
      if (page.unreadCount !== undefined) {
        setDirectUnreadCount(this, page.unreadCount);
        counts.directUnread = page.unreadCount;
      }
      this.setData({ [tab]: items, hasMore: page.hasMore, ...counts, loadFailed: false });
    } catch {
      if (this.messageRefresh === request && !quiet) this.setData({ loadFailed: true });
    } finally {
      if (this.messageRefresh === request) {
        this.messageRefresh = null;
        this.setData({ loading: false });
      }
    }
  },

  async onPullDownRefresh() {
    try { await this.refresh({ force: true }); } finally { wx.stopPullDownRefresh(); }
  },
  loadMore() { return this.refresh({ append: true }); },
  retryMessages() { return this.refresh({ force: true }); },
  onReachBottom() { this.loadMore(); },
  selectTab(event) {
    this.messageRefresh = null;
    this.setData({ active: event.currentTarget.dataset.key, loading: false });
    this.refresh({ force: this.data.active === 'direct' });
  },

  copyWeChat(event) {
    const { id, direction } = event.currentTarget.dataset;
    const requests = direction === 'outgoing' ? this.data.outgoing : this.data.incoming;
    const request = requests.find((item) => item.id === id && item.status === 'accepted');
    if (request?.wechatId) wx.setClipboardData({ data: request.wechatId });
  },

  async respond(event) {
    if (this.data.responding) return;
    const { id, status } = event.currentTarget.dataset;
    this.setData({ responding: true });
    try {
      let wechatId = '';
      if (usingCloud && status === 'accepted') {
        const { confirm, content } = await wx.showModal({
          title: '同意联系',
          editable: true,
          placeholderText: '微信号选填，仅这位申请人可见',
          confirmText: '确认同意',
        });
        if (!confirm) return;
        wechatId = content || '';
      }
      await respondToContact(id, status, wechatId);
      await this.refresh({ force: true });
    } catch (error) {
      wx.showToast({ title: error.message || '处理失败，请重试', icon: 'none' });
    } finally {
      this.setData({ responding: false });
    }
  },

  async shareWechat(event) {
    if (this.data.responding) return;
    const { id } = event.currentTarget.dataset;
    const request = this.data.outgoing.find((item) => item.id === id);
    if (!usingCloud || !request || request.status === 'declined') return;
    this.setData({ responding: true });
    try {
      const { confirm, content } = await wx.showModal({
        title: request.hasSharedWechatId ? '更新微信号' : '补填微信号',
        editable: true,
        placeholderText: request.status === 'accepted' ? '仅帖子发布者可见' : '发布者同意申请后才可见',
        confirmText: '保存',
      });
      if (!confirm) return;
      await updateContactWechat(id, content || '');
      await this.refresh({ force: true });
      wx.showToast({ title: '微信号已保存', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: error.message || '保存失败，请重试', icon: 'none' });
    } finally {
      this.setData({ responding: false });
    }
  },
});
